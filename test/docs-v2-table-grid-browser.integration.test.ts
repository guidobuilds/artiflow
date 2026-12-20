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
import { buildAnchorMap } from "@artiflow/domain/doc-v2-operations";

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

type BrowserElement = {
  textContent: string | null;
  innerText: string;
  nodeType: number;
  parentElement: BrowserElement | null;
  children: ArrayLike<BrowserElement>;
  getAttribute: (name: string) => string | null;
  closest: (selector: string) => BrowserElement | null;
  querySelectorAll: (selector: string) => ArrayLike<BrowserElement>;
};
type SelectionNode = BrowserElement & { nodeType: number };
declare const document: {
  querySelector: (selector: string) => BrowserElement | null;
  querySelectorAll: (selector: string) => ArrayLike<BrowserElement>;
};
declare const window: {
  getSelection: () => { anchorNode: SelectionNode | null } | null;
};
declare const Node: { readonly TEXT_NODE: number };
declare const navigator: { clipboard: { readText: () => Promise<string> } };

const MIGRATIONS = fileURLToPath(new URL("../drizzle", import.meta.url));
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DATABASE_URL = process.env.DATABASE_URL ?? "";
const READY = Boolean(DATABASE_URL && process.env.ARTIFLOW_AUTH_SECRET);
const SKIP = READY
  ? false
  : "DATABASE_URL or ARTIFLOW_AUTH_SECRET missing; run with the disposable integration environment";
const NO_BROWSER = existsSync(chromium.executablePath())
  ? false
  : "Playwright Chromium not installed; browser e2e covers this";
const SKIP_BROWSER = SKIP || NO_BROWSER;

type Harness = {
  apiUrl: string;
  uiUrl: string;
  database: Database;
  stop: () => Promise<void>;
};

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

