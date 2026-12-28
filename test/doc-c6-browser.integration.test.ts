import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { serve } from "@hono/node-server";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { escapeIdentifier, Pool } from "pg";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";

import { buildAnchorMap, type DocAnchor } from "@artiflow/domain/doc-operations";
import { validateDocState, type DocState } from "@artiflow/domain/doc";
import { createApiApp } from "../apps/api/src/app.ts";
import { createAuthHolder } from "../apps/api/src/auth-holder.ts";
import { loadConfig, type AppConfig } from "../apps/api/src/config.ts";
import { createDatabase, type Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import { drizzleDocumentStore } from "../apps/api/src/adapters/postgres/documents-store.ts";
import { postgresDocStore } from "../apps/api/src/adapters/postgres/doc-store.ts";
import { createRooms, type Rooms } from "../apps/api/src/collab/rooms.ts";
import { attachCollabServer, createSessionAuthorizer } from "../apps/api/src/collab/socket.ts";
import { wrapDocPersistenceMetadata } from "../apps/api/src/application/doc/transport.ts";
import { memoryStore, type MemoryDriver } from "./helpers/storage-fakes.ts";
import { seedTrustedAccount, signInTrustedAccount } from "./helpers/trusted-accounts.ts";
import { selectUntilEditorHolds } from "./helpers/doc-collab-browser.ts";

const MIGRATIONS = fileURLToPath(new URL("../drizzle", import.meta.url));
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DATABASE_URL = process.env.DATABASE_URL ?? "";
const READY = Boolean(DATABASE_URL && process.env.ARTIFLOW_AUTH_SECRET);
const SKIP = READY ? false : "DATABASE_URL or ARTIFLOW_AUTH_SECRET missing; run with --env-file=.env.local";
const SKIP_BROWSER = SKIP || !existsSync(chromium.executablePath()) ? "Playwright Chromium missing" : false;
declare const document: {
  querySelector(selector: string): {
    textContent: string | null;
    getAttribute(name: string): string | null;
  } | null;
  querySelectorAll(selector: string): ArrayLike<{
    textContent: string | null;
    getAttribute(name: string): string | null;
  }>;
  activeElement: { getAttribute(name: string): string | null } | null;
};
declare const window: { getSelection: () => { toString: () => string } | null };

const nodeIdOf = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;

const okState = (input: unknown): DocState => {
  const validated = validateDocState(input);
  assert.equal(validated.ok, true, validated.ok ? "" : `${validated.error.reason} at ${validated.error.pointer}`);
  if (!validated.ok) throw new Error("invalid fixture");
  return validated.value;
};

const seedDoc = () =>
  okState({
    formatVersion: 2,
    kind: "doc",
    doc: {
      type: "doc",
      attrs: { schemaVersion: 1 },
      content: [
        {
          type: "heading",
          attrs: { nodeId: nodeIdOf(1), level: 1 },
          content: [{ type: "text", text: "C6 enriquecido" }],
        },
        {
          type: "paragraph",
          attrs: { nodeId: nodeIdOf(2) },
          content: [{ type: "text", text: "Empieza aquí" }],
        },
      ],
    },
  });

const mentionDeleteDoc = () =>
  okState({
    formatVersion: 2,
    kind: "doc",
    doc: {
      type: "doc",
      attrs: { schemaVersion: 1 },
      content: [
        {
          type: "heading",
          attrs: { nodeId: nodeIdOf(1), level: 1 },
          content: [{ type: "text", text: "Mention deletion" }],
        },
        {
          type: "paragraph",
          attrs: { nodeId: nodeIdOf(2) },
          content: [{ type: "text", text: "inicio centro fin" }],
        },
      ],
    },
  });

const nestedMentionDoc = () =>
  okState({
    formatVersion: 2,
    kind: "doc",
    doc: {
      type: "doc",
      attrs: { schemaVersion: 1 },
      content: [
        {
          type: "heading",
          attrs: { nodeId: nodeIdOf(1), level: 1 },
          content: [{ type: "text", text: "Nested mention split" }],
        },
        {
          type: "bulletList",
          attrs: { nodeId: nodeIdOf(10) },
          content: [
            {
              type: "listItem",
              attrs: { nodeId: nodeIdOf(11) },
              content: [
                {
                  type: "paragraph",
                  attrs: { nodeId: nodeIdOf(12) },
                  content: [
                    { type: "text", text: "ab " },
                    { type: "mention", attrs: { nodeId: nodeIdOf(30), label: "María", userId: null } },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  });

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

const seedDocArtifact = async (
  pool: Pool,
  input: { ownerId: string; state: DocState; title: string; anchors?: DocAnchor[] },
): Promise<string> => {
  const anchors = input.anchors ?? [];
  const artifactId = randomUUID();
  const revisionId = randomUUID();
  await pool.query(`insert into artifacts ("id", "ownerId", "title", "kind") values ($1, $2, $3, 'doc')`, [
    artifactId,
    input.ownerId,
    input.title,
  ]);
  await pool.query(
    `insert into "artifactRevisions" ("id", "artifactId", "tabId", "revision", "formatVersion", "seqFrom", "seqTo", "sizeBytes", "sha256", "storageKey")
     values ($1, $2, 'main', 1, 2, 0, 0, $3, $4, $5)`,
    [revisionId, artifactId, JSON.stringify(input.state).length, "a".repeat(64), `artifacts/seed-${artifactId}`],
  );
  await pool.query(`update artifacts set "currentRevisionId" = $1, "observedSizeBytes" = $2 where id = $3`, [
    revisionId,
    JSON.stringify(input.state).length,
    artifactId,
  ]);
  await pool.query(
    `insert into "documentTabs" ("artifactId", "tabId", "name", "position", "currentRevisionId") values ($1, 'main', 'main', 0, $2)`,
    [artifactId, revisionId],
  );
  await pool.query(
    `insert into "documentDrafts" ("artifactId", "tabId", "seq", "formatVersion", "state", "anchors", "anchorMap", "protectedNodes")
     values ($1, 'main', 0, 2, $2::jsonb, $3::jsonb, $4::jsonb, '[]'::jsonb)`,
    [artifactId, JSON.stringify(input.state), JSON.stringify(anchors), JSON.stringify(buildAnchorMap(anchors))],
  );
  return artifactId;
};

type Harness = {
  apiUrl: string;
  uiUrl: string;
  database: Database;
  driver: MemoryDriver;
  stop: () => Promise<void>;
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
  };
  const workspace = memoryStore();
  let server: ReturnType<typeof serve> | null = null;
  let collab: Awaited<ReturnType<typeof attachCollabServer>> | null = null;
  let rooms: Rooms | null = null;
  let vite: ChildProcess | null = null;
  const rawUrl = new URL(DATABASE_URL);
  const admin = new Pool({ connectionString: DATABASE_URL, max: 1, connectionTimeoutMillis: 5000 });
  const databaseName = `artiflow_c6_browser_${randomUUID().replaceAll("-", "")}`;
  await admin.query("CREATE DATABASE " + escapeIdentifier(databaseName));
  const databaseUrl = new URL(rawUrl.toString());
  databaseUrl.pathname = `/${databaseName}`;
  const database = createDatabase(databaseUrl.toString());
  try {
    await migrate(drizzle(database.pool), { migrationsFolder: MIGRATIONS });
    const documents = drizzleDocumentStore(database);
    rooms = createRooms({
      store: documents,
      artifactStore: workspace.store,
      docPersistence: wrapDocPersistenceMetadata(postgresDocStore(database)),
      debounceMs: 20,
      log: () => undefined,
    });
    const holder = createAuthHolder({ config, database });
    const app = createApiApp({ config, database, store: workspace.store, auth: holder, docRooms: rooms });
    server = await new Promise<ReturnType<typeof serve>>((resolve, reject) => {
      const started = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: apiPort }, () => resolve(started));
      started.once("error", reject);
    });
    collab = await attachCollabServer({
      server,
      rooms,
      authorize: createSessionAuthorizer({ database, auth: holder.auth }),
      allowedOrigin: config.publicOrigin,
      reauthorizeMs: 60_000,
    });
    vite = spawn(
      "node",
      [
        path.join(ROOT, "node_modules/vite/bin/vite.js"),
        "--bypass-lock",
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
      driver: workspace.driver,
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
        await admin.query("DROP DATABASE IF EXISTS " + escapeIdentifier(databaseName)).catch(() => undefined);
        await admin.end().catch(() => undefined);
      },
    };
  } catch (error) {
    await collab?.close().catch(() => undefined);
    await rooms?.closeAll().catch(() => undefined);
    vite?.kill("SIGKILL");
    await database.close().catch(() => undefined);
    await admin.query("DROP DATABASE IF EXISTS " + escapeIdentifier(databaseName)).catch(() => undefined);
    await admin.end().catch(() => undefined);
    throw error;
  }
};

const openPage = async (input: {
  browser: Browser;
  uiUrl: string;
  cookie: string;
  pathname: string;
}): Promise<{ context: BrowserContext; page: Page }> => {
  const context = await input.browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const separator = input.cookie.indexOf("=");
  await context.addCookies([
    {
      name: input.cookie.slice(0, separator),
      value: input.cookie.slice(separator + 1),
      domain: "127.0.0.1",
      path: "/",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  const page = await context.newPage();
  await page.goto(`${input.uiUrl}${input.pathname}`, { waitUntil: "domcontentloaded" });
  return { context, page };
};

const waitSaved = async (page: Page): Promise<void> => {
  await page.waitForFunction(
    () =>
      document.querySelector('[data-testid="doc-connection"]')?.textContent === "Connected" &&
      document.querySelector('[data-testid="doc-save"]')?.textContent === "Saved",
    null,
    { timeout: 20_000 },
  );
};

const readDraftState = async (pool: Pool, artifactId: string): Promise<DocState> => {
  const rows = await pool.query<{ state: DocState }>(
    `select state from "documentDrafts" where "artifactId" = $1 and "tabId" = 'main'`,
    [artifactId],
  );
  const state = rows.rows[0]?.state;
  assert.ok(state, "the draft state exists");
  return okState(state);
};

const docNodeInlineText = (state: DocState, nodeId: string): string => {
  const find = (node: unknown): Record<string, unknown> | null => {
    if (typeof node !== "object" || node === null) return null;
    const record = node as Record<string, unknown>;
    const attrs = record.attrs as Record<string, unknown> | undefined;
    if (attrs?.nodeId === nodeId) return record;
    if (Array.isArray(record.content)) {
      for (const child of record.content) {
        const found = find(child);
        if (found !== null) return found;
      }
    }
    return null;
  };
  const found = find(state.doc);
  if (found === null || !Array.isArray(found.content)) return "";
  return found.content
    .map((child) => {
      const record = child as Record<string, unknown>;
      if (record.type === "text") return String(record.text ?? "");
      if (record.type === "hardBreak") return "\n";
      return "\uFFFC";
    })
    .join("");
};

const readDraftAnchors = async (pool: Pool, artifactId: string): Promise<DocAnchor[]> => {
  const rows = await pool.query<{ anchors: DocAnchor[] }>(
    `select anchors from "documentDrafts" where "artifactId" = $1 and "tabId" = 'main'`,
    [artifactId],
  );
  return rows.rows[0]?.anchors ?? [];
};

const paragraphInlineText = (state: DocState, nodeId: string): string => {
  const paragraph = state.doc.content.find((node) => node.attrs.nodeId === nodeId);
  if (paragraph === undefined || paragraph.type !== "paragraph") return "";
  return paragraph.content
    .map((child) => (child.type === "text" ? child.text : child.type === "hardBreak" ? "\n" : "\uFFFC"))
    .join("");
};

const formattingMenuItem = async (page: Page, label: string): Promise<void> => {
  const trigger = page.getByRole("button", { name: "More text formatting", exact: true });
  const item = page.getByRole("menuitem", { name: new RegExp(`^${label}\\b`) });
  await trigger.click();
  await item.waitFor({ state: "visible", timeout: 5000 });
  await item.click();
};

const insertMenuItem = async (page: Page, label: string): Promise<void> => {
  const trigger = page.getByRole("button", { name: "Insert", exact: true });
  const item = page.getByRole("menuitem", { name: label, exact: true });
  await trigger.click();
  const opened = await item
    .waitFor({ state: "visible", timeout: 1500 })
    .then(() => true)
    .catch(() => false);
  if (!opened) {
    await trigger.focus();
    await trigger.click();
  }
  await item.waitFor({ state: "visible", timeout: 5000 });
  await item.click();
};

test(
  "C6 browser: rich blocks, inline elements, editing and reopen without loss, and mentions never grant access",
  { skip: SKIP_BROWSER, timeout: 180_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const owner = await seedTrustedAccount(harness.database, { name: "C6 Owner" });
      const mentioned = await seedTrustedAccount(harness.database, { name: "María" });
      const cookie = await signInTrustedAccount(harness.apiUrl, harness.uiUrl, owner);
      const artifactId = await seedDocArtifact(harness.database.pool, {
        ownerId: owner.userId,
        title: "C6 rich doc",
        state: seedDoc(),
      });
      const { context, page } = await openPage({
        browser,
        uiUrl: harness.uiUrl,
        cookie,
        pathname: `/edit/${artifactId}`,
      });
      try {
        await page.waitForSelector(".doc-editor-content", { timeout: 15_000 });
        await waitSaved(page);

        const paragraph = page.locator(".doc-editor-content p", { hasText: "Empieza aquí" }).first();
        await paragraph.click();
        await page.keyboard.press("End");
        await page.keyboard.type(" marcado");
        await selectUntilEditorHolds({
          page,
          nodeId: nodeIdOf(2),
          expected: "marcado",
          attempt: async () => {
            await page.keyboard.press("End");
            for (let index = 0; index < 7; index += 1) await page.keyboard.press("Shift+ArrowLeft");
          },
        });
        await page.getByRole("button", { name: "Underline", exact: true }).click();
        await formattingMenuItem(page, "Highlight");
        await formattingMenuItem(page, "Subscript");
        await formattingMenuItem(page, "Superscript");
        await page.waitForFunction(
          () => document.activeElement?.getAttribute("aria-label") === "Document content",
          null,
          { timeout: 5000 },
        );
        await page.keyboard.press("ArrowRight");
        await page.waitForFunction(() => (window.getSelection()?.toString() ?? "") === "", null, { timeout: 5000 });
        await page.waitForFunction(
          () =>
            document.querySelectorAll(".doc-editor-content u").length >= 1 &&
            document.querySelectorAll(".doc-editor-content mark").length >= 1 &&
            document.querySelectorAll(".doc-editor-content sub").length >= 1 &&
            document.querySelectorAll(".doc-editor-content sup").length >= 1,
          null,
          { timeout: 6000 },
        );

        await insertMenuItem(page, "Date");
        const dateDialog = page.getByRole("dialog", { name: "Insert date" });
        await dateDialog.waitFor({ state: "visible", timeout: 5000 });
        await dateDialog.getByLabel("Start date").fill("2026-03-15");
        await dateDialog.getByLabel("End date").fill("2026-03-20");
        await dateDialog.getByRole("button", { name: "Insert date" }).click();
        await page.waitForSelector('.doc-date input[aria-label="Date value"]', { timeout: 5000 });
        assert.equal(await page.locator('.doc-date input[aria-label="Date value"]').inputValue(), "2026-03-15");
        assert.equal(await page.locator('.doc-date input[aria-label="Date end"]').inputValue(), "2026-03-20");

        await insertMenuItem(page, "Mention");
        const mentionDialog = page.getByRole("dialog", { name: "Insert mention" });
        await mentionDialog.waitFor({ state: "visible", timeout: 5000 });
        await mentionDialog.getByLabel("Mention name").fill("María");
        await mentionDialog.getByLabel("Mention user reference").fill(mentioned.userId);
        await mentionDialog.getByRole("button", { name: "Insert mention" }).click();
        await page.waitForSelector('.doc-mention input[aria-label="Mention name"]', { timeout: 5000 });
        assert.equal(await page.locator(".doc-mention").getAttribute("data-mention-user-id"), mentioned.userId);
        await waitSaved(page);
        await page.locator('.doc-mention input[aria-label="Mention name"]').fill("María López");

        await insertMenuItem(page, "Local select");
        const selectDialog = page.getByRole("dialog", { name: "Insert local select" });
        await selectDialog.waitFor({ state: "visible", timeout: 5000 });
        await selectDialog.getByLabel("Local options").fill("Pendiente, En progreso, Completado");
        await selectDialog.getByLabel("Allow multiple selections").check();
        await selectDialog.getByRole("button", { name: "Insert local select" }).click();
        const localSelect = page.locator(".doc-local-select select");
        await localSelect.waitFor({ state: "visible", timeout: 5000 });
        assert.equal(await localSelect.getAttribute("multiple"), "");
        await localSelect.selectOption(["Pendiente", "Completado"]);
        await waitSaved(page);

        await insertMenuItem(page, "Bullet list");
        await page.waitForFunction(() => document.querySelectorAll(".doc-editor-content ul li").length >= 1, null, {
          timeout: 6000,
        });
        await page.keyboard.type("Nivel uno");
        await page.keyboard.press("Enter");
        await page.keyboard.type("Nivel dos");
        await page.keyboard.press("Tab");
        await page.waitForFunction(
          () =>
            Array.from(document.querySelectorAll(".doc-editor-content ul li ul li")).some((item) =>
              (item.textContent ?? "").includes("Nivel dos"),
            ),
          null,
          { timeout: 6000 },
        );
        await waitSaved(page);

        await insertMenuItem(page, "Callout");
        const calloutDialog = page.getByRole("dialog", { name: "Insert callout" });
        await calloutDialog.waitFor({ state: "visible", timeout: 5000 });
        await calloutDialog.getByLabel("Callout type").selectOption("warning");
        await calloutDialog.getByLabel("Callout title").fill("Aviso C6");
        await calloutDialog.getByRole("button", { name: "Insert callout" }).click();
        const callout = page.locator(".doc-callout").first();
        await callout.waitFor({ state: "visible", timeout: 5000 });
        await waitSaved(page);
        await callout.locator('input[aria-label="Callout title"]').fill("Aviso editado");
        await callout.locator('select[aria-label="Callout type"]').selectOption("error");
        await callout.locator(".doc-callout-body p").click();
        await page.keyboard.type("Cuerpo del aviso");
        await waitSaved(page);

        await insertMenuItem(page, "Toggle");
        const toggleDialog = page.getByRole("dialog", { name: "Insert toggle" });
        await toggleDialog.waitFor({ state: "visible", timeout: 5000 });
        await toggleDialog.getByLabel("Toggle title").fill("Detalles C6");
        await toggleDialog.getByRole("button", { name: "Insert toggle" }).click();
        const toggle = page.locator(".doc-toggle").first();
        await toggle.waitFor({ state: "visible", timeout: 5000 });
        await waitSaved(page);
        await toggle.locator('input[aria-label="Toggle title"]').fill("Detalles editados");
        await toggle.locator(".doc-toggle-content p").click();
        await page.keyboard.type("Contenido desplegable");
        await waitSaved(page);
        await toggle.locator('button[aria-label="Toggle section"]').click();
        assert.equal(await toggle.getAttribute("data-open"), "false");
        await waitSaved(page);

        const expectedFragments = [
          "marcado",
          "underline",
          "highlight",
          "subscript",
          "superscript",
          "2026-03-15",
          "2026-03-20",
          "María López",
          mentioned.userId,
          "Pendiente",
          "Completado",
          "Nivel dos",
          "Aviso editado",
          "error",
          "Cuerpo del aviso",
          "Detalles editados",
          "Contenido desplegable",
        ];
        const deadline = Date.now() + 12_000;
        let saved = await readDraftState(harness.database.pool, artifactId);
        while (Date.now() < deadline) {
          const types = saved.doc.content.map((block) => block.type);
          const text = JSON.stringify(saved);
          if (
            types.includes("callout") &&
            types.includes("toggle") &&
            types.includes("bulletList") &&
            expectedFragments.every((fragment) => text.includes(fragment))
          )
            break;
          await new Promise((resolve) => setTimeout(resolve, 250));
          saved = await readDraftState(harness.database.pool, artifactId);
        }
        const savedJson = JSON.stringify(saved);
        for (const fragment of expectedFragments) {
          assert.equal(
            savedJson.includes(fragment),
            true,
            `draft state persisted ${fragment}; missing ${expectedFragments.filter((item) => !savedJson.includes(item)).join(", ")}; types ${saved.doc.content.map((block) => block.type).join(",")}; json ${savedJson.slice(0, 4000)}`,
          );
        }
        assert.equal(savedJson.includes('"type":"callout"'), true);
        assert.equal(savedJson.includes('"type":"localSelect"'), true);
        assert.equal(savedJson.includes('"type":"mention"'), true);
        assert.equal(savedJson.includes('"type":"date"'), true);
        assert.equal(savedJson.includes('"type":"toggle"'), true);

        await page.reload({ waitUntil: "domcontentloaded" });
        await page.waitForSelector(".doc-editor-content", { timeout: 15_000 });
        await waitSaved(page);
        await page.waitForFunction(
          () =>
            document.querySelectorAll(".doc-editor-content u").length >= 1 &&
            document.querySelectorAll(".doc-editor-content ul li ul li").length >= 1 &&
            (document.querySelector('.doc-toggle input[aria-label="Toggle title"]') as { value?: string } | null)
              ?.value === "Detalles editados",
          null,
          { timeout: 10_000 },
        );
        assert.equal(await page.locator('.doc-date input[aria-label="Date value"]').inputValue(), "2026-03-15");
        assert.equal(await page.locator('.doc-mention input[aria-label="Mention name"]').inputValue(), "María López");
        const reloadedValues = await page.evaluate(() =>
          Array.from(
            (
              document.querySelector(".doc-local-select select") as {
                selectedOptions?: ArrayLike<{ value: string }>;
              } | null
            )?.selectedOptions ?? [],
            (option) => option.value,
          ),
        );
        assert.deepEqual(reloadedValues, ["Pendiente", "Completado"]);
        assert.equal(
          await page.locator('.doc-callout input[aria-label="Callout title"]').inputValue(),
          "Aviso editado",
        );
        assert.equal(await page.locator('.doc-callout select[aria-label="Callout type"]').inputValue(), "error");
        assert.equal((await page.locator(".doc-callout-body").innerText()).includes("Cuerpo del aviso"), true);
        const reloadedToggle = page.locator(".doc-toggle").first();
        assert.equal(await reloadedToggle.getAttribute("data-open"), "false");
        assert.equal(
          await reloadedToggle.locator('input[aria-label="Toggle title"]').inputValue(),
          "Detalles editados",
        );
        assert.equal(
          (await reloadedToggle.locator(".doc-toggle-content").textContent())?.includes("Contenido desplegable"),
          true,
        );
        assert.equal((await page.locator(".doc-editor-content").innerText()).includes("Nivel dos"), true);

        const mentionedCookie = await signInTrustedAccount(harness.apiUrl, harness.uiUrl, mentioned);
        const deniedDocument = await fetch(`${harness.uiUrl}/api/artifacts/${artifactId}/document`, {
          headers: { cookie: mentionedCookie },
          signal: AbortSignal.timeout(10_000),
        });
        assert.equal(deniedDocument.ok, false, "being mentioned in the document never grants read access");
        assert.ok([403, 404].includes(deniedDocument.status));
        const deniedArtifact = await fetch(`${harness.uiUrl}/api/artifacts/${artifactId}`, {
          headers: { cookie: mentionedCookie },
          signal: AbortSignal.timeout(10_000),
        });
        assert.equal(deniedArtifact.ok, false);
      } finally {
        await context.close();
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);

test(
  "C6 browser: deleting mentions with Backspace or Delete saves and persists without surrounding text loss",
  { skip: SKIP_BROWSER, timeout: 180_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const owner = await seedTrustedAccount(harness.database, { name: "C6 Delete Owner" });
      const mentioned = await seedTrustedAccount(harness.database, { name: "María" });
      const cookie = await signInTrustedAccount(harness.apiUrl, harness.uiUrl, owner);
      const artifactId = await seedDocArtifact(harness.database.pool, {
        ownerId: owner.userId,
        title: "C6 mention deletion",
        state: mentionDeleteDoc(),
      });
      const { context, page } = await openPage({
        browser,
        uiUrl: harness.uiUrl,
        cookie,
        pathname: `/edit/${artifactId}`,
      });
      try {
        await page.waitForSelector(".doc-editor-content", { timeout: 15_000 });
        await waitSaved(page);
        const placeAfterInicio = async (): Promise<void> => {
          await selectUntilEditorHolds({
            page,
            nodeId: nodeIdOf(2),
            expected: "inicio ",
            attempt: async () => {
              await page.keyboard.press("Home");
              for (let index = 0; index < 7; index += 1) await page.keyboard.press("Shift+ArrowRight");
            },
          });
          await page.evaluate(() => {
            const selection = window.getSelection() as { collapseToEnd(): void } | null;
            selection?.collapseToEnd();
          });
          await page.waitForFunction(
            () => {
              const content = document.querySelector(".doc-editor-content") as unknown as {
                editor: { state: { selection: { empty: boolean; $from: { parentOffset: number } } } };
              };
              const selection = content.editor.state.selection;
              return selection.empty && selection.$from.parentOffset === 7;
            },
            null,
            { timeout: 5000 },
          );
        };
        await placeAfterInicio();
        await insertMenuItem(page, "Mention");
        const firstDialog = page.getByRole("dialog", { name: "Insert mention" });
        await firstDialog.waitFor({ state: "visible", timeout: 5000 });
        await firstDialog.getByLabel("Mention name").fill("Primera");
        await firstDialog.getByLabel("Mention user reference").fill(mentioned.userId);
        await firstDialog.getByRole("button", { name: "Insert mention" }).click();
        await page.waitForSelector('.doc-mention input[aria-label="Mention name"]', { timeout: 5000 });
        await waitSaved(page);
        for (let index = 0; index < 7; index += 1) await page.keyboard.press("ArrowRight");
        await insertMenuItem(page, "Mention");
        const secondDialog = page.getByRole("dialog", { name: "Insert mention" });
        await secondDialog.waitFor({ state: "visible", timeout: 5000 });
        await secondDialog.getByLabel("Mention name").fill("Segunda");
        await secondDialog.getByLabel("Mention user reference").fill(mentioned.userId);
        await secondDialog.getByRole("button", { name: "Insert mention" }).click();
        await page.waitForFunction(() => document.querySelectorAll(".doc-mention").length === 2, null, {
          timeout: 5000,
        });
        await waitSaved(page);
        let saved = await readDraftState(harness.database.pool, artifactId);
        let savedJson = JSON.stringify(saved);
        assert.equal(savedJson.includes('"label":"Primera"'), true);
        assert.equal(savedJson.includes('"label":"Segunda"'), true);
        assert.equal(paragraphInlineText(saved, nodeIdOf(2)), "inicio \uFFFCcentro \uFFFCfin");

        await page.keyboard.press("Backspace");
        await waitSaved(page);
        saved = await readDraftState(harness.database.pool, artifactId);
        savedJson = JSON.stringify(saved);
        assert.equal(savedJson.includes('"label":"Primera"'), true, "the first mention stays after Backspace");
        assert.equal(savedJson.includes('"label":"Segunda"'), false, "Backspace deletes the second mention");
        assert.equal(paragraphInlineText(saved, nodeIdOf(2)), "inicio \uFFFCcentro fin");

        await placeAfterInicio();
        await page.keyboard.press("Delete");
        await waitSaved(page);
        saved = await readDraftState(harness.database.pool, artifactId);
        savedJson = JSON.stringify(saved);
        assert.equal(savedJson.includes('"type":"mention"'), false, "Delete removes the remaining mention");
        assert.equal(paragraphInlineText(saved, nodeIdOf(2)), "inicio centro fin");
        assert.equal(await page.locator('[data-testid="doc-save"]').textContent(), "Saved");
        assert.equal(await page.getByText("The last change could not be saved").count(), 0);

        await page.reload({ waitUntil: "domcontentloaded" });
        await page.waitForSelector(".doc-editor-content", { timeout: 15_000 });
        await waitSaved(page);
        await page.waitForFunction(() => document.querySelectorAll(".doc-mention").length === 0, null, {
          timeout: 5000,
        });
        const reloadedText = await page.locator(".doc-editor-content").innerText();
        assert.equal(reloadedText.includes("inicio"), true);
        assert.equal(reloadedText.includes("centro"), true);
        assert.equal(reloadedText.includes("fin"), true);
        assert.equal(await page.locator(".doc-mention").count(), 0);
      } finally {
        await context.close();
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);

test(
  "C6 browser: typing and Enter before a mention inside a list keeps the mention and comment anchors",
  { skip: SKIP_BROWSER, timeout: 180_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const owner = await seedTrustedAccount(harness.database, { name: "C6 Nested Owner" });
      const cookie = await signInTrustedAccount(harness.apiUrl, harness.uiUrl, owner);
      const anchors: DocAnchor[] = [
        {
          id: "mention-comment",
          type: "comment",
          tabId: "main",
          target: { kind: "node", nodeId: nodeIdOf(30) },
        },
        {
          id: "ab-comment",
          type: "comment",
          tabId: "main",
          target: { kind: "text", nodeId: nodeIdOf(12), start: 0, end: 2 },
        },
      ];
      const artifactId = await seedDocArtifact(harness.database.pool, {
        ownerId: owner.userId,
        title: "C6 nested mention split",
        state: nestedMentionDoc(),
        anchors,
      });
      const { context, page } = await openPage({
        browser,
        uiUrl: harness.uiUrl,
        cookie,
        pathname: `/edit/${artifactId}`,
      });
      try {
        await page.waitForSelector(".doc-editor-content", { timeout: 15_000 });
        await waitSaved(page);
        const paragraph = page.locator(`.doc-editor-content [data-node-id="${nodeIdOf(12)}"]`).first();
        await paragraph.click();
        await page.keyboard.press("Home");
        for (let index = 0; index < 3; index += 1) await page.keyboard.press("ArrowRight");
        await page.keyboard.type("X");
        await page.keyboard.press("Enter");
        await page.waitForFunction(() => document.querySelectorAll(".doc-editor-content ul li").length >= 2, null, {
          timeout: 5000,
        });
        await waitSaved(page);
        assert.equal(await page.locator('[data-testid="doc-save"]').textContent(), "Saved");
        assert.equal(await page.getByText("The last change could not be saved").count(), 0);
        const saved = await readDraftState(harness.database.pool, artifactId);
        const savedJson = JSON.stringify(saved);
        assert.equal((savedJson.match(/"type":"mention"/g) ?? []).length, 1);
        assert.equal(savedJson.includes('"label":"María"'), true);
        assert.equal(docNodeInlineText(saved, nodeIdOf(12)), "ab X");
        const savedAnchors = await readDraftAnchors(harness.database.pool, artifactId);
        assert.deepEqual(savedAnchors.map((anchor) => anchor.id).sort(), ["ab-comment", "mention-comment"]);
        assert.equal(savedAnchors.find((anchor) => anchor.id === "mention-comment")?.target.nodeId, nodeIdOf(30));

        await page.reload({ waitUntil: "domcontentloaded" });
        await page.waitForSelector(".doc-editor-content", { timeout: 15_000 });
        await waitSaved(page);
        assert.equal(await page.locator(".doc-mention").count(), 1);
        assert.equal(await page.locator('.doc-mention input[aria-label="Mention name"]').inputValue(), "María");
        assert.equal((await page.locator(".doc-editor-content ul li").count()) >= 2, true);
        assert.equal(await page.getByText("The last change could not be saved").count(), 0);
      } finally {
        await context.close();
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);
