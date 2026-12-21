import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import net, { type Socket } from "node:net";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { serve } from "@hono/node-server";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { escapeIdentifier, Pool } from "pg";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";

import { validateDocV2State, type DocV2State } from "@artiflow/domain/doc-v2";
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
import { publicApiResource } from "../apps/api/src/oauth.ts";
import { memoryStore } from "./helpers/storage-fakes.ts";
import { createPkce } from "./helpers/oauth.ts";
import { seedTrustedAccount, signInTrustedAccount, type TrustedAccount } from "./helpers/trusted-accounts.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DRIZZLE = fileURLToPath(new URL("../drizzle", import.meta.url));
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
  const workspace = memoryStore();
  let server: ReturnType<typeof serve> | null = null;
  let collab: CollabServer | null = null;
  let rooms: Rooms | null = null;
  let vite: ChildProcess | null = null;
  let admin: Pool | null = null;
  let databaseName = "";
  const sockets = new Set<Socket>();
  const rawUrl = new URL(DATABASE_URL);
  admin = new Pool({ connectionString: DATABASE_URL, max: 1, connectionTimeoutMillis: 5000 });
  databaseName = `artiflow_d5_browser_${randomUUID().replaceAll("-", "")}`;
  await admin.query("SELECT 1");
  await admin.query("CREATE DATABASE " + escapeIdentifier(databaseName));
  const databaseUrl = new URL(rawUrl.toString());
  databaseUrl.pathname = `/${databaseName}`;
  const database = createDatabase(databaseUrl.toString());
  try {
    await migrate(drizzle(database.pool), { migrationsFolder: DRIZZLE });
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
      started.on("connection", (socket: Socket) => {
        sockets.add(socket);
        socket.once("close", () => sockets.delete(socket));
      });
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
          for (const socket of sockets) socket.destroy();
          sockets.clear();
        });
        await database.close().catch(() => undefined);
        await admin?.query("DROP DATABASE IF EXISTS " + escapeIdentifier(databaseName)).catch(() => undefined);
        await admin?.end().catch(() => undefined);
      },
    };
  } catch (error) {
    await collab?.close().catch(() => undefined);
    await rooms?.closeAll().catch(() => undefined);
    vite?.kill("SIGKILL");
    await database.close().catch(() => undefined);
    await admin?.query("DROP DATABASE IF EXISTS " + escapeIdentifier(databaseName)).catch(() => undefined);
    await admin?.end().catch(() => undefined);
    throw error;
  }
};

const nodeId = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;
const ids = { heading: nodeId(1), price: nodeId(2), note: nodeId(3), inserted: nodeId(4) } as const;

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

const fixtureState = (): DocV2State =>
  okState([
    { type: "heading", attrs: { nodeId: ids.heading, level: 1 }, content: [{ type: "text", text: "Presupuesto" }] },
    paragraph(ids.price, "El precio es $15.000 por mes."),
    paragraph(ids.note, "Nota de alcance."),
  ]);

