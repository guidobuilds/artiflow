import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import net from "node:net";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { serve } from "@hono/node-server";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { escapeIdentifier, Pool } from "pg";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";

import { validateDocV2State, type DocV2BlockNode, type DocV2State } from "@artiflow/domain/doc-v2";
import { buildAnchorMap, type DocV2Anchor } from "@artiflow/domain/doc-v2-operations";

import { createApiApp } from "../apps/api/src/app.ts";
import { createAuthHolder } from "../apps/api/src/auth-holder.ts";
import { loadConfig, type AppConfig } from "../apps/api/src/config.ts";
import { createDatabase, type Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import { drizzleDocumentStore } from "../apps/api/src/adapters/postgres/documents-store.ts";
import { postgresDocV2Store } from "../apps/api/src/adapters/postgres/doc-v2-store.ts";
import { createRooms, type Rooms } from "../apps/api/src/collab/rooms.ts";
import { attachCollabServer, createSessionAuthorizer, type CollabServer } from "../apps/api/src/collab/socket.ts";
import { wrapDocV2PersistenceMetadata } from "../apps/api/src/domain/documents/doc-v2-tool-transport.ts";
import { memoryStore } from "./helpers/storage-fakes.ts";
import { seedTrustedAccount, signInTrustedAccount } from "./helpers/trusted-accounts.ts";
import { stageHistoryMigrations, removeStagedHistoryMigrations } from "./helpers/docs-v2-history-migrations.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DATABASE_URL = process.env.DATABASE_URL ?? "";
const READY = Boolean(DATABASE_URL && process.env.ARTIFLOW_AUTH_SECRET);
const SKIP = READY ? false : "DATABASE_URL or ARTIFLOW_AUTH_SECRET missing; run with --env-file=.env.local";
const NO_BROWSER = existsSync(chromium.executablePath())
  ? false
  : "Playwright Chromium not installed; browser e2e covers this";
const SKIP_BROWSER = SKIP || NO_BROWSER;

type Harness = { apiUrl: string; uiUrl: string; database: Database; stop: () => Promise<void> };

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = address !== null && typeof address === "object" ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });

const waitForHttp = async (url: string, timeoutMs = 30_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ready = await fetch(url, { signal: AbortSignal.timeout(2000) }).then(
      (response) => response.ok,
      () => false,
    );
    if (ready) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`timed out waiting for ${url}`);
};

