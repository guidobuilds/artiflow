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
  dispatchEvent: (event: unknown) => boolean;
};
declare const document: {
  activeElement: BrowserElement | null;
  querySelector: (selector: string) => BrowserElement | null;
  querySelectorAll: (selector: string) => ArrayLike<BrowserElement>;
};
declare const DataTransfer: new () => { setData: (type: string, value: string) => void };
declare const ClipboardEvent: new (
  type: string,
  init?: { clipboardData?: unknown; bubbles?: boolean; cancelable?: boolean },
) => Event;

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
  databaseName = `artiflow_table_data_${randomUUID().replaceAll("-", "")}`;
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
  table: nodeIdOf(10),
  headerRow: nodeIdOf(11),
  hItem: nodeIdOf(12),
  pHItem: nodeIdOf(13),
  hPrice: nodeIdOf(14),
  pHPrice: nodeIdOf(15),
  hQty: nodeIdOf(16),
  pHQty: nodeIdOf(17),
  hTotal: nodeIdOf(18),
  pHTotal: nodeIdOf(19),
  rowA: nodeIdOf(20),
  cItemA: nodeIdOf(21),
  pItemA: nodeIdOf(22),
  cPriceA: nodeIdOf(23),
  pPriceA: nodeIdOf(24),
  cQtyA: nodeIdOf(25),
  pQtyA: nodeIdOf(26),
  cTotalA: nodeIdOf(27),
  pTotalA: nodeIdOf(28),
  rowB: nodeIdOf(29),
  cItemB: nodeIdOf(30),
  pItemB: nodeIdOf(31),
  cPriceB: nodeIdOf(32),
  pPriceB: nodeIdOf(33),
  cQtyB: nodeIdOf(34),
  pQtyB: nodeIdOf(35),
  cTotalB: nodeIdOf(36),
  pTotalB: nodeIdOf(37),
} as const;