const seedArtifact = async (
  pool: Pool,
  input: { ownerId: string; state: DocV2State; anchors: DocV2Anchor[] },
): Promise<string> => {
  const artifactId = randomUUID();
  const revisionId = randomUUID();
  const bytes = JSON.stringify(input.state);
  await pool.query(
    `insert into artifacts ("id", "ownerId", "title", "kind") values ($1, $2, 'D5 Sugerencias', 'markdown')`,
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
  await page.locator(`[data-node-id="${ids.price}"]`).waitFor({ state: "visible", timeout: 20_000 });
  return { context, page };
};

const draftOf = async (
  database: Database,
  artifactId: string,
): Promise<{ seq: number; price: string; note: string; inserted: string | null }> => {
  const rows = await database.pool.query<{ seq: number; state: unknown }>(
    `select "seq", "state" from "documentDrafts" where "artifactId" = $1 and "tabId" = 'main'`,
    [artifactId],
  );
  const row = rows.rows[0];
  assert.ok(row);
  const checked = validateDocV2State(row.state);
  assert.equal(checked.ok, true);
  if (!checked.ok) throw new Error("invalid draft");
  const textOf = (target: string): string | null => {
    const visit = (node: unknown): string | null => {
      if (typeof node !== "object" || node === null) return null;
      const record = node as Record<string, unknown>;
      const attrs = record.attrs as Record<string, unknown> | undefined;
      if (attrs?.nodeId === target)
        return Array.isArray(record.content)
          ? record.content
              .map((child) =>
                typeof child === "object" && child !== null && (child as { type?: unknown }).type === "text"
                  ? String((child as { text?: unknown }).text ?? "")
                  : "",
              )
              .join("")
          : "";
      if (!Array.isArray(record.content)) return null;
      for (const child of record.content) {
        const found = visit(child);
        if (found !== null) return found;
      }
      return null;
    };
    return visit(checked.value.doc);
  };
  return {
    seq: row.seq,
    price: textOf(ids.price) ?? "",
    note: textOf(ids.note) ?? "",
    inserted: textOf(ids.inserted),
  };
};

const waitForDraft = async (
  database: Database,
  artifactId: string,
  predicate: (draft: Awaited<ReturnType<typeof draftOf>>) => boolean,
  timeoutMs = 15_000,
): Promise<Awaited<ReturnType<typeof draftOf>>> => {
  const deadline = Date.now() + timeoutMs;
  let last = await draftOf(database, artifactId);
  while (Date.now() < deadline) {
    if (predicate(last)) return last;
    await new Promise((resolve) => setTimeout(resolve, 150));
    last = await draftOf(database, artifactId);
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

const waitForLocator = async (locator: ReturnType<Page["locator"]>, timeoutMs = 12_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown = null;
  while (Date.now() < deadline) {
    try {
      await locator.first().waitFor({ state: "visible", timeout: 1000 });
      return;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("locator did not appear");
};

const createSuggestionViaSession = async (
  page: Page,
  input: { artifactId: string; intervention: string; ops: unknown[] },
): Promise<{ id: string; status: string }> => {
  const created = await page.evaluate(
    async (args) => {
      const response = await fetch(`/api/artifacts/${args.artifactId}/doc-v2/suggestions`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json", accept: "application/json", origin: args.origin },
        body: JSON.stringify({ tabId: "main", intervention: args.intervention, ops: args.ops }),
      });
      return { status: response.status, body: (await response.json()) as Record<string, unknown> };
    },
    { ...input, origin: new URL(page.url()).origin },
  );
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.status, "open");
  return { id: String(created.body.id), status: String(created.body.status) };
};

const openSuggestions = async (page: Page): Promise<void> => {
  const toggle = page.getByRole("button", { name: "Show suggestions", exact: true });
  if ((await toggle.count()) > 0) await toggle.click();
  await page.locator("[data-doc-v2-suggestions]").waitFor({ state: "visible", timeout: 10_000 });
};

const signIn = async (harness: Harness, account: TrustedAccount): Promise<string> =>
  signInTrustedAccount(harness.apiUrl, harness.uiUrl, account);

const earnApiToken = async (harness: Harness, cookie: string): Promise<string> => {
  const redirectUri = "http://127.0.0.1:5173/oauth/callback";
  const resource = publicApiResource({ publicOrigin: harness.uiUrl });
  const request = (path: string, init: RequestInit = {}) =>
    fetch(`${harness.apiUrl}${path}`, { ...init, signal: AbortSignal.timeout(30_000) });
  const registration = await request("/api/auth/oauth2/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "D5 suggestions e2e",
      redirect_uris: [redirectUri],
      application_type: "native",
      token_endpoint_auth_method: "none",
      resources: [resource],
    }),
  });
  if (registration.status !== 201)
    throw new Error(`registration failed: HTTP ${registration.status} ${await registration.text()}`);
  const { client_id: clientId } = (await registration.json()) as { client_id: string };
  const pkce = createPkce();
  const params = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: "artifacts:read artifacts:write",
    resource,
    state: randomUUID(),
    code_challenge: pkce.challenge,
    code_challenge_method: "S256",
  });
  const authorized = await request(`/api/auth/oauth2/authorize?${params}`, {
    headers: { cookie },
    redirect: "manual",
  });
  if (authorized.status !== 200) throw new Error(`authorize failed: HTTP ${authorized.status}`);
  const { url } = (await authorized.json()) as { url: string };
  const consent = await request("/api/auth/oauth2/consent", {
    method: "POST",
    headers: { "content-type": "application/json", origin: harness.uiUrl, cookie },
    body: JSON.stringify({ accept: true, oauth_query: url.slice("/consent?".length) }),
  });
  if (consent.status !== 200) throw new Error(`consent failed: HTTP ${consent.status} ${await consent.text()}`);
  const callback = (await consent.json()) as { url: string };
  const code = new URL(callback.url).searchParams.get("code") ?? "";
  assert.ok(code.length > 0);
  const exchanged = await request("/api/auth/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: clientId,
      redirect_uri: redirectUri,
      code,
      code_verifier: pkce.verifier,
      resource,
    }).toString(),
  });
  if (exchanged.status !== 200) throw new Error(`exchange failed: HTTP ${exchanged.status} ${await exchanged.text()}`);
  return ((await exchanged.json()) as { access_token: string }).access_token;
};