const startHarness = async (): Promise<Harness> => {
  const apiPort = await freePort();
  const uiPort = await freePort();
  const apiUrl = `http://127.0.0.1:${apiPort}`;
  const uiUrl = `http://127.0.0.1:${uiPort}`;
  const baseConfig = loadConfig(process.env);
  const config: AppConfig = {
    ...baseConfig,
    apiHost: "127.0.0.1",
    apiPort,
    publicOrigin: uiUrl,
    internalOrigin: apiUrl,
    docV2NewDocs: true,
  };
  const migrations = stageHistoryMigrations();
  const workspace = memoryStore();
  let server: ReturnType<typeof serve> | null = null;
  let collab: CollabServer | null = null;
  let rooms: Rooms | null = null;
  let vite: ChildProcess | null = null;
  let admin: Pool | null = null;
  let databaseName = "";
  const rawUrl = new URL(DATABASE_URL);
  admin = new Pool({ connectionString: DATABASE_URL, max: 1, connectionTimeoutMillis: 5000 });
  databaseName = `artiflow_d7_browser_${randomUUID().replaceAll("-", "")}`;
  await admin.query("CREATE DATABASE " + escapeIdentifier(databaseName));
  const databaseUrl = new URL(rawUrl.toString());
  databaseUrl.pathname = `/${databaseName}`;
  const database = createDatabase(databaseUrl.toString());
  try {
    await migrate(drizzle(database.pool), { migrationsFolder: migrations });
    const documents = drizzleDocumentStore(database);
    rooms = createRooms({
      store: documents,
      artifactStore: workspace.store,
      docV2Persistence: wrapDocV2PersistenceMetadata(postgresDocV2Store(database)),
      debounceMs: 20,
      log: () => undefined,
    });
    const holder = createAuthHolder({ config, database });
    const app = createApiApp({ config, database, store: workspace.store, auth: holder, docV2Rooms: rooms });
    server = await new Promise<ReturnType<typeof serve>>((resolve, reject) => {
      const started = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: apiPort }, () => resolve(started));
      started.once("error", reject);
    });
    collab = attachCollabServer({
      server,
      rooms,
      authorize: createSessionAuthorizer({ database, auth: holder.auth }),
      allowedOrigin: config.publicOrigin,
      reauthorizeMs: 60_000,
    });
    const viteBin = `${ROOT}node_modules/vite/bin/vite.js`;
    vite = spawn(
      process.execPath,
      [
        viteBin,
        "--config",
        "apps/dashboard/vite.config.ts",
        "--port",
        String(uiPort),
        "--strictPort",
        "--host",
        "127.0.0.1",
      ],
      {
        cwd: ROOT,
        env: { ...process.env, ARTIFLOW_API_PROXY_TARGET: apiUrl },
        stdio: ["ignore", "ignore", "pipe"],
      },
    );
    await waitForHttp(`${uiUrl}/`);
    return {
      apiUrl,
      uiUrl,
      database,
      stop: async () => {
        await new Promise<void>((resolve) => {
          if (vite === null || vite.exitCode !== null) return resolve();
          vite.once("exit", () => resolve());
          vite.kill("SIGTERM");
          setTimeout(() => {
            vite?.kill("SIGKILL");
            resolve();
          }, 3000);
        });
        await collab?.close().catch(() => undefined);
        await rooms?.closeAll().catch(() => undefined);
        await new Promise<void>((resolve) => {
          if (server === null) return resolve();
          server.close(() => resolve());
        });
        await database.close().catch(() => undefined);
        await admin?.query("DROP DATABASE IF EXISTS " + escapeIdentifier(databaseName)).catch(() => undefined);
        await admin?.end().catch(() => undefined);
        removeStagedHistoryMigrations(migrations);
      },
    };
  } catch (error) {
    await collab?.close().catch(() => undefined);
    await rooms?.closeAll().catch(() => undefined);
    vite?.kill("SIGKILL");
    await database.close().catch(() => undefined);
    await admin?.query("DROP DATABASE IF EXISTS " + escapeIdentifier(databaseName)).catch(() => undefined);
    await admin?.end().catch(() => undefined);
    removeStagedHistoryMigrations(migrations);
    throw error;
  }
};

const nodeId = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;

const paragraph = (id: string, text: string) => ({
  type: "paragraph" as const,
  attrs: { nodeId: id },
  content: text === "" ? [] : [{ type: "text" as const, text }],
});

const okState = (content: unknown[]): DocV2State => {
  const checked = validateDocV2State({
    formatVersion: 2,
    kind: "doc",
    doc: { type: "doc", attrs: { schemaVersion: 1 }, content },
  });
  assert.equal(checked.ok, true, checked.ok ? "" : `${checked.error.reason}`);
  if (!checked.ok) throw new Error("invalid fixture");
  return checked.value;
};

const ids = { heading: nodeId(1), a: nodeId(2), b: nodeId(3) } as const;

const fixtureState = (): DocV2State =>
  okState([
    { type: "heading", attrs: { nodeId: ids.heading, level: 1 }, content: [{ type: "text", text: "Historia D7" }] },
    paragraph(ids.a, "Alpha tail"),
    paragraph(ids.b, "Beta"),
  ]);