const portIsListening = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
    socket.setTimeout(500, () => {
      socket.destroy();
      resolve(false);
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
  assert.notEqual(apiPort, uiPort);
  assert.equal(await portIsListening(apiPort), false, "API port is free before serving");
  assert.equal(await portIsListening(uiPort), false, "dashboard port is free before serving");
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
  const databaseRef: { current: Database | null } = { current: null };
  let server: ReturnType<typeof serve> | null = null;
  let collab: CollabServer | null = null;
  let rooms: Rooms | null = null;
  let vite: ChildProcess | null = null;
  let admin: Pool | null = null;
  let databaseName = "";
  const rawUrl = new URL(DATABASE_URL);
  admin = new Pool({ connectionString: DATABASE_URL, max: 1, connectionTimeoutMillis: 5000 });
  databaseName = `artiflow_table_grid_${randomUUID().replaceAll("-", "")}`;
  await admin.query("CREATE DATABASE " + escapeIdentifier(databaseName));
  const databaseUrl = new URL(rawUrl.toString());
  databaseUrl.pathname = `/${databaseName}`;
  const database = createDatabase(databaseUrl.toString());
  databaseRef.current = database;
  try {
    await migrate(drizzle(database.pool), { migrationsFolder: MIGRATIONS });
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

const nodeIdOf = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;

const rawState = (content: unknown[]): Record<string, unknown> => ({
  formatVersion: 2,
  kind: "doc",
  doc: { type: "doc", attrs: { schemaVersion: 1 }, content },
});

const okState = (input: unknown): DocV2State => {
  const validated = validateDocV2State(input);
  assert.equal(validated.ok, true, validated.ok ? "" : `${validated.error.reason} at ${validated.error.pointer}`);
  if (!validated.ok) throw new Error("invalid fixture");
  return validated.value;
};

const paragraph = (nodeId: string, text: string) => ({
  type: "paragraph",
  attrs: { nodeId },
  content: text === "" ? [] : [{ type: "text", text }],
});

const heading = (nodeId: string, text: string) => ({
  type: "heading",
  attrs: { nodeId, level: 1 },
  content: [{ type: "text", text }],
});

const tableCell = (kind: "tableHeader" | "tableCell", nodeId: string, paragraphId: string, text: string) => ({
  type: kind,
  attrs: { nodeId },
  content: [paragraph(paragraphId, text)],
});

const tableRow = (nodeId: string, cells: unknown[]) => ({ type: "tableRow", attrs: { nodeId }, content: cells });

const ids = {
  heading: nodeIdOf(1),
  before: nodeIdOf(2),
  after: nodeIdOf(3),
  table: nodeIdOf(10),
  headerRow: nodeIdOf(11),
  hA: nodeIdOf(12),
  pHA: nodeIdOf(13),
  hB: nodeIdOf(14),
  pHB: nodeIdOf(15),
  hC: nodeIdOf(16),
  pHC: nodeIdOf(17),
  hD: nodeIdOf(18),
  pHD: nodeIdOf(19),
  rowA: nodeIdOf(20),
  cA: nodeIdOf(21),
  pCA: nodeIdOf(22),
  cB: nodeIdOf(23),
  pCB: nodeIdOf(24),
  cC: nodeIdOf(25),
  pCC: nodeIdOf(26),
  cD: nodeIdOf(27),
  pCD: nodeIdOf(28),
  rowB: nodeIdOf(29),
  cA3: nodeIdOf(30),
  pCA3: nodeIdOf(31),
  cB3: nodeIdOf(32),
  pCB3: nodeIdOf(33),
  cC3: nodeIdOf(34),
  pCC3: nodeIdOf(35),
  cD3: nodeIdOf(36),
  pCD3: nodeIdOf(37),
} as const;

const fixtureState = (): DocV2State =>
  okState(
    rawState([
      heading(ids.heading, "Tablas C4"),
      paragraph(ids.before, "Bloque antes"),
      {
        type: "table",
        attrs: {
          nodeId: ids.table,
          columns: [
            { key: "a", label: "A", type: "text", formula: null, alignment: "left" },
            { key: "b", label: "B", type: "text", formula: null },
            { key: "c", label: "C", type: "text", formula: null },
            { key: "d", label: "D", type: "text", formula: null },
          ],
        },
        content: [
          tableRow(ids.headerRow, [
            tableCell("tableHeader", ids.hA, ids.pHA, "A1"),
            tableCell("tableHeader", ids.hB, ids.pHB, "B1"),
            tableCell("tableHeader", ids.hC, ids.pHC, "C1"),
            tableCell("tableHeader", ids.hD, ids.pHD, "D1"),
          ]),
          tableRow(ids.rowA, [
            tableCell("tableCell", ids.cA, ids.pCA, "A2"),
            tableCell("tableCell", ids.cB, ids.pCB, "B2"),
            tableCell("tableCell", ids.cC, ids.pCC, "C2"),
            tableCell("tableCell", ids.cD, ids.pCD, "D2"),
          ]),
          tableRow(ids.rowB, [
            tableCell("tableCell", ids.cA3, ids.pCA3, "A3"),
            tableCell("tableCell", ids.cB3, ids.pCB3, "B3"),
            tableCell("tableCell", ids.cC3, ids.pCC3, "C3"),
            tableCell("tableCell", ids.cD3, ids.pCD3, "D3"),
          ]),
        ],
      },
      paragraph(ids.after, ""),
    ]),
  );

type TableNode = Extract<DocV2BlockNode, { type: "table" }>;
type TableRowNode = TableNode["content"][number];
type TableCellNode = TableRowNode["content"][number];

const tablesOf = (state: DocV2State): TableNode[] =>
  state.doc.content.filter((node): node is TableNode => node.type === "table");

const tableOf = (state: DocV2State, tableId = ids.table): TableNode => {
  const table = tablesOf(state).find((node) => node.attrs.nodeId === tableId);
  assert.ok(table, `table ${tableId} exists`);
  return table;
};

const cellTextOf = (cell: { content: TableCellNode["content"] }): string =>
  cell.content
    .map((block) => {
      if (block.type !== "paragraph") return "";
      return block.content.map((child) => (child.type === "text" ? child.text : "")).join("");
    })
    .join("\n");

const allCellIds = (table: TableNode): string[] =>
  table.content.flatMap((row) => row.content.map((cell) => cell.attrs.nodeId));

const cellByText = (table: TableNode, text: string): { nodeId: string; rowIndex: number; cellIndex: number } => {
  for (const [rowIndex, row] of table.content.entries()) {
    for (const [cellIndex, cell] of row.content.entries()) {
      if (cellTextOf(cell).includes(text)) return { nodeId: cell.attrs.nodeId, rowIndex, cellIndex };
    }
  }
  throw new Error(`cell with text ${text} not found`);
};

const seedArtifact = async (
  pool: Pool,
  input: { ownerId: string; state: DocV2State; title: string },
): Promise<string> => {
  const artifactId = randomUUID();
  const revisionId = randomUUID();
  await pool.query(`insert into artifacts ("id", "ownerId", "title", "kind") values ($1, $2, $3, 'markdown')`, [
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
     values ($1, 'main', 0, 2, $2::jsonb, '[]'::jsonb, $3::jsonb, '[]'::jsonb)`,
    [artifactId, JSON.stringify(input.state), JSON.stringify(buildAnchorMap([]))],
  );
  return artifactId;
};

const draftState = async (database: Database, artifactId: string): Promise<{ seq: number; state: DocV2State }> => {
  const rows = await database.pool.query<{ seq: number; state: unknown }>(
    `select seq, state from "documentDrafts" where "artifactId" = $1 and "tabId" = 'main'`,
    [artifactId],
  );
  const row = rows.rows[0];
  assert.ok(row);
  const validated = validateDocV2State(row.state);
  assert.equal(validated.ok, true, validated.ok ? "" : `${validated.error.reason} at ${validated.error.pointer}`);
  if (!validated.ok) throw new Error("invalid draft");
  return { seq: row.seq, state: validated.value };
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
      domain: "127.0.0.1",
      path: "/",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: input.origin });
  const page = await context.newPage();
  page.on("pageerror", (error) => console.log("[browser pageerror]", error.message));
  page.on("console", (message) => {
    if (message.type() === "error") console.log("[browser console]", message.text().slice(0, 300));
  });
  await page.goto(`${input.origin}/edit/${input.artifactId}`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".docv2-editor-content", { timeout: 10_000 });
  await page.waitForFunction(
    () =>
      document.querySelector('[data-testid="docv2-connection"]')?.textContent === "Connected" &&
      document.querySelector('[data-testid="docv2-save"]')?.textContent === "Saved",
    null,
    { timeout: 20_000 },
  );
  return { context, page };
};

const waitSaved = async (page: Page, timeout = 15_000): Promise<void> => {
  await page.waitForFunction(
    () => document.querySelector('[data-testid="docv2-save"]')?.textContent === "Saved",
    null,
    { timeout },
  );
};

const waitDraft = async (
  database: Database,
  artifactId: string,
  predicate: (state: DocV2State) => void,
  timeout = 15_000,
): Promise<DocV2State> => {
  const deadline = Date.now() + timeout;
  let last: DocV2State | null = null;
  let failure: unknown = null;
  while (Date.now() < deadline) {
    const draft = await draftState(database, artifactId);
    last = draft.state;
    try {
      predicate(draft.state);
      return draft.state;
    } catch (error) {
      failure = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  throw new Error(
    `draft did not converge: ${failure instanceof Error ? failure.message : "timeout"}; tables=${JSON.stringify(
      last === null
        ? null
        : tablesOf(last).map((table) => ({
            rows: table.content.length,
            columns: table.attrs.columns.map((column) => column.key),
            cells: table.content.map((row) => row.content.length),
          })),
    )}`,
  );
};

const cellLocator = (page: Page, cellId: string) => page.locator(`[data-node-id="${cellId}"]`).first();

const openTableMenu = async (page: Page, cellId: string): Promise<void> => {
  await cellLocator(page, cellId).click({ button: "right" });
  await page.getByRole("menu", { name: "Table actions" }).waitFor({ state: "visible", timeout: 5_000 });
};

const chooseTableAction = async (page: Page, action: string): Promise<void> => {
  await page.getByRole("menuitem", { name: action, exact: true }).click();
  await page.getByRole("menu", { name: "Table actions" }).waitFor({ state: "hidden", timeout: 5_000 });
};

const activeCellId = async (page: Page): Promise<string | null> =>
  page.evaluate(() => {
    const selection = window.getSelection();
    const node = selection?.anchorNode ?? null;
    if (node === null) return null;
    const element: BrowserElement | null = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
    return element?.closest("td[data-node-id], th[data-node-id]")?.getAttribute("data-node-id") ?? null;
  });

const tableDomShape = async (
  page: Page,
  tableId: string,
): Promise<{ rows: number; columns: number; cellIds: string[] }> =>
  page.evaluate((id) => {
    const table = document.querySelector(`table[data-node-id="${id}"]`);
    if (table === null) return { rows: 0, columns: 0, cellIds: [] };
    const rows = Array.from(table.querySelectorAll("tr"));
    const cells = Array.from(table.querySelectorAll("th, td"));
    return {
      rows: rows.length,
      columns: rows[0]?.querySelectorAll("th, td").length ?? 0,
      cellIds: cells.map((cell) => cell.getAttribute("data-node-id") ?? ""),
    };
  }, tableId);

test(
  "table grid controls shape tables through the real editor with keyboard, context menu, copy and undo",
  { skip: SKIP_BROWSER, timeout: 240_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch({ args: ["--remote-debugging-port=0"] });
    try {
      const { apiUrl, uiUrl, database } = harness;
      const owner = await seedTrustedAccount(database, { name: "Table Grid Owner" });
      const cookie = await signInTrustedAccount(apiUrl, uiUrl, owner);
      const artifactId = await seedArtifact(database.pool, {
        ownerId: owner.userId,
        title: "Grilla de tablas",
        state: fixtureState(),
      });
      const { context, page } = await openEditor({ browser, origin: uiUrl, artifactId, cookie });

      try {
        await page.locator(`table[data-node-id="${ids.table}"]`).waitFor({ state: "visible", timeout: 10_000 });
        const initialShape = await tableDomShape(page, ids.table);
        assert.equal(initialShape.rows, 3);
        assert.equal(initialShape.columns, 4);

        const beforeSeq = (await draftState(database, artifactId)).seq;
        await cellLocator(page, ids.after).click();
        await page.getByRole("button", { name: "Insert", exact: true }).click();
        await page.getByRole("menuitem", { name: "Table", exact: true }).click();
        const picker = page.getByRole("dialog", { name: "Insert table" });
        await picker.waitFor({ state: "visible", timeout: 3_000 });
        await picker.getByLabel("Rows").fill("3");
        await picker.getByLabel("Columns").fill("5");
        await page.keyboard.press("Escape");
        await picker.waitFor({ state: "hidden", timeout: 3_000 });
        await page.waitForTimeout(500);
        assert.equal(await page.locator("table[data-node-id]").count(), 1, "Escape inserts nothing");
        const unchanged = await draftState(database, artifactId);
        assert.equal(unchanged.seq, beforeSeq);
        assert.equal(tablesOf(unchanged.state).length, 1);

        await page.getByRole("button", { name: "Insert", exact: true }).click();
        await page.getByRole("menuitem", { name: "Table", exact: true }).click();
        const picker2 = page.getByRole("dialog", { name: "Insert table" });
        await picker2.waitFor({ state: "visible", timeout: 3_000 });
        await picker2.getByLabel("Rows").fill("2");
        await picker2.getByLabel("Columns").fill("4");
        await picker2.getByRole("button", { name: "Insert table" }).click();
        await page.waitForFunction(() => document.querySelectorAll("table[data-node-id]").length === 2, null, {
          timeout: 8_000,
        });
        const withPickerTable = await waitDraft(database, artifactId, (state) => {
          const tables = tablesOf(state);
          assert.equal(tables.length, 2);
          const inserted = tables[1] as TableNode;
          assert.equal(inserted.content.length, 2);
          assert.equal(inserted.attrs.columns.length, 4);
          assert.equal(inserted.content[0]?.content.length, 4);
          assert.equal(inserted.content[1]?.content.length, 4);
          assert.equal(inserted.content[0]?.content[0]?.type, "tableHeader");
          assert.equal(inserted.content[1]?.content[0]?.type, "tableCell");
        });
        const insertedTable = tablesOf(withPickerTable)[1] as TableNode;
        const insertedShape = await tableDomShape(page, insertedTable.attrs.nodeId);
        assert.equal(insertedShape.rows, 2);
        assert.equal(insertedShape.columns, 4);
        await waitSaved(page);
        await page.getByRole("button", { name: "Undo" }).click();
        await waitDraft(database, artifactId, (state) => {
          assert.equal(tablesOf(state).length, 1);
        });
        await page.waitForFunction(() => document.querySelectorAll("table[data-node-id]").length === 1, null, {
          timeout: 8_000,
        });

        const beforeMenu = await draftState(database, artifactId);
        await page.locator(`td[data-node-id="${ids.cA}"]`).click();
        await openTableMenu(page, ids.cA);
        const menu = page.getByRole("menu", { name: "Table actions" });
        for (const name of [
          "Insert row above",
          "Insert row below",
          "Insert column before",
          "Insert column after",
          "Delete row",
          "Delete column",
          "Delete table",
          "Move row up",
          "Move row down",
          "Move column left",
          "Move column right",
          "Merge cells",
          "Split cell",
          "Increase column width",
          "Decrease column width",
          "Copy as Markdown",
          "Copy as TSV",
        ]) {
          await menu.getByRole("menuitem", { name, exact: true }).waitFor({ state: "visible", timeout: 3_000 });
        }
        await page.keyboard.press("Escape");
        await menu.waitFor({ state: "hidden", timeout: 3_000 });
        const afterMenu = await draftState(database, artifactId);
        assert.equal(afterMenu.seq, beforeMenu.seq, "Escape from the menu changes nothing");
        assert.deepEqual(tablesOf(afterMenu.state), tablesOf(beforeMenu.state));

        await page.locator(`td[data-node-id="${ids.cA}"]`).click();
        await openTableMenu(page, ids.cA);
        await chooseTableAction(page, "Insert row above");
        await waitDraft(database, artifactId, (state) => {
          const table = tableOf(state);
          assert.equal(table.content.length, 4);
          assert.equal(table.content[0]?.attrs.nodeId, ids.headerRow);
          assert.equal(table.content[2]?.attrs.nodeId, ids.rowA);
          assert.equal(table.content[3]?.attrs.nodeId, ids.rowB);
          const insertedRow = table.content[1] as TableNode["content"][number];
          assert.notEqual(insertedRow.attrs.nodeId, ids.rowA);
          assert.equal(insertedRow.content.length, 4);
          assert.equal(
            insertedRow.content.every((cell) => cell.type === "tableCell"),
            true,
          );
          assert.equal(cellByText(table, "A2").rowIndex, 2);
          assert.equal(allCellIds(table).includes(ids.cB), true);
        });
        assert.equal(await activeCellId(page), ids.cA, "insert row above keeps selection on the clicked cell");
        const afterRowAbove = await draftState(database, artifactId);
        const insertedAboveRow = tableOf(afterRowAbove.state).content[1] as TableNode["content"][number];
        const insertedAboveCellIds = insertedAboveRow.content.map((cell) => cell.attrs.nodeId);

        await page.locator(`td[data-node-id="${ids.cA}"]`).click();
        await openTableMenu(page, ids.cA);
        await chooseTableAction(page, "Insert row below");
        await waitDraft(database, artifactId, (state) => {
          const table = tableOf(state);
          assert.equal(table.content.length, 5);
          assert.equal(table.content[0]?.attrs.nodeId, ids.headerRow);
          assert.equal(table.content[4]?.attrs.nodeId, ids.rowB);
          assert.equal(table.content[2]?.attrs.nodeId, ids.rowA);
        });
        assert.equal(await activeCellId(page), ids.cA, "insert row below keeps selection");
        const afterRowBelow = await draftState(database, artifactId);
        const insertedBelowRow = tableOf(afterRowBelow.state).content[3] as TableNode["content"][number];
        const insertedBelowCellIds = insertedBelowRow.content.map((cell) => cell.attrs.nodeId);

        await page.locator(`[data-node-id="${insertedAboveCellIds[0]}"]`).click();
        await openTableMenu(page, insertedAboveCellIds[0] as string);
        await chooseTableAction(page, "Delete row");
        await waitDraft(database, artifactId, (state) => {
          const table = tableOf(state);
          assert.equal(table.content.length, 4);
          assert.equal(
            allCellIds(table).some((id) => insertedAboveCellIds.includes(id)),
            false,
          );
          assert.equal(table.content[0]?.attrs.nodeId, ids.headerRow);
          assert.equal(table.content[1]?.attrs.nodeId, ids.rowA);
          assert.equal(table.content[2]?.attrs.nodeId, insertedBelowRow.attrs.nodeId);
          assert.equal(table.content[3]?.attrs.nodeId, ids.rowB);
        });
        assert.equal(
          await activeCellId(page),
          insertedBelowCellIds[0],
          "delete row moves selection to a neighbor cell",
        );
        await page.locator(`td[data-node-id="${insertedBelowCellIds[0]}"]`).click();
        await openTableMenu(page, insertedBelowCellIds[0] as string);
        await chooseTableAction(page, "Delete row");
        await waitDraft(database, artifactId, (state) => {
          const table = tableOf(state);
          assert.equal(table.content.length, 3);
          assert.deepEqual(
            table.content.map((row) => row.attrs.nodeId),
            [ids.headerRow, ids.rowA, ids.rowB],
          );
        });

        await page.locator(`td[data-node-id="${ids.cB}"]`).click();
        await openTableMenu(page, ids.cB);
        await chooseTableAction(page, "Insert column before");
        const afterColBefore = await waitDraft(database, artifactId, (state) => {
          const table = tableOf(state);
          assert.equal(table.attrs.columns.length, 5);
          assert.equal(
            table.content.every((row) => row.content.length === 5),
            true,
          );
          assert.equal(table.attrs.columns[2]?.key, "b");
          assert.equal(table.attrs.columns[0]?.key, "a");
          assert.equal(new Set(table.attrs.columns.map((column) => column.key)).size, 5);
          assert.equal(allCellIds(table).includes(ids.cB), true);
          assert.equal(cellByText(table, "B2").cellIndex, 2);
        });
        assert.equal(await activeCellId(page), ids.cB, "insert column before keeps selection");
        const beforeColumnCells = tableOf(afterColBefore).content.map((row) => row.content[1]?.attrs.nodeId ?? "");
        const beforeColumnKey = tableOf(afterColBefore).attrs.columns[1]?.key ?? "";

        await page.locator(`td[data-node-id="${ids.cB}"]`).click();
        await openTableMenu(page, ids.cB);
        await chooseTableAction(page, "Insert column after");
        const afterColAfter = await waitDraft(database, artifactId, (state) => {
          const table = tableOf(state);
          assert.equal(table.attrs.columns.length, 6);
          assert.equal(
            table.content.every((row) => row.content.length === 6),
            true,
          );
          assert.equal(cellByText(table, "B2").cellIndex, 2);
          assert.equal(new Set(table.attrs.columns.map((column) => column.key)).size, 6);
        });
        assert.equal(await activeCellId(page), ids.cB, "insert column after keeps selection");
        const afterColumnCells = tableOf(afterColAfter).content.map((row) => row.content[3]?.attrs.nodeId ?? "");
        const afterColumnKey = tableOf(afterColAfter).attrs.columns[3]?.key ?? "";

        await page.locator(`[data-node-id="${afterColumnCells[1]}"]`).click();
        await openTableMenu(page, afterColumnCells[1] as string);
        await chooseTableAction(page, "Delete column");
        await waitDraft(database, artifactId, (state) => {
          const table = tableOf(state);
          assert.equal(table.attrs.columns.length, 5);
          assert.equal(allCellIds(table).includes(ids.cB), true);
          assert.equal(
            table.attrs.columns.some((column) => column.key === afterColumnKey),
            false,
          );
        });

        await page.locator(`[data-node-id="${beforeColumnCells[1]}"]`).click();
        await openTableMenu(page, beforeColumnCells[1] as string);
        await chooseTableAction(page, "Delete column");
        const afterColDelete = await waitDraft(database, artifactId, (state) => {
          const table = tableOf(state);
          assert.equal(table.attrs.columns.length, 4);
          assert.deepEqual(
            table.attrs.columns.map((column) => column.key),
            ["a", "b", "c", "d"],
          );
          assert.equal(
            table.attrs.columns.some((column) => column.key === beforeColumnKey),
            false,
          );
          assert.equal(allCellIds(table).includes(ids.cA), true);
          assert.equal(allCellIds(table).includes(ids.cD), true);
        });
        assert.equal(tablesOf(afterColDelete).length, 1);

        await page.locator(`td[data-node-id="${ids.cB}"]`).click();
        await openTableMenu(page, ids.cB);
        await chooseTableAction(page, "Move column right");
        await waitDraft(database, artifactId, (state) => {
          const table = tableOf(state);
          assert.deepEqual(
            table.attrs.columns.map((column) => column.key),
            ["a", "c", "b", "d"],
          );
          assert.equal(cellByText(table, "B2").nodeId, ids.cB);
          assert.equal(cellByText(table, "B2").cellIndex, 2);
          assert.equal(cellByText(table, "C2").cellIndex, 1);
        });
        assert.equal(await activeCellId(page), ids.cB, "moved column keeps focus on its cell");
        await openTableMenu(page, ids.cB);
        await chooseTableAction(page, "Move column left");
        await waitDraft(database, artifactId, (state) => {
          assert.deepEqual(
            tableOf(state).attrs.columns.map((column) => column.key),
            ["a", "b", "c", "d"],
          );
        });

        await page.locator(`td[data-node-id="${ids.cA}"]`).click();
        await openTableMenu(page, ids.cA);
        await chooseTableAction(page, "Move row down");
        await waitDraft(database, artifactId, (state) => {
          const table = tableOf(state);
          assert.deepEqual(
            table.content.map((row) => row.attrs.nodeId),
            [ids.headerRow, ids.rowB, ids.rowA],
          );
          assert.equal(cellByText(table, "A3").rowIndex, 1);
          assert.equal(cellByText(table, "A2").rowIndex, 2);
          assert.equal(allCellIds(table).includes(ids.cA), true);
        });
        assert.equal(await activeCellId(page), ids.cA, "moved row keeps focus on its cell");
        await openTableMenu(page, ids.cA);
        await chooseTableAction(page, "Move row up");
        await waitDraft(database, artifactId, (state) => {
          assert.deepEqual(
            tableOf(state).content.map((row) => row.attrs.nodeId),
            [ids.headerRow, ids.rowA, ids.rowB],
          );
        });

        await page.locator(`td[data-node-id="${ids.cA}"]`).click();
        await page.keyboard.down("Shift");
        await page.locator(`td[data-node-id="${ids.cB}"]`).click();
        await page.keyboard.up("Shift");
        await page.locator(`td[data-node-id="${ids.cA}"]`).click({ button: "right" });
        await page.getByRole("menu", { name: "Table actions" }).waitFor({ state: "visible" });
        await chooseTableAction(page, "Merge cells");
        await waitDraft(database, artifactId, (state) => {
          const table = tableOf(state);
          const row = table.content[1] as TableNode["content"][number];
          assert.equal(row.content.length, 3);
          const merged = row.content[0] as TableCellNode;
          assert.equal(merged.attrs.nodeId, ids.cA);
          assert.equal(merged.attrs.colSpan, 2);
          assert.equal(cellTextOf(merged).includes("A2"), true);
          assert.equal(cellTextOf(merged).includes("B2"), true);
          assert.equal(allCellIds(table).includes(ids.cB), false);
          assert.equal(
            merged.content.map((block) => block.attrs.nodeId).includes(ids.pCB),
            true,
            "merged paragraph keeps its node identity",
          );
        });
        assert.equal(await activeCellId(page), ids.cA, "merge focuses the surviving cell");
        const mergedCell = page.locator(`td[data-node-id="${ids.cA}"]`);
        assert.equal(await mergedCell.getAttribute("colspan"), "2");
        assert.equal((await mergedCell.innerText()).includes("B2"), true);

        await page.getByRole("button", { name: "Undo" }).click();
        await waitDraft(database, artifactId, (state) => {
          const table = tableOf(state);
          const row = table.content[1] as TableNode["content"][number];
          assert.equal(row.content.length, 4);
          assert.equal(row.content[0]?.attrs.nodeId, ids.cA);
          assert.equal(row.content[1]?.attrs.nodeId, ids.cB);
          assert.equal(cellTextOf(row.content[0] as TableCellNode), "A2");
          assert.equal(cellTextOf(row.content[1] as TableCellNode), "B2");
          assert.equal(row.content[0]?.attrs.colSpan, undefined);
        });
        assert.equal(await activeCellId(page), ids.cA, "undo restores selection inside the table");

        await page.locator(`td[data-node-id="${ids.cA}"]`).click();
        await page.keyboard.down("Shift");
        await page.locator(`td[data-node-id="${ids.cB}"]`).click();
        await page.keyboard.up("Shift");
        await page.locator(`td[data-node-id="${ids.cA}"]`).click({ button: "right" });
        await page.getByRole("menu", { name: "Table actions" }).waitFor({ state: "visible" });
        await chooseTableAction(page, "Merge cells");
        await waitDraft(database, artifactId, (state) => {
          const row = tableOf(state).content[1] as TableNode["content"][number];
          assert.equal(row.content.length, 3);
        });
        await page.locator(`td[data-node-id="${ids.cA}"]`).click({ button: "right" });
        await page.getByRole("menu", { name: "Table actions" }).waitFor({ state: "visible" });
        await chooseTableAction(page, "Split cell");
        const afterSplit = await waitDraft(database, artifactId, (state) => {
          const table = tableOf(state);
          const row = table.content[1] as TableNode["content"][number];
          assert.equal(row.content.length, 4);
          assert.equal(row.content[0]?.attrs.nodeId, ids.cA);
          assert.equal(row.content[0]?.attrs.colSpan, undefined);
          const splitCell = row.content[1] as TableCellNode;
          assert.notEqual(splitCell.attrs.nodeId, ids.cB);
          assert.equal(splitCell.type, "tableCell");
          assert.equal(cellTextOf(splitCell), "");
          assert.equal(cellTextOf(row.content[0] as TableCellNode).includes("B2"), true);
        });
        const splitCellId = (tableOf(afterSplit).content[1] as TableNode["content"][number]).content[1]?.attrs
          .nodeId as string;
        assert.equal(await activeCellId(page), ids.cA, "split keeps focus on the origin cell");

        await page.locator(`td[data-node-id="${ids.cC}"]`).click();
        await openTableMenu(page, ids.cC);
        await chooseTableAction(page, "Increase column width");
        const widened = await waitDraft(database, artifactId, (state) => {
          const column = tableOf(state).attrs.columns[2] as { key: string; width?: number };
          assert.equal(column.key, "c");
          assert.equal(typeof column.width, "number");
          assert.ok((column.width as number) > 0);
        });
        const firstWidth = (tableOf(widened).attrs.columns[2] as { width?: number }).width as number;
        await openTableMenu(page, ids.cC);
        await chooseTableAction(page, "Increase column width");
        await waitDraft(database, artifactId, (state) => {
          const width = (tableOf(state).attrs.columns[2] as { width?: number }).width as number;
          assert.ok(width > firstWidth);
        });
        await openTableMenu(page, ids.cC);
        await chooseTableAction(page, "Decrease column width");
        await waitDraft(database, artifactId, (state) => {
          const width = (tableOf(state).attrs.columns[2] as { width?: number }).width as number;
          assert.equal(width, firstWidth);
        });
        assert.equal(await activeCellId(page), ids.cC, "resizing keeps focus on the cell");

        await openTableMenu(page, ids.cA);
        await chooseTableAction(page, "Copy as Markdown");
        const markdown = await page.evaluate(() => navigator.clipboard.readText());
        assert.match(markdown, /\| A1 \| B1 \| C1 \| D1 \|/);
        assert.match(markdown, /\| --- \| --- \| --- \| --- \|/);
        assert.match(markdown, /\| A2 B2 \| {2}\| C2 \| D2 \|/);
        assert.match(markdown, /\| A3 \| B3 \| C3 \| D3 \|/);
        await openTableMenu(page, ids.cA);
        await chooseTableAction(page, "Copy as TSV");
        const tsv = await page.evaluate(() => navigator.clipboard.readText());
        assert.equal(tsv.split("\n").length, 3);
        assert.equal(tsv.split("\n")[0], "A1\tB1\tC1\tD1");
        assert.equal(tsv.split("\n")[1], "A2 B2\t\tC2\tD2");
        assert.equal(tsv.split("\n")[2], "A3\tB3\tC3\tD3");

        await page.locator(`th[data-node-id="${ids.hA}"]`).click();
        await page.keyboard.press("Tab");
        await page.waitForFunction(
          (id) => {
            const selection = window.getSelection();
            const node = selection?.anchorNode ?? null;
            const element: BrowserElement | null = node?.nodeType === Node.TEXT_NODE ? node.parentElement : node;
            return element?.closest("td[data-node-id], th[data-node-id]")?.getAttribute("data-node-id") === id;
          },
          ids.hB,
          { timeout: 3_000 },
        );
        assert.equal(await activeCellId(page), ids.hB);
        await page.keyboard.press("Shift+Tab");
        await page.waitForFunction(
          (id) => {
            const selection = window.getSelection();
            const node = selection?.anchorNode ?? null;
            const element: BrowserElement | null = node?.nodeType === Node.TEXT_NODE ? node.parentElement : node;
            return element?.closest("td[data-node-id], th[data-node-id]")?.getAttribute("data-node-id") === id;
          },
          ids.hA,
          { timeout: 3_000 },
        );
        assert.equal(await activeCellId(page), ids.hA);
        await page.keyboard.press("ArrowDown");
        await page.waitForTimeout(150);
        assert.equal(await activeCellId(page), ids.cA);
        await page.keyboard.press("ArrowUp");
        await page.waitForTimeout(150);
        assert.equal(await activeCellId(page), ids.hA);
        await page.keyboard.press("Shift+F10");
        await page.getByRole("menu", { name: "Table actions" }).waitFor({ state: "visible", timeout: 3_000 });
        await page.keyboard.press("Escape");
        await page.getByRole("menu", { name: "Table actions" }).waitFor({ state: "hidden", timeout: 3_000 });

        await page.reload({ waitUntil: "domcontentloaded" });
        await page.waitForSelector(".docv2-editor-content", { timeout: 10_000 });
        await page.waitForFunction(
          () =>
            document.querySelector('[data-testid="docv2-connection"]')?.textContent === "Connected" &&
            document.querySelector('[data-testid="docv2-save"]')?.textContent === "Saved",
          null,
          { timeout: 20_000 },
        );
        await waitDraft(database, artifactId, (state) => {
          const table = tableOf(state);
          assert.equal(table.content.length, 3);
          assert.equal(table.attrs.columns.length, 4);
          assert.equal((table.attrs.columns[2] as { width?: number }).width, firstWidth);
          const row = table.content[1] as TableNode["content"][number];
          assert.equal(row.content.length, 4);
          assert.equal(row.content[0]?.attrs.nodeId, ids.cA);
          assert.equal(row.content[1]?.attrs.colSpan, undefined);
          assert.equal(row.content[1]?.attrs.nodeId, splitCellId, "split cell identity persists across reload");
        });
      } finally {
        await context.close();
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);