test(
  "D5 browser flow: two sessions review grouped suggestions, commenter cannot decide, owner accepts atomically, divergence and own withdraw",
  { skip: SKIP_BROWSER, timeout: 240_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch({ args: ["--remote-debugging-port=0"] });
    try {
      const owner = await seedTrustedAccount(harness.database, { name: "D5 Browser Owner" });
      const commenter = await seedTrustedAccount(harness.database, { name: "D5 Browser Commenter" });
      const ownerCookie = await signIn(harness, owner);
      const commenterCookie = await signIn(harness, commenter);
      const anchors: DocV2Anchor[] = [
        { id: "browser-anchor-price", type: "comment", tabId: "main", target: { kind: "node", nodeId: ids.price } },
      ];
      const artifactId = await seedArtifact(harness.database.pool, {
        ownerId: owner.userId,
        state: fixtureState(),
        anchors,
      });
      await harness.database.pool.query(
        `insert into "artifactShares" ("artifactId", "sharedWithUserId", "grantedByUserId", "role") values ($1, $2, $3, 'commenter')`,
        [artifactId, commenter.userId, owner.userId],
      );

      const ownerPage = await openEditor({ browser, origin: harness.uiUrl, artifactId, cookie: ownerCookie });
      const commenterPage = await openEditor({
        browser,
        origin: harness.uiUrl,
        artifactId,
        cookie: commenterCookie,
      });
      try {
        await waitForPageText(ownerPage.page, `[data-node-id="${ids.price}"]`, "El precio es $15.000 por mes.");
        await waitForPageText(commenterPage.page, `[data-node-id="${ids.price}"]`, "El precio es $15.000 por mes.");

        await createSuggestionViaSession(commenterPage.page, {
          artifactId,
          intervention: "browser-batch-1",
          ops: [
            {
              op: "replace_range",
              target: { nodeId: ids.price },
              start: 13,
              end: 20,
              content: [{ type: "text", text: "$18.000" }],
            },
          ],
        });
        await createSuggestionViaSession(commenterPage.page, {
          artifactId,
          intervention: "browser-batch-1",
          ops: [{ op: "insert_nodes", parent: "doc", index: 3, nodes: [paragraph(ids.inserted, "Bloque sugerido")] }],
        });

        await commenterPage.page.reload({ waitUntil: "domcontentloaded" });
        await commenterPage.page.locator(".docv2-editor-shell").waitFor({ state: "visible", timeout: 20_000 });
        await commenterPage.page
          .getByRole("button", { name: "Show suggestions", exact: true })
          .waitFor({ state: "visible" });
        const commenterToggleGroup = commenterPage.page.getByRole("group", { name: "Suggestions" });
        await commenterToggleGroup.getByText("2 open").waitFor({ state: "visible", timeout: 10_000 });
        await openSuggestions(commenterPage.page);
        const commenterPanel = commenterPage.page.locator("[data-doc-v2-suggestions]");
        await commenterPanel.getByLabel("Group suggestions by").selectOption("intervention");
        const commenterGroup = commenterPanel.locator('[data-suggestion-group="intervention:browser-batch-1"]');
        await commenterGroup.waitFor({ state: "visible", timeout: 10_000 });
        assert.match(await commenterGroup.innerText(), /D5 Browser Commenter \(Web\)/);
        assert.equal(await commenterPanel.getByRole("button", { name: "Accept", exact: true }).count(), 0);
        assert.equal(await commenterPanel.getByRole("button", { name: "Reject", exact: true }).count(), 0);
        assert.equal(await commenterPanel.getByRole("button", { name: /^Accept group/ }).count(), 0);
        assert.equal(await commenterPanel.getByRole("button", { name: "Withdraw", exact: true }).count(), 2);

        await openSuggestions(ownerPage.page);
        const ownerPanel = ownerPage.page.locator("[data-doc-v2-suggestions]");
        await ownerPanel.getByLabel("Group suggestions by").selectOption("intervention");
        const ownerGroup = ownerPanel.locator('[data-suggestion-group="intervention:browser-batch-1"]');
        await ownerGroup.waitFor({ state: "visible", timeout: 10_000 });
        assert.match(await ownerGroup.innerText(), /Original: El precio es \$15\.000 por mes\./);
        assert.match(await ownerGroup.innerText(), /Proposed: El precio es \$18\.000 por mes\./);
        assert.match(await ownerGroup.innerText(), /Bloque sugerido/);
        await ownerGroup.getByRole("button", { name: "Accept group Intervention browser-batch-1" }).click();

        const accepted = await waitForDraft(
          harness.database,
          artifactId,
          (draft) => draft.price === "El precio es $18.000 por mes." && draft.inserted === "Bloque sugerido",
        );
        assert.equal(accepted.seq > 0, true);
        await waitForPageText(ownerPage.page, `[data-node-id="${ids.price}"]`, "El precio es $18.000 por mes.");
        await commenterPage.page.reload({ waitUntil: "domcontentloaded" });
        await commenterPage.page.locator(".docv2-editor-shell").waitFor({ state: "visible", timeout: 20_000 });
        await waitForPageText(commenterPage.page, `[data-node-id="${ids.price}"]`, "El precio es $18.000 por mes.");
        await waitForPageText(commenterPage.page, `[data-node-id="${ids.inserted}"]`, "Bloque sugerido");
        await openSuggestions(commenterPage.page);
        await commenterPanel.getByLabel("Group suggestions by").selectOption("intervention");
        await commenterPanel.getByLabel("Suggestion status").selectOption("all");
        await waitForLocator(commenterPanel.locator('[data-suggestion-status="accepted"]'));
        assert.equal(await commenterPanel.locator('[data-suggestion-status="accepted"]').count(), 2);

        await createSuggestionViaSession(commenterPage.page, {
          artifactId,
          intervention: "browser-divergent",
          ops: [
            {
              op: "replace_range",
              target: { nodeId: ids.price },
              start: 13,
              end: 20,
              content: [{ type: "text", text: "$21.000" }],
            },
          ],
        });
        await commenterPage.page.reload({ waitUntil: "domcontentloaded" });
        await commenterPage.page.locator(".docv2-editor-shell").waitFor({ state: "visible", timeout: 20_000 });
        await openSuggestions(commenterPage.page);
        await commenterPanel.getByLabel("Group suggestions by").selectOption("intervention");
        await commenterPanel.getByLabel("Suggestion status").selectOption("open");
        const divergentGroup = commenterPanel.locator('[data-suggestion-group="intervention:browser-divergent"]');
        await divergentGroup.waitFor({ state: "visible", timeout: 10_000 });

        await ownerPage.page.locator(`[data-node-id="${ids.price}"]`).click();
        await ownerPage.page.keyboard.press("End");
        await ownerPage.page.keyboard.type(" ajustado");
        await waitForDraft(harness.database, artifactId, (draft) => draft.price.includes("ajustado"));
        await ownerPage.page.reload({ waitUntil: "domcontentloaded" });
        await ownerPage.page.locator(".docv2-editor-shell").waitFor({ state: "visible", timeout: 20_000 });
        await waitForPageText(ownerPage.page, `[data-node-id="${ids.price}"]`, "ajustado");
        await openSuggestions(ownerPage.page);
        await commenterPage.page.reload({ waitUntil: "domcontentloaded" });
        await commenterPage.page.locator(".docv2-editor-shell").waitFor({ state: "visible", timeout: 20_000 });
        await waitForPageText(commenterPage.page, `[data-node-id="${ids.price}"]`, "ajustado");
        await openSuggestions(commenterPage.page);
        await commenterPanel.getByLabel("Group suggestions by").selectOption("intervention");
        await commenterPanel.getByLabel("Suggestion status").selectOption("open");
        const refreshedDivergentGroup = commenterPanel.locator(
          '[data-suggestion-group="intervention:browser-divergent"]',
        );
        await refreshedDivergentGroup.waitFor({ state: "visible", timeout: 12_000 });
        await refreshedDivergentGroup.getByText("Content changed since this suggestion was made.").waitFor({
          state: "visible",
          timeout: 12_000,
        });
        assert.match(await refreshedDivergentGroup.innerText(), /Current: El precio es \$18\.000 por mes\. ajustado/);

        await ownerPanel.getByLabel("Group suggestions by").selectOption("intervention");
        await ownerPanel.getByLabel("Suggestion status").selectOption("open");
        const ownerDivergentGroup = ownerPanel.locator('[data-suggestion-group="intervention:browser-divergent"]');
        await ownerDivergentGroup.waitFor({ state: "visible", timeout: 12_000 });
        await ownerDivergentGroup.getByText("Content changed since this suggestion was made.").waitFor({
          state: "visible",
          timeout: 12_000,
        });
        const seqBeforeRefusal = (await draftOf(harness.database, artifactId)).seq;
        assert.equal(
          await ownerDivergentGroup.getByRole("button", { name: "Accept", exact: true }).count(),
          0,
          "a diverged suggestion hides its individual Accept action",
        );
        assert.equal(
          await ownerDivergentGroup.getByRole("button", { name: /^Accept group/ }).count(),
          0,
          "a group with a diverged suggestion hides Accept group",
        );
        await ownerDivergentGroup
          .getByText("Accept is unavailable while the text differs; reject or withdraw it instead.")
          .waitFor({ state: "visible", timeout: 12_000 });
        await new Promise((resolve) => setTimeout(resolve, 500));
        const afterRefusal = await draftOf(harness.database, artifactId);
        assert.equal(afterRefusal.seq, seqBeforeRefusal);
        assert.equal(afterRefusal.price, "El precio es $18.000 por mes. ajustado");
        const suggestionStatus = async (targetLabel: string): Promise<string | null> => {
          const rows = await harness.database.pool.query<{ status: string }>(
            `select "status" from "documentV2Suggestions" where "artifactId" = $1 and "intervention" = $2`,
            [artifactId, targetLabel],
          );
          return rows.rows[0]?.status ?? null;
        };
        assert.equal(await suggestionStatus("browser-divergent"), "open");
        await ownerDivergentGroup.getByRole("button", { name: "Reject", exact: true }).click();
        await new Promise((resolve) => setTimeout(resolve, 150));
        const rejectedDeadline = Date.now() + 10_000;
        while (Date.now() < rejectedDeadline) {
          if ((await suggestionStatus("browser-divergent")) === "rejected") break;
          await new Promise((resolve) => setTimeout(resolve, 150));
        }
        assert.equal(await suggestionStatus("browser-divergent"), "rejected");

        await createSuggestionViaSession(commenterPage.page, {
          artifactId,
          intervention: "browser-withdraw",
          ops: [
            {
              op: "replace_range",
              target: { nodeId: ids.note },
              start: 0,
              end: 4,
              content: [{ type: "text", text: "Otra" }],
            },
          ],
        });
        await commenterPage.page.reload({ waitUntil: "domcontentloaded" });
        await commenterPage.page.locator(".docv2-editor-shell").waitFor({ state: "visible", timeout: 20_000 });
        await openSuggestions(commenterPage.page);
        await commenterPanel.getByLabel("Group suggestions by").selectOption("intervention");
        await commenterPanel.getByLabel("Suggestion status").selectOption("open");
        const withdrawGroup = commenterPanel.locator('[data-suggestion-group="intervention:browser-withdraw"]');
        await withdrawGroup.waitFor({ state: "visible", timeout: 10_000 });
        await withdrawGroup.getByRole("button", { name: "Withdraw", exact: true }).click();
        await commenterPanel.getByLabel("Suggestion status").selectOption("withdrawn");
        await waitForLocator(commenterPanel.locator('[data-suggestion-status="withdrawn"]'));
        assert.equal(await suggestionStatus("browser-withdraw"), "withdrawn");
        const afterWithdraw = await draftOf(harness.database, artifactId);
        assert.equal(afterWithdraw.note, "Nota de alcance.");

        await createSuggestionViaSession(commenterPage.page, {
          artifactId,
          intervention: "dos palabras",
          ops: [
            {
              op: "replace_range",
              target: { nodeId: ids.note },
              start: 0,
              end: 4,
              content: [{ type: "text", text: "Otra" }],
            },
          ],
        });
        await createSuggestionViaSession(commenterPage.page, {
          artifactId,
          intervention: "rechazo con espacios",
          ops: [
            {
              op: "replace_range",
              target: { nodeId: ids.inserted },
              start: 0,
              end: 6,
              content: [{ type: "text", text: "Otro" }],
            },
          ],
        });
        await ownerPage.page.reload({ waitUntil: "domcontentloaded" });
        await ownerPage.page.locator(".docv2-editor-shell").waitFor({ state: "visible", timeout: 20_000 });
        await openSuggestions(ownerPage.page);
        const spacedPanel = ownerPage.page.locator("[data-doc-v2-suggestions]");
        await spacedPanel.getByLabel("Group suggestions by").selectOption("intervention");
        await spacedPanel.getByLabel("Suggestion status").selectOption("open");
        const spacedAcceptGroup = spacedPanel.locator('[data-suggestion-group="intervention:dos palabras"]');
        await spacedAcceptGroup.waitFor({ state: "visible", timeout: 10_000 });
        await spacedAcceptGroup.getByRole("button", { name: "Accept group Intervention dos palabras" }).click();
        await waitForDraft(harness.database, artifactId, (draft) => draft.note === "Otra de alcance.");
        assert.equal(await suggestionStatus("dos palabras"), "accepted");
        const spacedRejectGroup = spacedPanel.locator('[data-suggestion-group="intervention:rechazo con espacios"]');
        await spacedRejectGroup.waitFor({ state: "visible", timeout: 10_000 });
        await spacedRejectGroup.getByRole("button", { name: "Reject group Intervention rechazo con espacios" }).click();
        const rejectedSpacedDeadline = Date.now() + 10_000;
        while (Date.now() < rejectedSpacedDeadline) {
          if ((await suggestionStatus("rechazo con espacios")) === "rejected") break;
          await new Promise((resolve) => setTimeout(resolve, 150));
        }
        assert.equal(await suggestionStatus("rechazo con espacios"), "rejected");
        const afterSpaced = await draftOf(harness.database, artifactId);
        assert.equal(afterSpaced.inserted, "Bloque sugerido");

        await createSuggestionViaSession(commenterPage.page, {
          artifactId,
          intervention: "browser-http-path",
          ops: [
            {
              op: "replace_range",
              target: { nodeId: ids.inserted },
              start: 0,
              end: 6,
              content: [{ type: "text", text: "Asunto" }],
            },
          ],
        });
        const httpSuggestionRows = await harness.database.pool.query<{ id: string }>(
          `select "id" from "documentV2Suggestions" where "artifactId" = $1 and "intervention" = 'browser-http-path'`,
          [artifactId],
        );
        const httpSuggestionId = httpSuggestionRows.rows[0]?.id;
        assert.ok(httpSuggestionId);
        const apiToken = await earnApiToken(harness, ownerCookie);
        const decidePath = `${harness.apiUrl}/api/v1/artifacts/${artifactId}/doc-v2/suggestions/${httpSuggestionId}/decide`;
        const decideBody = JSON.stringify({
          tabId: "main",
          verdict: "accept",
          idempotencyKey: "d5-http-path-accept",
        });
        const decidedResponse = await fetch(decidePath, {
          method: "POST",
          headers: { authorization: `Bearer ${apiToken}`, "content-type": "application/json" },
          body: decideBody,
          signal: AbortSignal.timeout(20_000),
        });
        const decidedText = await decidedResponse.text();
        assert.equal(decidedResponse.status, 200, decidedText);
        const decidedBody = JSON.parse(decidedText) as {
          verdict: string;
          replayed: boolean;
          suggestions: { status: string }[];
        };
        assert.equal(decidedBody.verdict, "accept");
        assert.equal(decidedBody.replayed, false);
        assert.equal(decidedBody.suggestions[0]?.status, "accepted");
        const afterHttp = await waitForDraft(
          harness.database,
          artifactId,
          (draft) => draft.inserted === "Asunto sugerido",
        );
        const replayResponse = await fetch(decidePath, {
          method: "POST",
          headers: { authorization: `Bearer ${apiToken}`, "content-type": "application/json" },
          body: decideBody,
          signal: AbortSignal.timeout(20_000),
        });
        const replayText = await replayResponse.text();
        assert.equal(replayResponse.status, 200, replayText);
        const replayBody = JSON.parse(replayText) as {
          replayed: boolean;
          suggestions: { status: string }[];
        };
        assert.equal(replayBody.replayed, true);
        assert.equal(replayBody.suggestions[0]?.status, "accepted");
        const afterReplay = await draftOf(harness.database, artifactId);
        assert.equal(afterReplay.seq, afterHttp.seq);
        assert.equal(afterReplay.inserted, "Asunto sugerido");
      } finally {
        await ownerPage.context.close();
        await commenterPage.context.close();
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);