const seedArtifact = async (
  pool: Pool,
  input: { ownerId: string; state: DocV2State; anchors: DocV2Anchor[] },
): Promise<string> => {
  const artifactId = randomUUID();
  const revisionId = randomUUID();
  const bytes = JSON.stringify(input.state);
  await pool.query(
    `insert into artifacts ("id", "ownerId", "title", "kind") values ($1, $2, 'Historia D7', 'markdown')`,
    [artifactId, input.ownerId],
  );
  await pool.query(
    `insert into "artifactRevisions" ("id", "artifactId", "tabId", "revision", "formatVersion", "seqFrom", "seqTo", "sizeBytes", "sha256", "storageKey")
     values ($1, $2, 'main', 1, 2, 0, 0, $3, $4, $5)`,
    [revisionId, artifactId, bytes.length, "a".repeat(64), `artifacts/seed-${artifactId}`],
  );
  await pool.query(`update artifacts set "currentRevisionId" = $1, "observedSizeBytes" = $2 where id = $3`, [
    revisionId,
    bytes.length,
    artifactId,
  ]);
  await pool.query(
    `insert into "documentTabs" ("artifactId", "tabId", "name", "position", "currentRevisionId") values ($1, 'main', 'main', 0, $2)`,
    [artifactId, revisionId],
  );
  await pool.query(
    `insert into "documentDrafts" ("artifactId", "tabId", "seq", "formatVersion", "state", "anchors", "anchorMap", "protectedNodes")
     values ($1, 'main', 0, 2, $2::jsonb, $3::jsonb, $4::jsonb, '[]'::jsonb)`,
    [artifactId, bytes, JSON.stringify(input.anchors), JSON.stringify(buildAnchorMap(input.anchors))],
  );
  return artifactId;
};

const openEditor = async (input: {
  browser: Browser;
  origin: string;
  artifactId: string;
  cookie: string;
}): Promise<{ context: BrowserContext; page: Page }> => {
  const context = await input.browser.newContext({ viewport: { width: 1440, height: 900 } });
  const separator = input.cookie.indexOf("=");
  await context.addCookies([
    {
      name: input.cookie.slice(0, separator),
      value: input.cookie.slice(separator + 1),
      url: input.origin,
    },
  ]);
  const page = await context.newPage();
  await page.goto(`${input.origin}/edit/${input.artifactId}`, { waitUntil: "domcontentloaded" });
  await page.locator(".docv2-editor-shell").waitFor({ state: "visible", timeout: 20_000 });
  await page.locator(`[data-node-id="${ids.a}"]`).waitFor({ state: "visible", timeout: 20_000 });
  return { context, page };
};

const draftTextOf = async (
  database: Database,
  artifactId: string,
): Promise<{ seq: number; a: string; b: string; protectedNodes: string[]; anchors: DocV2Anchor[] }> => {
  const rows = await database.pool.query<{
    seq: number;
    state: unknown;
    protectedNodes: unknown;
    anchors: unknown;
  }>(
    `select "seq", "state", "protectedNodes", "anchors" from "documentDrafts" where "artifactId" = $1 and "tabId" = 'main'`,
    [artifactId],
  );
  const row = rows.rows[0];
  assert.ok(row);
  const checked = validateDocV2State(row.state);
  assert.equal(checked.ok, true);
  if (!checked.ok) throw new Error("invalid draft");
  const text = (target: string): string => {
    const node = checked.value.doc.content.find(
      (candidate): candidate is Extract<DocV2BlockNode, { type: "paragraph" }> =>
        candidate.type === "paragraph" && candidate.attrs.nodeId === target,
    );
    return node === undefined ? "" : node.content.map((child) => (child.type === "text" ? child.text : "")).join("");
  };
  return {
    seq: row.seq,
    a: text(ids.a),
    b: text(ids.b),
    protectedNodes: Array.isArray(row.protectedNodes) ? (row.protectedNodes as string[]) : [],
    anchors: Array.isArray(row.anchors) ? (row.anchors as DocV2Anchor[]) : [],
  };
};

const waitForDraft = async (
  database: Database,
  artifactId: string,
  predicate: (draft: Awaited<ReturnType<typeof draftTextOf>>) => boolean,
  timeoutMs = 15_000,
): Promise<Awaited<ReturnType<typeof draftTextOf>>> => {
  const deadline = Date.now() + timeoutMs;
  let last = await draftTextOf(database, artifactId);
  while (Date.now() < deadline) {
    if (predicate(last)) return last;
    await new Promise((resolve) => setTimeout(resolve, 150));
    last = await draftTextOf(database, artifactId);
  }
  throw new Error(`draft did not reach expected state: ${JSON.stringify(last)}`);
};

const waitForPageText = async (page: Page, selector: string, expected: string, timeoutMs = 12_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  let last = "";
  while (Date.now() < deadline) {
    last = await page
      .locator(selector)
      .innerText()
      .catch(() => "");
    if (last.includes(expected)) return;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`page text for ${selector} did not include ${expected}; last was ${JSON.stringify(last)}`);
};