const fixtureState = (): DocV2State =>
  okState(
    rawState([
      heading(nodeIdOf(1), "Datos de tabla C5"),
      {
        type: "table",
        attrs: {
          nodeId: ids.table,
          columns: [
            { key: "item", label: "Item", type: "text", formula: null },
            { key: "price", label: "Price", type: "number", formula: null },
            { key: "qty", label: "Qty", type: "number", formula: null },
            { key: "total", label: "Total", type: "formula", formula: "[price] * [qty]" },
          ],
        },
        content: [
          tableRow(ids.headerRow, [
            tableCell("tableHeader", ids.hItem, ids.pHItem, "Item"),
            tableCell("tableHeader", ids.hPrice, ids.pHPrice, "Price"),
            tableCell("tableHeader", ids.hQty, ids.pHQty, "Qty"),
            tableCell("tableHeader", ids.hTotal, ids.pHTotal, "Total"),
          ]),
          tableRow(ids.rowA, [
            tableCell("tableCell", ids.cItemA, ids.pItemA, "Café"),
            tableCell("tableCell", ids.cPriceA, ids.pPriceA, "10"),
            tableCell("tableCell", ids.cQtyA, ids.pQtyA, "2"),
            tableCell("tableCell", ids.cTotalA, ids.pTotalA, ""),
          ]),
          tableRow(ids.rowB, [
            tableCell("tableCell", ids.cItemB, ids.pItemB, "Té"),
            tableCell("tableCell", ids.cPriceB, ids.pPriceB, "5"),
            tableCell("tableCell", ids.cQtyB, ids.pQtyB, "3"),
            tableCell("tableCell", ids.cTotalB, ids.pTotalB, ""),
          ]),
        ],
      },
      paragraph(nodeIdOf(3), ""),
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
  let failure: unknown = null;
  while (Date.now() < deadline) {
    const draft = await draftState(database, artifactId);
    try {
      predicate(draft.state);
      return draft.state;
    } catch (error) {
      failure = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  throw new Error(`draft did not converge: ${failure instanceof Error ? failure.message : "timeout"}`);
};

const formulaValueInCell = (page: Page, cellId: string) =>
  page.locator(`td[data-node-id="${cellId}"] .docv2-formula-value`);

const dispatchPaste = async (page: Page, selector: string, text: string): Promise<void> => {
  await page.locator(selector).focus();
  await page.evaluate(
    (payload) => {
      const target = document.querySelector(payload.selector);
      if (target === null) throw new Error("paste target missing");
      const data = new DataTransfer();
      data.setData("text/plain", payload.text);
      target.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    },
    { selector, text },
  );
};

test(
  "table data panel computes formulas, typed values, filters, sort, errors and TSV paste in the real editor",
  { skip: SKIP_BROWSER, timeout: 240_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch({ args: ["--remote-debugging-port=0"] });
    try {
      const { apiUrl, uiUrl, database } = harness;
      const owner = await seedTrustedAccount(database, { name: "Table Data Owner" });
      const cookie = await signInTrustedAccount(apiUrl, uiUrl, owner);
      const artifactId = await seedArtifact(database.pool, {
        ownerId: owner.userId,
        title: "Datos de tabla C5",
        state: fixtureState(),
      });
      const { context, page } = await openEditor({ browser, origin: uiUrl, artifactId, cookie });
      try {
        await page.locator(`table[data-node-id="${ids.table}"]`).waitFor({ state: "visible", timeout: 10_000 });
        await page.waitForFunction(
          (cellId) => document.querySelector(`td[data-node-id="${cellId}"] .docv2-formula-value`)?.textContent === "20",
          ids.cTotalA,
          { timeout: 10_000 },
        );
        assert.equal(await formulaValueInCell(page, ids.cTotalA).textContent(), "20");
        assert.equal(await formulaValueInCell(page, ids.cTotalB).textContent(), "15");

        await page.locator(`td[data-node-id="${ids.cItemA}"]`).click();
        const dataButton = page.getByRole("button", { name: "Table data", exact: true });
        await dataButton.waitFor({ state: "visible", timeout: 5_000 });
        await dataButton.click();
        const panel = page.getByRole("region", { name: "Table data", exact: true });
        await panel.waitFor({ state: "visible", timeout: 5_000 });
        await panel.locator("table[aria-label='Table data grid']").waitFor({ state: "visible", timeout: 5_000 });
        assert.equal(await panel.locator("td[data-column-key='total'] output").nth(0).textContent(), "20");
        assert.equal(await panel.locator("td[data-column-key='total'] output").nth(1).textContent(), "15");

        await panel.getByLabel("Column 2 aggregation").selectOption("sum");
        await waitDraft(database, artifactId, (state) => {
          assert.equal(tableOf(state).attrs.columns[1]?.aggregate, "sum");
        });
        await panel.getByLabel("Column 4 aggregation").selectOption("sum");
        await waitDraft(database, artifactId, (state) => {
          assert.equal(tableOf(state).attrs.columns[3]?.aggregate, "sum");
        });
        const totalRow = panel.locator("tr[data-aggregate-row='total']");
        await totalRow.waitFor({ state: "visible", timeout: 5_000 });
        assert.equal(await totalRow.locator("[data-column-key='price'] [data-aggregate-value]").textContent(), "15");
        assert.equal(await totalRow.locator("[data-column-key='total'] [data-aggregate-value]").textContent(), "35");

        await panel.getByLabel("Qty row 1").fill("4");
        await panel.getByLabel("Qty row 1").press("Enter");
        await waitDraft(database, artifactId, (state) => {
          assert.equal(cellTextOf(tableOf(state).content[1]?.content[2] as TableCellNode), "4");
        });
        await page.waitForFunction(
          (cellId) => document.querySelector(`td[data-node-id="${cellId}"] .docv2-formula-value`)?.textContent === "40",
          ids.cTotalA,
          { timeout: 10_000 },
        );
        await panel.getByText("40", { exact: true }).first().waitFor({ state: "visible", timeout: 5_000 });
        assert.equal(await totalRow.locator("[data-column-key='total'] [data-aggregate-value]").textContent(), "55");

        await panel.getByRole("button", { name: "Add filter" }).click();
        await panel.getByLabel("Filter 1 column").selectOption("total");
        await panel.getByLabel("Filter 1 condition").selectOption("gt");
        await panel.getByLabel("Filter 1 value").fill("20");
        await panel.locator("tbody tr[data-row-node-id]").nth(1).waitFor({ state: "detached", timeout: 5_000 });
        assert.equal(await panel.locator("tbody tr[data-row-node-id]").count(), 1);
        assert.equal(
          await panel.locator("tbody tr[data-row-node-id]").first().getAttribute("data-row-node-id"),
          ids.rowA,
        );
        const subtotalRow = panel.locator("tr[data-aggregate-row='subtotal']");
        await subtotalRow.waitFor({ state: "visible", timeout: 5_000 });
        assert.equal(await subtotalRow.locator("[data-column-key='total'] [data-aggregate-value]").textContent(), "40");
        assert.equal(await totalRow.locator("[data-column-key='total'] [data-aggregate-value]").textContent(), "55");
        const filteredState = await draftState(database, artifactId);
        assert.equal(tableOf(filteredState.state).content.length, 3, "filtering never mutates the stored table");

        await panel.getByRole("button", { name: "Remove filter 1" }).click();
        await panel.locator("tbody tr[data-row-node-id]").nth(1).waitFor({ state: "visible", timeout: 5_000 });
        await subtotalRow.waitFor({ state: "detached", timeout: 5_000 });
        await panel.getByLabel("Sort column").selectOption("total");
        await panel.getByLabel("Sort direction").selectOption("desc");
        await page.waitForFunction(
          (rowA) =>
            document
              .querySelector("table[aria-label='Table data grid'] tbody tr[data-row-node-id]")
              ?.getAttribute("data-row-node-id") === rowA,
          ids.rowA,
          { timeout: 5_000 },
        );
        await panel.getByLabel("Sort direction").selectOption("asc");
        await page.waitForFunction(
          (rowB) =>
            document
              .querySelector("table[aria-label='Table data grid'] tbody tr[data-row-node-id]")
              ?.getAttribute("data-row-node-id") === rowB,
          ids.rowB,
          { timeout: 5_000 },
        );
        await panel.getByLabel("Sort column").selectOption("");

        const beforeInvalid = await draftState(database, artifactId);
        await panel.getByLabel("Column 4 formula").fill("[missing] + 1");
        await panel.getByLabel("Column 4 formula").press("Enter");
        const formulaAlert = panel.locator("[role='alert']").first();
        await formulaAlert.waitFor({ state: "visible", timeout: 5_000 });
        assert.ok((await formulaAlert.textContent())?.includes("unknown column"));
        const afterInvalid = await draftState(database, artifactId);
        assert.equal(afterInvalid.seq, beforeInvalid.seq);
        assert.equal(tableOf(afterInvalid.state).attrs.columns[3]?.formula, "[price] * [qty]");
        assert.equal(await panel.getByLabel("Column 4 formula").inputValue(), "[price] * [qty]");

        await panel.getByLabel("Price row 2").fill("oops");
        await panel.getByLabel("Price row 2").press("Enter");
        await waitDraft(database, artifactId, (state) => {
          const table = tableOf(state);
          assert.equal(cellTextOf(table.content[2]?.content[1] as TableCellNode), "oops");
        });
        await page.waitForFunction(
          (cellId) =>
            document
              .querySelector(`td[data-node-id="${cellId}"] .docv2-formula-value`)
              ?.getAttribute("data-formula-error") === "invalid_number",
          ids.cTotalB,
          { timeout: 10_000 },
        );
        assert.equal(await formulaValueInCell(page, ids.cTotalB).textContent(), "#ERROR");
        const errorSummary = panel.locator("[data-table-errors]");
        await errorSummary.waitFor({ state: "visible", timeout: 5_000 });
        assert.ok((await errorSummary.textContent())?.includes("calculation error"));
        assert.ok(
          (await totalRow
            .locator("[data-column-key='total'] [data-aggregate-error]")
            .getAttribute("data-aggregate-error")) === "invalid_number",
        );

        await panel.getByLabel("Price row 2").fill("5");
        await panel.getByLabel("Price row 2").press("Enter");
        await waitDraft(database, artifactId, (state) => {
          const table = tableOf(state);
          assert.equal(cellTextOf(table.content[2]?.content[1] as TableCellNode), "5");
        });
        await errorSummary.waitFor({ state: "detached", timeout: 5_000 });
        await page.waitForFunction(
          (cellId) => document.querySelector(`td[data-node-id="${cellId}"] .docv2-formula-value`)?.textContent === "15",
          ids.cTotalB,
          { timeout: 10_000 },
        );
        assert.equal(await totalRow.locator("[data-column-key='total'] [data-aggregate-value]").textContent(), "55");

        await dispatchPaste(
          page,
          "aside[aria-label='Table data'] input[aria-label='Item row 2']",
          "Té nuevo\t4\t2\tignored\nNuevo\t6\t1\tignored\n",
        );
        await waitDraft(database, artifactId, (state) => {
          const table = tableOf(state);
          assert.equal(table.content.length, 4);
          assert.equal(table.content[2]?.attrs.nodeId, ids.rowB);
          assert.equal(table.content[2]?.content[0]?.attrs.nodeId, ids.cItemB);
          assert.equal(cellTextOf(table.content[2]?.content[0] as TableCellNode), "Té nuevo");
          assert.equal(table.content[3]?.content[0]?.type, "tableCell");
          assert.equal(cellTextOf(table.content[3]?.content[0] as TableCellNode), "Nuevo");
          assert.equal(table.content[3]?.content[2]?.attrs.colSpan, undefined);
          assert.equal(new Set(table.content.flatMap((row) => row.content.map((cell) => cell.attrs.nodeId))).size, 16);
        });
        const notice = page.locator(".docv2-notice");
        await notice.waitFor({ state: "visible", timeout: 5_000 });
        assert.ok((await notice.textContent())?.includes("Pasted 6 cells"));
        await page.waitForFunction(
          (cellId) => document.querySelector(`td[data-node-id="${cellId}"] .docv2-formula-value`)?.textContent === "8",
          ids.cTotalB,
          { timeout: 10_000 },
        );
        await page.waitForFunction(
          () =>
            document.querySelectorAll("table[data-node-id] tbody tr").length === 4 &&
            document.querySelectorAll("td[data-node-id] .docv2-formula-value").length === 3,
          null,
          { timeout: 10_000 },
        );
        assert.equal(await totalRow.locator("[data-column-key='total'] [data-aggregate-value]").textContent(), "54");

        await waitSaved(page);
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.waitForSelector(".docv2-editor-content", { timeout: 10_000 });
        await page.waitForFunction(
          () =>
            document.querySelector('[data-testid="docv2-connection"]')?.textContent === "Connected" &&
            document.querySelector('[data-testid="docv2-save"]')?.textContent === "Saved",
          null,
          { timeout: 20_000 },
        );
        await page.waitForFunction(
          (cellId) => document.querySelector(`td[data-node-id="${cellId}"] .docv2-formula-value`)?.textContent === "40",
          ids.cTotalA,
          { timeout: 10_000 },
        );
        await page.locator(`td[data-node-id="${ids.cItemA}"]`).click();
        await page.getByRole("button", { name: "Table data", exact: true }).click();
        const reopened = page.getByRole("region", { name: "Table data", exact: true });
        await reopened.waitFor({ state: "visible", timeout: 5_000 });
        assert.equal(await reopened.getByLabel("Column 2 aggregation").inputValue(), "sum");
        assert.equal(await reopened.getByLabel("Column 4 aggregation").inputValue(), "sum");
        const reopenedTotal = reopened.locator("tr[data-aggregate-row='total']");
        await reopenedTotal.waitFor({ state: "visible", timeout: 5_000 });
        assert.equal(
          await reopenedTotal.locator("[data-column-key='total'] [data-aggregate-value]").textContent(),
          "54",
        );
        await reopened
          .locator(`tr[data-row-node-id="${ids.rowB}"] input[aria-label='Item row 2']`)
          .waitFor({ state: "visible" });
        const persisted = await draftState(database, artifactId);
        assert.equal(tableOf(persisted.state).attrs.columns[1]?.aggregate, "sum");
        assert.equal(tableOf(persisted.state).attrs.columns[3]?.formula, "[price] * [qty]");
        assert.equal(cellTextOf(tableOf(persisted.state).content[3]?.content[0] as TableCellNode), "Nuevo");
        assert.equal(await formulaValueInCell(page, ids.cTotalB).textContent(), "8");

        await reopened.getByRole("button", { name: "Close table data" }).click();
        await reopened.waitFor({ state: "detached", timeout: 5_000 });
        await page.locator(`td[data-node-id="${ids.cQtyA}"]`).click();
        await page.evaluate((text) => {
          const target = document.activeElement;
          if (target === null) throw new Error("no active editor target");
          const data = new DataTransfer();
          data.setData("text/plain", text);
          target.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
        }, "9\tignored");
        await waitDraft(database, artifactId, (state) => {
          const table = tableOf(state);
          assert.equal(cellTextOf(table.content[1]?.content[2] as TableCellNode), "9");
          assert.equal(cellTextOf(table.content[1]?.content[3] as TableCellNode), "");
        });
        await page.waitForFunction(
          (cellId) => document.querySelector(`td[data-node-id="${cellId}"] .docv2-formula-value`)?.textContent === "90",
          ids.cTotalA,
          { timeout: 10_000 },
        );
        assert.equal(
          await page
            .locator(".docv2-notice")
            .textContent()
            .then((value) => value?.includes("skipped 1 formula cell")),
          true,
        );
        await waitSaved(page);
      } finally {
        await context.close();
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);