test(
  "D7 browser flow: two sessions, named version, filters, protection, block restore, reload and permission refusal",
  { skip: SKIP_BROWSER, timeout: 180_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch({ args: ["--remote-debugging-port=0"] });
    try {
      const owner = await seedTrustedAccount(harness.database, { name: "D7 Owner" });
      const editor = await seedTrustedAccount(harness.database, { name: "D7 Editor" });
      const ownerCookie = await signInTrustedAccount(harness.apiUrl, harness.uiUrl, owner);
      const editorCookie = await signInTrustedAccount(harness.apiUrl, harness.uiUrl, editor);
      const anchors: DocV2Anchor[] = [
        { id: "browser-anchor-a", type: "comment", tabId: "main", target: { kind: "node", nodeId: ids.a } },
      ];
      const artifactId = await seedArtifact(harness.database.pool, {
        ownerId: owner.userId,
        state: fixtureState(),
        anchors,
      });
      await harness.database.pool.query(
        `insert into "artifactShares" ("artifactId", "sharedWithUserId", "grantedByUserId", "role") values ($1, $2, $3, 'editor')`,
        [artifactId, editor.userId, owner.userId],
      );

      const ownerPage = await openEditor({
        browser,
        origin: harness.uiUrl,
        artifactId,
        cookie: ownerCookie,
      });
      const editorPage = await openEditor({
        browser,
        origin: harness.uiUrl,
        artifactId,
        cookie: editorCookie,
      });
      try {
        await waitForPageText(ownerPage.page, `[data-node-id="${ids.a}"]`, "Alpha tail");
        await waitForPageText(editorPage.page, `[data-node-id="${ids.a}"]`, "Alpha tail");

        await ownerPage.page.getByRole("button", { name: "History", exact: true }).click();
        const ownerPanel = ownerPage.page.locator("[data-doc-v2-history]");
        await ownerPanel.waitFor({ state: "visible" });
        await ownerPanel.getByLabel("Version name").fill("Baseline browser");
        await ownerPanel.getByRole("button", { name: "Save version" }).click();
        await ownerPanel.getByText("Named version: Baseline browser").waitFor({ state: "visible", timeout: 10_000 });

        await editorPage.page.getByRole("button", { name: "History", exact: true }).click();
        const editorPanel = editorPage.page.locator("[data-doc-v2-history]");
        await editorPanel.getByText("Named version: Baseline browser").waitFor({ state: "visible", timeout: 10_000 });
        await editorPanel.getByRole("button", { name: "Close version history" }).click();

        await ownerPanel.getByRole("button", { name: "Close version history" }).click();
        await ownerPage.page.locator(`[data-node-id="${ids.a}"]`).click();
        await ownerPage.page.keyboard.press("End");
        await ownerPage.page.keyboard.type(" edited");
        await waitForDraft(harness.database, artifactId, (draft) => draft.a.includes("edited"));
        await ownerPage.page.locator(`[data-node-id="${ids.b}"]`).click();
        await ownerPage.page.keyboard.press("End");
        await ownerPage.page.keyboard.type(" later");
        await waitForDraft(harness.database, artifactId, (draft) => draft.b.includes("later"));
        await waitForPageText(editorPage.page, `[data-node-id="${ids.b}"]`, "Beta later");

        const protectedResponse = await fetch(`${harness.apiUrl}/api/artifacts/${artifactId}/doc-v2/protection`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: harness.uiUrl, cookie: ownerCookie },
          body: JSON.stringify({ tabId: "main", add: [ids.b] }),
        });
        assert.equal(protectedResponse.status, 200);

        await ownerPage.page.getByRole("button", { name: "History", exact: true }).click();
        await ownerPanel.waitFor({ state: "visible" });
        await ownerPanel.getByText("Protected block").waitFor({ state: "visible", timeout: 10_000 });
        assert.match(await ownerPanel.innerText(), /D7 Owner \(Web\)/);

        await ownerPanel.getByLabel("History type").selectOption("named");
        await ownerPanel.getByText("Named version: Baseline browser").waitFor({ state: "visible" });
        await ownerPanel.getByText("Automatic version", { exact: true }).waitFor({ state: "hidden", timeout: 5_000 });
        assert.equal(
          await ownerPanel.getByText("Automatic version", { exact: true }).count(),
          0,
          "named filter hides automatic versions",
        );
        await ownerPanel.getByLabel("History type").selectOption("protection");
        await ownerPanel.getByText("Protected block").waitFor({ state: "visible" });
        await ownerPanel.getByText("Named version: Baseline browser").waitFor({ state: "hidden", timeout: 5_000 });
        assert.equal(await ownerPanel.getByText("Named version: Baseline browser").count(), 0);
        await ownerPanel.getByLabel("History type").selectOption("all");

        await ownerPage.page.locator(`[data-node-id="${ids.a}"]`).click();
        await ownerPanel
          .getByRole("button", { name: "Restore selected block from Baseline browser" })
          .waitFor({ state: "visible", timeout: 5_000 });
        await ownerPanel.getByRole("button", { name: "Restore selected block from Baseline browser" }).click();
        const restored = await waitForDraft(
          harness.database,
          artifactId,
          (draft) => draft.a === "Alpha tail" && draft.b === "Beta later",
        );
        assert.deepEqual(restored.protectedNodes, [ids.b], "restoring content never restores or clears protections");
        assert.equal(
          restored.anchors.some((anchor) => anchor.id === "browser-anchor-a"),
          true,
        );
        await waitForPageText(ownerPage.page, `[data-node-id="${ids.a}"]`, "Alpha tail");
        await waitForPageText(editorPage.page, `[data-node-id="${ids.a}"]`, "Alpha tail");
        await waitForPageText(editorPage.page, `[data-node-id="${ids.b}"]`, "Beta later");

        const sharesAfterRestore = await harness.database.pool.query(
          `select "role" from "artifactShares" where "artifactId" = $1 and "sharedWithUserId" = $2`,
          [artifactId, editor.userId],
        );
        assert.equal(sharesAfterRestore.rows[0]?.role, "editor", "restore leaves permissions unchanged");

        await ownerPage.page.reload({ waitUntil: "domcontentloaded" });
        await ownerPage.page.locator(".docv2-editor-shell").waitFor({ state: "visible", timeout: 20_000 });
        await waitForPageText(ownerPage.page, `[data-node-id="${ids.a}"]`, "Alpha tail");
        await waitForPageText(ownerPage.page, `[data-node-id="${ids.b}"]`, "Beta later");
        await ownerPage.page.getByRole("button", { name: "History", exact: true }).click();
        await ownerPanel.getByText("Restored version").waitFor({ state: "visible", timeout: 10_000 });
        await ownerPanel.getByText("Named version: Baseline browser").waitFor({ state: "visible" });
        await ownerPanel.getByRole("button", { name: "Close version history" }).click();

        await editorPage.page.getByRole("button", { name: "History", exact: true }).click();
        await editorPanel.getByText("Named version: Baseline browser").waitFor({ state: "visible", timeout: 10_000 });
        const seqBeforeRefusal = (await draftTextOf(harness.database, artifactId)).seq;
        const versionRow = await harness.database.pool.query(
          `select "versionId" from "documentV2Versions" where "artifactId" = $1 and "name" = 'Baseline browser' limit 1`,
          [artifactId],
        );
        const versionId = versionRow.rows[0]?.versionId as string;
        assert.equal(typeof versionId, "string");
        await harness.database.pool.query(
          `delete from "artifactShares" where "artifactId" = $1 and "sharedWithUserId" = $2`,
          [artifactId, editor.userId],
        );
        const revoked = await editorPage.context.request.post(
          `${harness.uiUrl}/api/artifacts/${artifactId}/doc-v2/restore`,
          {
            headers: { origin: harness.uiUrl, "content-type": "application/json" },
            data: { versionId, scope: "document", tabId: "main", idempotencyKey: "d7-revoked-restore" },
          },
        );
        assert.equal(
          [403, 404].includes(revoked.status()),
          true,
          `revoked editor restore refused (got ${revoked.status()})`,
        );
        const afterRefusal = await draftTextOf(harness.database, artifactId);
        assert.equal(afterRefusal.seq, seqBeforeRefusal, "a refused restore writes nothing");
      } finally {
        await ownerPage.context.close();
        await editorPage.context.close();
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);
