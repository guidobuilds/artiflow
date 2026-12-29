import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { serve } from "@hono/node-server";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { escapeIdentifier, Pool } from "pg";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";

import { validateDocState, type DocImageNode, type DocState } from "@artiflow/domain/doc";
import { buildAnchorMap } from "@artiflow/domain/doc-operations";

import { createApiApp } from "../apps/api/src/app.ts";
import { createAuthHolder } from "../apps/api/src/auth-holder.ts";
import { loadConfig, type AppConfig } from "../apps/api/src/config.ts";
import { createDatabase, type Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import { drizzleDocumentStore } from "../apps/api/src/adapters/postgres/documents-store.ts";
import { postgresDocStore } from "../apps/api/src/adapters/postgres/doc-store.ts";
import { createRooms, type Rooms } from "../apps/api/src/collab/rooms.ts";
import { attachCollabServer, createSessionAuthorizer } from "../apps/api/src/collab/socket.ts";
import { wrapDocPersistenceMetadata } from "../apps/api/src/application/doc/transport.ts";
import { DOC_IMAGE_DETAILS_MIN_HEIGHT } from "../apps/dashboard/src/doc/doc-image-bar-layout.ts";
import { memoryStore, type MemoryDriver } from "./helpers/storage-fakes.ts";
import { seedTrustedAccount, signInTrustedAccount } from "./helpers/trusted-accounts.ts";

const MIGRATIONS = fileURLToPath(new URL("../drizzle", import.meta.url));
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DATABASE_URL = process.env.DATABASE_URL ?? "";
const READY = Boolean(DATABASE_URL && process.env.ARTIFLOW_AUTH_SECRET);
const SKIP = READY ? false : "DATABASE_URL or ARTIFLOW_AUTH_SECRET missing; run with --env-file=.env.local";
const SKIP_BROWSER = SKIP || !existsSync(chromium.executablePath()) ? "Playwright Chromium missing" : false;

type TestRect = {
  x: number;
  y: number;
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
};
type TestElement = {
  textContent: string | null;
  getAttribute(name: string): string | null;
  focus(): void;
  blur(): void;
  dispatchEvent(event: Event): boolean;
  getBoundingClientRect(): TestRect;
  dataset: Record<string, string | undefined>;
  classList: { contains(token: string): boolean };
  style: { width: string };
  contains(node: unknown): boolean;
  closest(selector: string): TestElement | null;
  scrollTop: number;
  value?: string;
};
type TestGradient = { addColorStop(stop: number, color: string): void };
type TestPainter = {
  createLinearGradient(x0: number, y0: number, x1: number, y1: number): TestGradient;
  fillStyle: string | TestGradient;
  fillRect(x: number, y: number, width: number, height: number): void;
};
type TestCanvas = {
  width: number;
  height: number;
  getContext(context: "2d"): TestPainter | null;
  toDataURL(type: string): string;
};
declare const document: {
  querySelector(selector: string): TestElement | null;
  querySelectorAll(selector: string): ArrayLike<TestElement>;
  activeElement: TestElement | null;
  createElement(tag: string): TestCanvas;
};
declare const window: {
  innerWidth: number;
  innerHeight: number;
  visualViewport?: {
    offsetLeft: number;
    offsetTop: number;
    width: number;
    height: number;
    addEventListener(type: string, listener: () => void): void;
    removeEventListener(type: string, listener: () => void): void;
  } | null;
  dispatchEvent(event: Event): boolean;
};
declare function requestAnimationFrame(callback: () => void): number;
declare function getComputedStyle(element: unknown): { fontSize: string; visibility: string };
declare class DataTransfer {
  readonly items: { add(file: File): void };
  setData(type: string, data: string): void;
  getData(type: string): string;
}
declare class File {
  constructor(parts: unknown[], name: string, options?: { type?: string });
}
declare class ClipboardEvent extends Event {
  constructor(type: string, init: { clipboardData?: DataTransfer; bubbles?: boolean; cancelable?: boolean });
}
declare class DragEvent extends Event {
  constructor(
    type: string,
    init: {
      dataTransfer?: DataTransfer;
      bubbles?: boolean;
      cancelable?: boolean;
      clientX?: number;
      clientY?: number;
    },
  );
}

const nodeIdOf = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;

const okState = (input: unknown): DocState => {
  const validated = validateDocState(input);
  assert.equal(validated.ok, true, validated.ok ? "" : `${validated.error.reason} at ${validated.error.pointer}`);
  if (!validated.ok) throw new Error("invalid fixture");
  return validated.value;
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
  input: { ownerId: string; state: DocState; title: string },
): Promise<string> => {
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
     values ($1, 'main', 0, 2, $2::jsonb, '[]'::jsonb, $3::jsonb, '[]'::jsonb)`,
    [artifactId, JSON.stringify(input.state), JSON.stringify(buildAnchorMap([]))],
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
  let admin: Pool | null = null;
  let databaseName = "";
  const rawUrl = new URL(DATABASE_URL);
  admin = new Pool({ connectionString: DATABASE_URL, max: 1, connectionTimeoutMillis: 5000 });
  databaseName = `artiflow_c2_browser_${randomUUID().replaceAll("-", "")}`;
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
    collab = attachCollabServer({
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

const openPage = async (input: {
  browser: Browser;
  uiUrl: string;
  cookie: string;
  path: string;
  installClipboardPermission?: boolean;
  viewport?: { width: number; height: number };
  hasTouch?: boolean;
}): Promise<{ context: BrowserContext; page: Page }> => {
  const context = await input.browser.newContext({
    viewport: input.viewport ?? { width: 1440, height: 900 },
    hasTouch: input.hasTouch ?? false,
  });
  if (input.installClipboardPermission === true) {
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(input.uiUrl).origin });
  }
  await context.route("https://example.com/**", (route) =>
    route.fulfill({ status: 200, contentType: "text/html", body: "<h1>Example external</h1>" }),
  );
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
  await page.goto(`${input.uiUrl}${input.path}`, { waitUntil: "domcontentloaded" });
  return { context, page };
};

const PNG_A = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z4AAAAABJRU5ErkJggg==",
  "base64",
);
const PNG_B = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
const digestOf = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

const ids = {
  heading: nodeIdOf(1),
  paragraph: nodeIdOf(2),
  empty: nodeIdOf(3),
  final: nodeIdOf(4),
} as const;

const fixtureState = (): DocState =>
  okState({
    formatVersion: 2,
    kind: "doc",
    doc: {
      type: "doc",
      attrs: { schemaVersion: 1 },
      content: [
        {
          type: "heading",
          attrs: { nodeId: ids.heading, level: 1 },
          content: [{ type: "text", text: "Imágenes y alineación" }],
        },
        {
          type: "paragraph",
          attrs: { nodeId: ids.paragraph },
          content: [{ type: "text", text: "Párrafo base para alinear." }],
        },
        { type: "paragraph", attrs: { nodeId: ids.empty }, content: [] },
        {
          type: "paragraph",
          attrs: { nodeId: ids.final },
          content: [{ type: "text", text: "Párrafo final." }],
        },
      ],
    },
  });

type ImageNode = DocImageNode;

const imagesOf = (state: DocState): ImageNode[] =>
  state.doc.content.filter((node): node is ImageNode => node.type === "image");

const paragraphOf = (state: DocState, nodeId: string) => {
  const node = state.doc.content.find((entry) => entry.attrs.nodeId === nodeId);
  assert.ok(node !== undefined);
  return node;
};

const waitConnectedSaved = async (page: Page, readOnly = false): Promise<void> => {
  await page.waitForFunction(
    (readOnlyView) =>
      document.querySelector('[data-testid="doc-connection"]')?.textContent ===
        (readOnlyView ? "Read-only" : "Connected") &&
      document.querySelector('[data-testid="doc-save"]')?.textContent === "Saved",
    readOnly,
    { timeout: 20_000 },
  );
};

const openEditor = async (input: {
  browser: Browser;
  origin: string;
  artifactId: string;
  cookie: string;
}): Promise<{ context: BrowserContext; page: Page }> => {
  const opened = await openPage({
    browser: input.browser,
    uiUrl: input.origin,
    cookie: input.cookie,
    path: `/edit/${input.artifactId}`,
  });
  await opened.page.waitForSelector(".doc-editor-content", { timeout: 10_000 });
  await waitConnectedSaved(opened.page);
  return opened;
};

const waitSaved = async (page: Page, timeout = 15_000): Promise<void> => {
  await page.waitForFunction(() => document.querySelector('[data-testid="doc-save"]')?.textContent === "Saved", null, {
    timeout,
  });
};

const waitDraft = async (
  database: Database,
  artifactId: string,
  predicate: (state: DocState) => void,
  timeout = 15_000,
): Promise<DocState> => {
  const deadline = Date.now() + timeout;
  let failure: unknown = null;
  while (Date.now() < deadline) {
    const rows = await database.pool.query<{ state: unknown }>(
      `select state from "documentDrafts" where "artifactId" = $1 and "tabId" = 'main'`,
      [artifactId],
    );
    const row = rows.rows[0];
    if (row !== undefined) {
      const validated = validateDocState(row.state);
      if (validated.ok) {
        try {
          predicate(validated.value);
          return validated.value;
        } catch (error) {
          failure = error;
        }
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  throw new Error(`draft did not converge: ${failure instanceof Error ? failure.message : "timeout"}`);
};

const dispatchImagePaste = async (page: Page, bytes: Buffer): Promise<void> => {
  await page.evaluate((base64) => {
    const binary = atob(base64);
    const array = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) array[index] = binary.charCodeAt(index);
    const file = new File([array], "pasted.png", { type: "image/png" });
    const transfer = new DataTransfer();
    transfer.items.add(file);
    const target = document.querySelector(".doc-editor-content");
    if (target === null) throw new Error("missing editor");
    target.focus();
    const event = new ClipboardEvent("paste", {
      clipboardData: transfer,
      bubbles: true,
      cancelable: true,
    });
    target.dispatchEvent(event);
  }, bytes.toString("base64"));
};

const dispatchImageDrop = async (page: Page, selector: string, bytes: Buffer): Promise<void> => {
  const box = await page.locator(selector).first().boundingBox();
  assert.ok(box !== null, "drop target has a box");
  await page.evaluate(
    ({ base64, x, y }) => {
      const binary = atob(base64);
      const array = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index += 1) array[index] = binary.charCodeAt(index);
      const file = new File([array], "dropped.png", { type: "image/png" });
      const transfer = new DataTransfer();
      transfer.items.add(file);
      const target = document.querySelector(".doc-editor-content");
      if (target === null) throw new Error("missing editor");
      const event = new DragEvent("drop", {
        dataTransfer: transfer,
        bubbles: true,
        cancelable: true,
        clientX: x,
        clientY: y,
      });
      target.dispatchEvent(event);
    },
    { base64: bytes.toString("base64"), x: box.x + 10, y: box.y + box.height / 2 },
  );
};

const dispatchUrlDrop = async (page: Page, selector: string, url: string): Promise<void> => {
  const box = await page.locator(selector).first().boundingBox();
  assert.ok(box !== null, "drop target has a box");
  await page.evaluate(
    ({ droppedUrl, x, y }) => {
      const transfer = new DataTransfer();
      transfer.setData("text/uri-list", droppedUrl);
      const target = document.querySelector(".doc-editor-content");
      if (target === null) throw new Error("missing editor");
      const event = new DragEvent("drop", {
        dataTransfer: transfer,
        bubbles: true,
        cancelable: true,
        clientX: x,
        clientY: y,
      });
      target.dispatchEvent(event);
    },
    { droppedUrl: url, x: box.x + 10, y: box.y + box.height / 2 },
  );
};

const fetchExportHtml = async (uiUrl: string, cookie: string, artifactId: string): Promise<string> => {
  const response = await fetch(`${uiUrl}/api/artifacts/${artifactId}/export?format=html`, {
    headers: { cookie },
    signal: AbortSignal.timeout(15_000),
  });
  const text = await response.text();
  assert.equal(response.ok, true, `export html answered ${response.status}: ${text.slice(0, 200)}`);
  return text;
};

const alignTo = async (page: Page, alignment: "left" | "center" | "right"): Promise<void> => {
  const label = alignment === "left" ? "left" : alignment === "center" ? "center" : "right";
  const direct = page.getByRole("button", { name: `Align ${label}`, exact: true });
  if ((await direct.count()) > 0) {
    await direct.first().click();
    return;
  }
  await page.getByRole("button", { name: "Alignment", exact: true }).click();
  await page.getByRole("menuitem", { name: `Align ${label}`, exact: true }).click();
};

type Box = { left: number; top: number; right: number; bottom: number; width: number; height: number };

const boxOf = async (page: Page, selector: string): Promise<Box> => {
  const box = await page.evaluate((target) => {
    const element = document.querySelector(target);
    if (element === null) return null;
    const measured = element.getBoundingClientRect();
    return {
      left: measured.left,
      top: measured.top,
      right: measured.right,
      bottom: measured.bottom,
      width: measured.width,
      height: measured.height,
    };
  }, selector);
  assert.ok(box !== null, `missing box for ${selector}`);
  return box;
};

const blockTopsOf = (page: Page): Promise<Record<string, number>> =>
  page.evaluate(() => {
    const entries: Array<[string, number]> = [];
    const elements = document.querySelectorAll("[data-node-id]");
    for (let index = 0; index < elements.length; index += 1) {
      const element = elements[index];
      if (element !== undefined) entries.push([element.dataset.nodeId ?? "", element.getBoundingClientRect().top]);
    }
    return Object.fromEntries(entries);
  });

const settleFrames = (page: Page): Promise<void> =>
  page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );

const canvasPng = async (page: Page, width: number, height: number): Promise<Buffer> => {
  const dataUrl = await page.evaluate(
    ({ targetWidth, targetHeight }) => {
      const canvas = document.createElement("canvas");
      canvas.width = targetWidth;
      canvas.height = targetHeight;
      const painter = canvas.getContext("2d");
      if (painter === null) throw new Error("missing 2d context");
      const sky = painter.createLinearGradient(0, 0, 0, targetHeight);
      sky.addColorStop(0, "#cfe3d6");
      sky.addColorStop(0.55, "#8fb39d");
      sky.addColorStop(1, "#5d8a9a");
      painter.fillStyle = sky;
      painter.fillRect(0, 0, targetWidth, targetHeight);
      painter.fillStyle = "#13241b";
      painter.fillRect(0, targetHeight - 8, targetWidth, 8);
      return canvas.toDataURL("image/png");
    },
    { targetWidth: width, targetHeight: height },
  );
  const encoded = dataUrl.split(",")[1];
  assert.ok(encoded !== undefined);
  return Buffer.from(encoded, "base64");
};

const detailsDialog = (page: Page) => page.getByRole("dialog", { name: "Image details", exact: true });

const waitActiveLabel = async (page: Page, label: string): Promise<void> => {
  await page.waitForFunction((expected) => document.activeElement?.getAttribute("aria-label") === expected, label, {
    timeout: 2_000,
  });
};

const clickImageFrame = async (page: Page, imageId: string): Promise<void> => {
  const selector = `figure[data-node-id="${imageId}"] .doc-image-frame`;
  const frame = await boxOf(page, selector);
  const scroller = await boxOf(page, ".doc-editor-scroller");
  const x = frame.left + frame.width / 2;
  const y = Math.min(Math.max(frame.top + 30, scroller.top + 60), Math.min(frame.bottom - 10, scroller.bottom - 60));
  await page.mouse.click(x, y);
};

const optionsFixture = (): DocState =>
  okState({
    formatVersion: 2,
    kind: "doc",
    doc: {
      type: "doc",
      attrs: { schemaVersion: 1 },
      content: [
        {
          type: "heading",
          attrs: { nodeId: nodeIdOf(101), level: 1 },
          content: [{ type: "text", text: "Image options proof" }],
        },
        {
          type: "paragraph",
          attrs: { nodeId: nodeIdOf(102) },
          content: [{ type: "text", text: "The paragraph above the image stays in place." }],
        },
        { type: "paragraph", attrs: { nodeId: nodeIdOf(103) }, content: [] },
        ...Array.from({ length: 24 }, (_, index) => ({
          type: "paragraph",
          attrs: { nodeId: nodeIdOf(200 + index) },
          content: [
            {
              type: "text",
              text: `Paragraph ${index + 1} after the image fills a line so the document stays tall while it scrolls.`,
            },
          ],
        })),
      ],
    },
  });

test(
  "Doc image options float beside the image with shared controls, keyboard, permissions and persistence",
  { skip: SKIP_BROWSER, timeout: 300_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch({ args: ["--remote-debugging-port=0"] });
    try {
      const { uiUrl, database } = harness;
      const owner = await seedTrustedAccount(database, { name: "Options Owner" });
      const commenter = await seedTrustedAccount(database, { name: "Options Commenter" });
      const reader = await seedTrustedAccount(database, { name: "Options Reader" });
      const ownerCookie = await signInTrustedAccount(harness.apiUrl, uiUrl, owner);
      const commenterCookie = await signInTrustedAccount(harness.apiUrl, uiUrl, commenter);
      const readerCookie = await signInTrustedAccount(harness.apiUrl, uiUrl, reader);
      const artifactId = await seedDocArtifact(database.pool, {
        ownerId: owner.userId,
        title: "Image options proof",
        state: optionsFixture(),
      });
      await database.pool.query(
        `insert into "artifactShares" ("artifactId", "sharedWithUserId", "grantedByUserId", "role") values ($1, $2, $3, 'commenter')`,
        [artifactId, commenter.userId, owner.userId],
      );
      await database.pool.query(
        `insert into "artifactShares" ("artifactId", "sharedWithUserId", "grantedByUserId", "role") values ($1, $2, $3, 'reader')`,
        [artifactId, reader.userId, owner.userId],
      );
      const desktop = await openPage({
        browser,
        uiUrl,
        cookie: ownerCookie,
        path: `/edit/${artifactId}`,
        installClipboardPermission: true,
      });
      try {
        const page = desktop.page;
        await page.waitForSelector(".doc-editor-content", { timeout: 10_000 });
        await waitConnectedSaved(page);
        const png = await canvasPng(page, 640, 1000);
        await page.locator(`[data-node-id="${nodeIdOf(103)}"]`).click();
        await page.getByRole("button", { name: "Image", exact: true }).click();
        const insertDialog = page.getByRole("dialog", { name: "Insert image" });
        await insertDialog
          .getByLabel("Image file")
          .setInputFiles({ name: "tall.png", mimeType: "image/png", buffer: png });
        await insertDialog.getByLabel("Alt text").fill("Footbridge over the river");
        await insertDialog.getByLabel("Caption").fill("The footbridge, looking north");
        await insertDialog.getByRole("button", { name: "Insert image", exact: true }).click();
        await insertDialog.waitFor({ state: "hidden", timeout: 8_000 });
        const withImage = await waitDraft(database, artifactId, (state) => {
          assert.equal(imagesOf(state).length, 1);
        });
        const imageNode = imagesOf(withImage)[0] as ImageNode;
        const imageId = imageNode.attrs.nodeId;
        await page.waitForFunction(
          (id) =>
            document.querySelector(`figure[data-node-id="${id}"]`)?.getAttribute("data-image-state") === "authorized",
          imageId,
          { timeout: 8_000 },
        );
        await page.locator(`[data-node-id="${nodeIdOf(102)}"]`).click();
        let topsBefore = await blockTopsOf(page);
        await clickImageFrame(page, imageId);
        const bar = page.getByRole("toolbar", { name: "Image settings", exact: true });
        await bar.waitFor({ state: "visible", timeout: 5_000 });
        await settleFrames(page);
        const activeAfterSelect = await page.evaluate(() => {
          const active = document.activeElement;
          return active !== null && active.closest(".doc-editor-content") !== null;
        });
        assert.equal(activeAfterSelect, true, "selecting an image keeps focus in the editor");
        assert.equal(await detailsDialog(page).count(), 0, "details starts closed");
        assert.equal(await page.getByRole("button", { name: "Comment on image" }).count(), 1);
        assert.equal(await page.getByRole("button", { name: "More image actions" }).count(), 1);
        assert.deepEqual(await blockTopsOf(page), topsBefore, "selecting the image moves no text");
        const frameAbove = await boxOf(page, `figure[data-node-id="${imageId}"] .doc-image-frame`);
        const scrollerDesktop = await boxOf(page, ".doc-editor-scroller");
        const barAbove = await boxOf(page, '[role="toolbar"][aria-label="Image settings"]');
        assert.ok(
          Math.abs(barAbove.top - (frameAbove.top - 12 - barAbove.height)) <= 1.5,
          "bar sits 12px above the frame",
        );
        assert.ok(Math.abs(barAbove.left - frameAbove.left) <= 1.5, "bar aligns with the frame left edge");
        assert.ok(barAbove.top >= scrollerDesktop.top + 7.5 && barAbove.bottom <= scrollerDesktop.bottom - 7.5);
        assert.equal(Math.round(barAbove.height), 40);

        const alignRight = page.getByRole("button", { name: "Align image right" });
        await alignRight.click();
        await waitDraft(database, artifactId, (state) => {
          const node = imagesOf(state).find((entry) => entry.attrs.nodeId === imageId);
          assert.equal(node?.attrs.alignment, "right");
        });
        assert.equal(
          await alignRight.evaluate((element) => document.activeElement === element),
          true,
          "align keeps focus on its button",
        );
        assert.deepEqual(await blockTopsOf(page), topsBefore, "aligning moves no text");

        const detailsButton = page.getByRole("button", { name: "Image details", exact: true });
        await detailsButton.click();
        const details = detailsDialog(page);
        await details.waitFor({ state: "visible", timeout: 5_000 });
        await waitActiveLabel(page, "Image alt text");
        const altFocused = await page.evaluate(() => document.activeElement?.getAttribute("aria-label"));
        assert.equal(altFocused, "Image alt text");
        assert.equal(await details.getByLabel("Image alt text").inputValue(), "Footbridge over the river");
        assert.equal(await details.getByLabel("Image caption").inputValue(), "The footbridge, looking north");
        assert.equal(await details.getByLabel("Image link", { exact: true }).inputValue(), "");
        assert.equal(await details.getByLabel("Image width").getAttribute("placeholder"), "Auto");
        assert.deepEqual(await blockTopsOf(page), topsBefore, "opening details moves no text");
        const detailsBox = await boxOf(page, '[role="dialog"][aria-label="Image details"]');
        const frameAligned = await boxOf(page, `figure[data-node-id="${imageId}"] .doc-image-frame`);
        const figureAligned = await boxOf(page, `figure[data-node-id="${imageId}"]`);
        const detailsBar = await boxOf(page, '[role="toolbar"][aria-label="Image settings"]');
        assert.ok(detailsBox.width <= 320.5 && detailsBox.width >= 280, "details is at most 320px wide");
        assert.ok(detailsBox.left >= scrollerDesktop.left + 7.5 && detailsBox.right <= scrollerDesktop.right - 7.5);
        assert.ok(detailsBox.top >= scrollerDesktop.top + 7.5 && detailsBox.bottom <= scrollerDesktop.bottom - 7.5);
        assert.ok(
          detailsBox.height >= DOC_IMAGE_DETAILS_MIN_HEIGHT - 0.5,
          `details is at least ${DOC_IMAGE_DETAILS_MIN_HEIGHT}px high so a complete field is usable`,
        );
        assert.ok(
          Math.abs(detailsBox.left - (frameAligned.right + 12)) <= 1.5 ||
            detailsBox.top >= figureAligned.bottom + 11.5 ||
            detailsBox.bottom <= frameAligned.top - 11.5 ||
            detailsBox.top >= detailsBar.bottom + 5.5,
          "details sits beside, below or above the image, or below the bar over the image with usable height",
        );
        const applyDetailsBox = await details
          .getByRole("button", { name: "Apply image details", exact: true })
          .boundingBox();
        assert.ok(applyDetailsBox !== null && applyDetailsBox.height >= 31.5, "Apply image details is 32px high");

        await details.getByLabel("Image alt text").fill("Draft alt text");
        await page.keyboard.press("Escape");
        await details.waitFor({ state: "hidden", timeout: 3_000 });
        await waitActiveLabel(page, "Image details");

        const resizeHandle = page.locator(`figure[data-node-id="${imageId}"] .doc-image-resize-handle`);
        await resizeHandle.focus();
        await page.keyboard.press("ArrowRight");
        const resizedState = await waitDraft(database, artifactId, (state) => {
          const node = imagesOf(state).find((entry) => entry.attrs.nodeId === imageId);
          assert.ok(node !== undefined);
          assert.ok((node.attrs.width ?? 0) > 640);
        });
        const resizedWidth = imagesOf(resizedState).find((entry) => entry.attrs.nodeId === imageId)?.attrs.width ?? 0;
        assert.ok(resizedWidth > 640, "resize changes the stored width");
        await page.waitForFunction(
          ({ id, expected }) =>
            document.querySelector(`figure[data-node-id="${id}"] .doc-image-frame`)?.style.width === expected,
          { id: imageId, expected: `${resizedWidth}px` },
          { timeout: 2_000 },
        );
        await settleFrames(page);
        topsBefore = await blockTopsOf(page);

        await detailsButton.click();
        await details.waitFor({ state: "visible", timeout: 5_000 });
        await page.waitForFunction(
          (expected) => document.querySelector('input[aria-label="Image width"]')?.value === expected,
          String(resizedWidth),
          { timeout: 2_000 },
        );
        assert.equal(await details.getByLabel("Image alt text").inputValue(), "Draft alt text");
        assert.equal(await details.getByLabel("Image width").inputValue(), String(resizedWidth));

        const remote = await openPage({
          browser,
          uiUrl,
          cookie: ownerCookie,
          path: `/edit/${artifactId}`,
        });
        try {
          const remotePage = remote.page;
          await remotePage.waitForSelector(".doc-editor-content", { timeout: 10_000 });
          await waitConnectedSaved(remotePage);
          await clickImageFrame(remotePage, imageId);
          await remotePage.getByRole("button", { name: "Image details", exact: true }).click();
          const remoteDetails = detailsDialog(remotePage);
          await remoteDetails.waitFor({ state: "visible", timeout: 3_000 });
          await remoteDetails.getByLabel("Image caption").fill("Remote caption edit");
          await remoteDetails.getByRole("button", { name: "Apply image details", exact: true }).click();
          await waitDraft(database, artifactId, (state) => {
            const node = imagesOf(state).find((entry) => entry.attrs.nodeId === imageId);
            assert.equal(node?.attrs.caption, "Remote caption edit");
          });
          await page.waitForFunction(
            () => document.querySelector('input[aria-label="Image caption"]')?.value === "Remote caption edit",
            null,
            { timeout: 5_000 },
          );
          assert.equal(await details.getByLabel("Image alt text").inputValue(), "Draft alt text");
          assert.equal(await details.getByLabel("Image caption").inputValue(), "Remote caption edit");
          await details.getByRole("button", { name: "Apply image details", exact: true }).click();
          await waitDraft(database, artifactId, (state) => {
            const node = imagesOf(state).find((entry) => entry.attrs.nodeId === imageId);
            assert.equal(node?.attrs.alt, "Draft alt text");
            assert.equal(node?.attrs.caption, "Remote caption edit");
          });
        } finally {
          await remote.context.close();
        }

        await details.getByLabel("Image alt text").fill("Alt from bar");
        await details.getByLabel("Image caption").fill("Caption from bar");
        await details.getByLabel("Image link", { exact: true }).fill("https://example.test/bar");
        await details.getByRole("button", { name: "Apply image details" }).click();
        await waitDraft(database, artifactId, (state) => {
          const node = imagesOf(state).find((entry) => entry.attrs.nodeId === imageId);
          assert.equal(node?.attrs.alt, "Alt from bar");
          assert.equal(node?.attrs.caption, "Caption from bar");
          assert.equal(node?.attrs.link, "https://example.test/bar");
        });
        await settleFrames(page);
        assert.deepEqual(await blockTopsOf(page), topsBefore, "applying image details moves no text");
        await details.getByLabel("Image width").fill("160");
        await details.getByRole("button", { name: "Apply width" }).click();
        await waitDraft(database, artifactId, (state) => {
          const node = imagesOf(state).find((entry) => entry.attrs.nodeId === imageId);
          assert.equal(node?.attrs.width, 160);
        });
        await detailsButton.click();
        await details.waitFor({ state: "hidden", timeout: 3_000 });
        await settleFrames(page);
        topsBefore = await blockTopsOf(page);

        await page.evaluate(() => {
          const scroller = document.querySelector(".doc-editor-scroller");
          if (scroller !== null) scroller.scrollTop = 0;
        });
        await settleFrames(page);
        const frameSmall = await boxOf(page, `figure[data-node-id="${imageId}"] .doc-image-frame`);
        const scrollerBox = await boxOf(page, ".doc-editor-scroller");
        await page.evaluate(
          (targetTop) => {
            const scroller = document.querySelector(".doc-editor-scroller");
            if (scroller === null) return;
            scroller.scrollTop = targetTop;
          },
          Math.max(0, frameSmall.top - scrollerBox.top - 20),
        );
        await settleFrames(page);
        const frameNearTop = await boxOf(page, `figure[data-node-id="${imageId}"] .doc-image-frame`);
        const figureNearTop = await boxOf(page, `figure[data-node-id="${imageId}"]`);
        const barBelow = await boxOf(page, '[role="toolbar"][aria-label="Image settings"]');
        assert.ok(frameNearTop.top >= scrollerBox.top + 18 && frameNearTop.top <= scrollerBox.top + 24);
        assert.ok(
          Math.abs(barBelow.top - (figureNearTop.bottom + 12)) <= 1.5,
          "bar moves below the figure when above lacks room",
        );
        assert.ok(barBelow.top >= scrollerBox.top + 7.5 && barBelow.bottom <= scrollerBox.bottom - 7.5);
        const topsScrolled = await blockTopsOf(page);

        const more = page.getByRole("button", { name: "More image actions" });
        await more.click();
        const menu = page.getByRole("menu", { name: "More image actions", exact: true });
        await menu.waitFor({ state: "visible", timeout: 3_000 });
        assert.deepEqual(await menu.getByRole("menuitem").allTextContents(), [
          "Open full size",
          "Copy image link",
          "Download image",
        ]);
        assert.deepEqual(await blockTopsOf(page), topsScrolled, "opening More moves no text");
        const menuBox = await boxOf(page, '[role="menu"][aria-label="More image actions"]');
        const barForMenu = await boxOf(page, '[role="toolbar"][aria-label="Image settings"]');
        assert.ok(menuBox.top >= barForMenu.bottom, "More opens down when the bar is below");
        await page.keyboard.press("Escape");
        await menu.waitFor({ state: "hidden", timeout: 3_000 });
        await page.waitForFunction(
          () => document.activeElement?.getAttribute("aria-label") === "More image actions",
          null,
          { timeout: 1_000 },
        );

        await more.click();
        await menu.getByRole("menuitem", { name: "Copy image link" }).click();
        const toastRegion = page.locator("[data-toast-region]");
        await toastRegion.getByText("Image link copied.").waitFor({ state: "visible", timeout: 3_000 });
        assert.equal(await page.locator(".doc-notice").count(), 0, "copy feedback stays out of flow");
        assert.deepEqual(await blockTopsOf(page), topsScrolled, "copy feedback moves no text");
        await page.evaluate(() => {
          Object.defineProperty(navigator, "clipboard", {
            configurable: true,
            value: { writeText: () => Promise.reject(new Error("denied")) },
          });
        });
        await more.click();
        await menu.getByRole("menuitem", { name: "Copy image link" }).click();
        await toastRegion
          .getByText("The image link could not be copied.")
          .waitFor({ state: "visible", timeout: 3_000 });
        assert.equal(await toastRegion.locator('[data-toast-tone="error"]').count(), 1);
        assert.equal(
          await toastRegion.locator('svg path[d="m5 12.5 4.5 4.5L19 7.5"]').count(),
          0,
          "failure toast has no check icon",
        );
        assert.deepEqual(await blockTopsOf(page), topsScrolled, "failed copy feedback moves no text");
        await more.click();
        await menu.getByRole("menuitem", { name: "Download image" }).click();
        await toastRegion.getByText("Image downloaded.").waitFor({ state: "visible", timeout: 5_000 });
        assert.deepEqual(await blockTopsOf(page), topsScrolled, "download feedback moves no text");
        await page.route("**/asset/**", (route) => route.abort());
        await more.click();
        await menu.getByRole("menuitem", { name: "Download image" }).click();
        await toastRegion.getByText("The image could not be downloaded.").waitFor({ state: "visible", timeout: 5_000 });
        assert.equal(await toastRegion.locator('[data-toast-tone="error"]').count(), 2);
        assert.equal(await toastRegion.getByText("The image link could not be copied.").isVisible(), true);
        await page.unroute("**/asset/**");

        await page.evaluate(() => {
          const scroller = document.querySelector(".doc-editor-scroller");
          if (scroller === null) return;
          scroller.scrollTop = 0;
        });
        await settleFrames(page);
        await detailsButton.click();
        await details.waitFor({ state: "visible", timeout: 3_000 });
        await details.getByLabel("Image width").fill("640");
        await details.getByRole("button", { name: "Apply width" }).click();
        await waitDraft(database, artifactId, (state) => {
          const node = imagesOf(state).find((entry) => entry.attrs.nodeId === imageId);
          assert.equal(node?.attrs.width, 640);
        });
        await detailsButton.click();
        await settleFrames(page);
        const tallFrame = await boxOf(page, `figure[data-node-id="${imageId}"] .doc-image-frame`);
        const tallScroller = await boxOf(page, ".doc-editor-scroller");
        const frameOffset = tallFrame.top - tallScroller.top;
        await page.evaluate(
          (nextTop) => {
            const scroller = document.querySelector(".doc-editor-scroller");
            if (scroller !== null) scroller.scrollTop = nextTop;
          },
          Math.max(0, frameOffset + 100),
        );
        await settleFrames(page);
        const pinnedFrame = await boxOf(page, `figure[data-node-id="${imageId}"] .doc-image-frame`);
        const pinnedScroller = await boxOf(page, ".doc-editor-scroller");
        const pinnedBar = await boxOf(page, '[role="toolbar"][aria-label="Image settings"]');
        assert.ok(
          pinnedFrame.top < pinnedScroller.top && pinnedFrame.bottom > pinnedScroller.bottom,
          "tall image spans the scroller",
        );
        assert.ok(
          Math.abs(pinnedBar.top - (pinnedScroller.top + 8)) <= 1.5,
          "pinned bar sits 8px inside the scroller top",
        );
        assert.equal(Math.round(pinnedBar.height), 40);
        const overlapTop = Math.max(pinnedBar.top, pinnedFrame.top);
        const overlapBottom = Math.min(pinnedBar.bottom, pinnedFrame.bottom);
        assert.ok(overlapBottom - overlapTop <= 40.5, "pinned bar covers at most its own height");
        await page.evaluate(() => {
          document.activeElement?.blur();
        });
        await settleFrames(page);
        await page.evaluate((nextTop) => {
          const scroller = document.querySelector(".doc-editor-scroller");
          if (scroller !== null) scroller.scrollTop = nextTop;
        }, frameOffset + 1400);
        await settleFrames(page);
        const hiddenBar = await page.locator('[role="toolbar"][aria-label="Image settings"]').evaluate((element) => {
          const computed = getComputedStyle(element);
          const measured = (element as TestElement).getBoundingClientRect();
          return { visibility: computed.visibility, bottom: measured.bottom, top: measured.top };
        });
        assert.equal(hiddenBar.visibility, "hidden", "bar hides when the image leaves view");
        const stillSelected = await page.evaluate(
          (id) => document.querySelector(`figure[data-node-id="${id}"]`)?.classList.contains("is-selected"),
          imageId,
        );
        assert.equal(stillSelected, true, "hiding the bar keeps the image selected");
        await page.evaluate(() => {
          const scroller = document.querySelector(".doc-editor-scroller");
          if (scroller !== null) scroller.scrollTop = 0;
        });
        await settleFrames(page);
        await bar.waitFor({ state: "visible", timeout: 3_000 });

        await page.reload({ waitUntil: "domcontentloaded" });
        await page.waitForSelector(".doc-editor-content", { timeout: 10_000 });
        await waitConnectedSaved(page);
        const persisted = page.locator(`figure[data-node-id="${imageId}"]`);
        await persisted.waitFor({ state: "visible", timeout: 5_000 });
        assert.equal(await persisted.locator("figcaption").innerText(), "Caption from bar");
        assert.equal(await persisted.locator("img").getAttribute("alt"), "Alt from bar");
        assert.equal(await persisted.locator("a.doc-image-anchor").getAttribute("href"), "https://example.test/bar");
        assert.equal(await persisted.getAttribute("data-alignment"), "right");
        assert.equal(
          await persisted.locator(".doc-image-frame").evaluate((element) => (element as TestElement).style.width),
          "640px",
        );

        await clickImageFrame(page, imageId);
        await bar.waitFor({ state: "visible", timeout: 5_000 });
        const focusInEditor = await page.evaluate(() => {
          const active = document.activeElement;
          return active !== null && active.closest(".doc-editor-content") !== null;
        });
        assert.equal(focusInEditor, true);
        await page.keyboard.press("Shift+Tab");
        const focusInBar = await page.evaluate(() => {
          const active = document.activeElement;
          const barElement = document.querySelector('[role="toolbar"][aria-label="Image settings"]');
          return active !== null && barElement !== null && barElement.contains(active)
            ? active.getAttribute("aria-label")
            : null;
        });
        assert.equal(focusInBar, "More image actions");
        await page.keyboard.press("ArrowRight");
        assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "Align image left");
        await page.keyboard.press("ArrowLeft");
        assert.equal(
          await page.evaluate(() => document.activeElement?.getAttribute("aria-label")),
          "More image actions",
        );
        await page.keyboard.press("Escape");
        const escapeBack = await page.evaluate(() => {
          const active = document.activeElement;
          const editor = document.querySelector(".doc-editor-content");
          return active !== null && editor !== null && editor.contains(active);
        });
        assert.equal(escapeBack, true, "Escape on the bar returns to the document");
        const selectedAfterEscape = await page.evaluate(
          (id) => document.querySelector(`figure[data-node-id="${id}"]`)?.classList.contains("is-selected"),
          imageId,
        );
        assert.equal(selectedAfterEscape, true);
        await page.keyboard.press("Shift+Tab");
        await page.getByRole("button", { name: "Image details", exact: true }).click();
        await details.waitFor({ state: "visible", timeout: 3_000 });
        await waitActiveLabel(page, "Image alt text");
        await page.keyboard.press("Escape");
        await details.waitFor({ state: "hidden", timeout: 3_000 });
        await waitActiveLabel(page, "Image details");

        await page.getByRole("button", { name: "Mode: Editing", exact: true }).click();
        await page.getByRole("menuitemradio", { name: /Viewing/ }).click();
        await page
          .getByRole("button", { name: "Mode: Viewing", exact: true })
          .waitFor({ state: "visible", timeout: 3_000 });
        await clickImageFrame(page, imageId);
        await bar.waitFor({ state: "visible", timeout: 5_000 });
        assert.equal(
          await page.getByRole("button", { name: "Align image left" }).getAttribute("aria-disabled"),
          "true",
        );
        assert.equal(await page.getByRole("button", { name: "Replace image" }).getAttribute("aria-disabled"), "true");
        assert.equal(await page.getByRole("button", { name: "Remove image" }).getAttribute("aria-disabled"), "true");
        const blockedAlign = page.getByRole("button", { name: "Align image left" });
        await blockedAlign.focus();
        const reasonTooltip = page.getByRole("tooltip");
        await reasonTooltip.waitFor({ state: "visible", timeout: 3_000 });
        assert.match((await reasonTooltip.textContent()) ?? "", /Switch to Editing to change the document/);
        assert.equal(await page.getByRole("button", { name: "Comment on image" }).getAttribute("aria-disabled"), null);
        await page.getByRole("button", { name: "Image details", exact: true }).click();
        await details.waitFor({ state: "visible", timeout: 3_000 });
        assert.equal(await details.getByLabel("Image alt text").isDisabled(), true);
        assert.match(await details.innerText(), /Switch to Editing to change the document/);
        await page.keyboard.press("Escape");
        await details.waitFor({ state: "hidden", timeout: 3_000 });
        const moreViewing = page.getByRole("button", { name: "More image actions" });
        await moreViewing.click();
        await menu.waitFor({ state: "visible", timeout: 3_000 });
        assert.equal(await menu.getByRole("menuitem").count(), 3);
        await page.keyboard.press("Escape");
        await page.getByRole("button", { name: "Mode: Viewing", exact: true }).click();
        await page.getByRole("menuitemradio", { name: /Editing/ }).click();
        await page
          .getByRole("button", { name: "Mode: Editing", exact: true })
          .waitFor({ state: "visible", timeout: 3_000 });
        await page.getByRole("button", { name: "Mode: Editing", exact: true }).click();
        await page.getByRole("menuitemradio", { name: /Suggesting/ }).click();
        await page
          .getByRole("button", { name: "Mode: Suggesting", exact: true })
          .waitFor({ state: "visible", timeout: 3_000 });
        await clickImageFrame(page, imageId);
        await bar.waitFor({ state: "visible", timeout: 5_000 });
        assert.equal(await page.getByRole("button", { name: "Replace image" }).getAttribute("aria-disabled"), "true");
        await blockedAlign.focus();
        await reasonTooltip.waitFor({ state: "visible", timeout: 3_000 });
        assert.match((await reasonTooltip.textContent()) ?? "", /Suggesting mode/);
        await page.getByRole("button", { name: "Mode: Suggesting", exact: true }).click();
        await page.getByRole("menuitemradio", { name: /Editing/ }).click();
        await page
          .getByRole("button", { name: "Mode: Editing", exact: true })
          .waitFor({ state: "visible", timeout: 3_000 });
        await clickImageFrame(page, imageId);
        await detailsButton.click();
        await details.waitFor({ state: "visible", timeout: 3_000 });
        await details.getByLabel("Image link", { exact: true }).fill("");
        await details.getByRole("button", { name: "Apply image details" }).click();
        await waitDraft(database, artifactId, (state) => {
          const node = imagesOf(state).find((entry) => entry.attrs.nodeId === imageId);
          assert.equal(node?.attrs.link ?? null, null);
        });
        await page.keyboard.press("Escape");
        await details.waitFor({ state: "hidden", timeout: 3_000 });
      } finally {
        await desktop.context.close();
      }

      const belowArtifactId = await seedDocArtifact(database.pool, {
        ownerId: owner.userId,
        title: "Below fallback proof",
        state: optionsFixture(),
      });
      const belowFallback = await openPage({
        browser,
        uiUrl,
        cookie: ownerCookie,
        path: `/edit/${belowArtifactId}`,
        viewport: { width: 1280, height: 800 },
      });
      try {
        const page = belowFallback.page;
        await page.waitForSelector(".doc-editor-content", { timeout: 10_000 });
        await waitConnectedSaved(page);
        const belowPng = await canvasPng(page, 696, 580);
        await page.locator(`[data-node-id="${nodeIdOf(103)}"]`).click();
        await page.getByRole("button", { name: "Image", exact: true }).click();
        const insertDialog = page.getByRole("dialog", { name: "Insert image" });
        await insertDialog.waitFor({ state: "visible", timeout: 5_000 });
        await insertDialog
          .getByLabel("Image file")
          .setInputFiles({ name: "below.png", mimeType: "image/png", buffer: belowPng });
        await insertDialog.getByLabel("Alt text").fill("Below fallback image");
        await insertDialog.getByRole("button", { name: "Insert image", exact: true }).click();
        await insertDialog.waitFor({ state: "hidden", timeout: 8_000 });
        const withBelow = await waitDraft(database, belowArtifactId, (state) => {
          assert.equal(imagesOf(state).length, 1);
        });
        const belowImage = imagesOf(withBelow)[0] as ImageNode;
        const belowImageId = belowImage.attrs.nodeId;
        await page.waitForFunction(
          (id) =>
            document.querySelector(`figure[data-node-id="${id}"]`)?.getAttribute("data-image-state") === "authorized",
          belowImageId,
          { timeout: 8_000 },
        );
        await clickImageFrame(page, belowImageId);
        const bar = page.getByRole("toolbar", { name: "Image settings", exact: true });
        await bar.waitFor({ state: "visible", timeout: 5_000 });
        const initialFrame = await boxOf(page, `figure[data-node-id="${belowImageId}"] .doc-image-frame`);
        const initialScroller = await boxOf(page, ".doc-editor-scroller");
        const targetTop = initialFrame.top - initialScroller.top - 48;
        assert.ok(targetTop >= 0, "the below-mode image can be scrolled near the scroller bottom");
        await page.evaluate((top) => {
          const scroller = document.querySelector(".doc-editor-scroller");
          if (scroller !== null) scroller.scrollTop = top;
        }, targetTop);
        await settleFrames(page);
        await page.waitForTimeout(250);
        const belowScroller = await boxOf(page, ".doc-editor-scroller");
        const belowFrame = await boxOf(page, `figure[data-node-id="${belowImageId}"] .doc-image-frame`);
        const belowFigure = await boxOf(page, `figure[data-node-id="${belowImageId}"]`);
        const belowBar = await boxOf(page, '[role="toolbar"][aria-label="Image settings"]');
        assert.ok(belowFrame.top >= belowScroller.top + 46 && belowFrame.top <= belowScroller.top + 50);
        assert.ok(belowBar.top > belowFrame.top, "bar is in below mode near the scroller bottom");
        assert.ok(Math.abs(belowBar.top - (belowFigure.bottom + 12)) <= 1.5, "below bar sits 12px under the figure");
        await page.getByRole("button", { name: "Image details", exact: true }).click();
        const details = detailsDialog(page);
        await details.waitFor({ state: "visible", timeout: 5_000 });
        await page.waitForTimeout(250);
        const belowDetails = await boxOf(page, '[role="dialog"][aria-label="Image details"]');
        assert.ok(belowDetails.width <= 320.5 && belowDetails.width >= 280, "below-mode details width");
        assert.ok(
          belowDetails.height >= DOC_IMAGE_DETAILS_MIN_HEIGHT - 0.5,
          "below-mode near-bottom Details keeps a usable height instead of a 1px sliver",
        );
        assert.ok(
          belowDetails.top >= belowScroller.top + 7.5 && belowDetails.bottom <= belowScroller.bottom - 7.5,
          "below-mode Details stays inside the scroller",
        );
        assert.ok(belowDetails.bottom <= belowBar.top - 5.5, "below-mode near-bottom Details falls back above the bar");
        assert.ok(
          belowDetails.top < belowFrame.bottom && belowDetails.bottom > belowFrame.top,
          "the usable fallback temporarily covers the image",
        );
      } finally {
        await belowFallback.context.close();
      }

      const phone = await openPage({
        browser,
        uiUrl,
        cookie: ownerCookie,
        path: `/edit/${artifactId}`,
        viewport: { width: 390, height: 844 },
        hasTouch: true,
      });
      try {
        const page = phone.page;
        await page.waitForSelector(".doc-editor-content", { timeout: 10_000 });
        await waitConnectedSaved(page);
        const persisted = page.locator("figure.doc-image-node").first();
        const imageId = await persisted.getAttribute("data-node-id");
        assert.ok(imageId !== null);
        await clickImageFrame(page, imageId);
        const bar = page.getByRole("toolbar", { name: "Image settings", exact: true });
        await bar.waitFor({ state: "visible", timeout: 5_000 });
        await settleFrames(page);
        const phoneBar = await boxOf(page, '[role="toolbar"][aria-label="Image settings"]');
        const phoneScroller = await boxOf(page, ".doc-editor-scroller");
        assert.equal(Math.round(phoneBar.height), 52);
        assert.ok(phoneBar.left >= phoneScroller.left + 7.5 && phoneBar.right <= phoneScroller.right - 7.5);
        assert.ok(phoneBar.width <= 310.5, "phone bar collapses to one alignment menu and icon-only details");
        assert.equal(await page.getByRole("button", { name: "Align image left" }).count(), 0);
        const alignmentTrigger = page.getByRole("button", { name: /Image alignment:/ });
        assert.equal(await alignmentTrigger.count(), 1);
        for (const buttonName of [
          "Replace image",
          "Comment on image",
          "Remove image",
          "More image actions",
          "Image details",
        ]) {
          const box = await page.getByRole("button", { name: buttonName, exact: true }).boundingBox();
          assert.ok(box !== null && box.height >= 43.5, `${buttonName} is a 44px touch target`);
        }
        await page.getByRole("button", { name: "Image details", exact: true }).click();
        const details = detailsDialog(page);
        await details.waitFor({ state: "visible", timeout: 3_000 });
        const phoneDetails = await boxOf(page, '[role="dialog"][aria-label="Image details"]');
        assert.ok(phoneDetails.width <= 320.5);
        assert.ok(phoneDetails.left >= phoneScroller.left + 7.5 && phoneDetails.right <= phoneScroller.right - 7.5);
        assert.ok(phoneDetails.bottom <= phoneScroller.bottom - 7.5);
        assert.ok(
          phoneDetails.height >= DOC_IMAGE_DETAILS_MIN_HEIGHT - 0.5,
          `phone details is at least ${DOC_IMAGE_DETAILS_MIN_HEIGHT}px high so a complete field is usable`,
        );
        const altInput = details.getByLabel("Image alt text");
        assert.ok(
          (await altInput.boundingBox())?.height !== undefined && (await altInput.boundingBox())!.height >= 43.5,
        );
        assert.equal(await altInput.evaluate((element) => getComputedStyle(element).fontSize), "16px");
        await waitActiveLabel(page, "Image alt text");
        await page.evaluate(() => {
          const fakeViewport = {
            offsetLeft: 0,
            offsetTop: 0,
            width: 390,
            height: 480,
            addEventListener: () => undefined,
            removeEventListener: () => undefined,
          };
          Object.defineProperty(window, "visualViewport", { configurable: true, value: fakeViewport });
          window.dispatchEvent(new Event("resize"));
        });
        await settleFrames(page);
        await page.waitForTimeout(250);
        const shrunkDetails = await boxOf(page, '[role="dialog"][aria-label="Image details"]');
        assert.ok(shrunkDetails.bottom <= 480 - 7.5, "details stays above a keyboard-shrunk visual viewport");
        assert.ok(
          shrunkDetails.height >= DOC_IMAGE_DETAILS_MIN_HEIGHT - 0.5,
          "details keeps a usable height in the keyboard-shrunk viewport",
        );
        await page.evaluate(() => {
          const viewport = window.visualViewport;
          if (viewport !== null && viewport !== undefined) viewport.height = 844;
          window.dispatchEvent(new Event("resize"));
        });
        await settleFrames(page);
        await page.keyboard.press("Escape");
        await details.waitFor({ state: "hidden", timeout: 3_000 });
        await alignmentTrigger.click();
        const alignmentMenu = page.getByRole("menu", { name: "Image alignment", exact: true });
        await alignmentMenu.waitFor({ state: "visible", timeout: 3_000 });
        await page.evaluate(() => {
          const scroller = document.querySelector(".doc-editor-scroller");
          if (scroller !== null) scroller.scrollTop = 5000;
        });
        await settleFrames(page);
        const offscreenFrame = await boxOf(page, `figure[data-node-id="${imageId}"] .doc-image-frame`);
        assert.ok(
          offscreenFrame.bottom <= phoneScroller.top,
          "image leaves the scroller while the alignment menu is open",
        );
        const barShownWithAlignment = await page
          .locator('[role="toolbar"][aria-label="Image settings"]')
          .evaluate((element) => getComputedStyle(element).visibility);
        assert.equal(barShownWithAlignment, "visible", "bar stays visible while the alignment menu is open");
        await page.keyboard.press("Escape");
        await alignmentMenu.waitFor({ state: "hidden", timeout: 3_000 });
        await page.evaluate(() => {
          const scroller = document.querySelector(".doc-editor-scroller");
          if (scroller !== null) scroller.scrollTop = 0;
        });
        await settleFrames(page);
        await alignmentTrigger.click();
        await alignmentMenu.waitFor({ state: "visible", timeout: 3_000 });
        const alignCenter = alignmentMenu.getByRole("menuitemradio", { name: "Align image center" });
        const centerBox = await alignCenter.boundingBox();
        assert.ok(centerBox !== null && centerBox.height >= 43.5, "alignment menu rows are 44px high on touch");
        await alignCenter.click();
        await waitDraft(database, artifactId, (state) => {
          const node = imagesOf(state).find((entry) => entry.attrs.nodeId === imageId);
          assert.equal(node?.attrs.alignment, "center");
        });
        await page.getByRole("button", { name: "More image actions" }).click();
        const menu = page.getByRole("menu", { name: "More image actions", exact: true });
        await menu.waitFor({ state: "visible", timeout: 3_000 });
        for (const item of await menu.getByRole("menuitem").all()) {
          const box = await item.boundingBox();
          assert.ok(box !== null && box.height >= 43.5, "More menu rows are 44px high on touch");
        }
        await page.keyboard.press("Escape");
        await alignmentTrigger.click();
        await alignmentMenu.waitFor({ state: "visible", timeout: 3_000 });
        await alignmentMenu.getByRole("menuitemradio", { name: "Align image right" }).click();
        await waitDraft(database, artifactId, (state) => {
          const node = imagesOf(state).find((entry) => entry.attrs.nodeId === imageId);
          assert.equal(node?.attrs.alignment, "right");
        });
      } finally {
        await phone.context.close();
      }

      const tablet = await openPage({
        browser,
        uiUrl,
        cookie: ownerCookie,
        path: `/edit/${artifactId}`,
        viewport: { width: 820, height: 1180 },
        hasTouch: true,
      });
      try {
        const page = tablet.page;
        await page.waitForSelector(".doc-editor-content", { timeout: 10_000 });
        await waitConnectedSaved(page);
        const figure = page.locator("figure.doc-image-node").first();
        const tabletImageId = await figure.getAttribute("data-node-id");
        assert.ok(tabletImageId !== null);
        await clickImageFrame(page, tabletImageId);
        const bar = page.getByRole("toolbar", { name: "Image settings", exact: true });
        await bar.waitFor({ state: "visible", timeout: 5_000 });
        await settleFrames(page);
        const tabletBar = await boxOf(page, '[role="toolbar"][aria-label="Image settings"]');
        const tabletScroller = await boxOf(page, ".doc-editor-scroller");
        assert.equal(Math.round(tabletBar.height), 52);
        assert.ok(tabletBar.width <= 430);
        assert.ok(tabletBar.left >= tabletScroller.left + 7.5 && tabletBar.right <= tabletScroller.right - 7.5);
        await page.getByRole("button", { name: "Image details", exact: true }).click();
        const details = detailsDialog(page);
        await details.waitFor({ state: "visible", timeout: 3_000 });
        const tabletDetails = await boxOf(page, '[role="dialog"][aria-label="Image details"]');
        assert.ok(tabletDetails.left >= tabletScroller.left + 7.5 && tabletDetails.right <= tabletScroller.right - 7.5);
        assert.ok(tabletDetails.bottom <= tabletScroller.bottom - 7.5);
        assert.ok(
          tabletDetails.height >= DOC_IMAGE_DETAILS_MIN_HEIGHT - 0.5,
          `tablet details is at least ${DOC_IMAGE_DETAILS_MIN_HEIGHT}px high so a complete field is usable`,
        );
      } finally {
        await tablet.context.close();
      }

      const commenterView = await openPage({
        browser,
        uiUrl,
        cookie: commenterCookie,
        path: `/edit/${artifactId}`,
      });
      try {
        const page = commenterView.page;
        await page.waitForSelector(".doc-editor-content", { timeout: 10_000 });
        await waitConnectedSaved(page, true);
        const figure = page.locator("figure.doc-image-node").first();
        const commenterImageId = await figure.getAttribute("data-node-id");
        assert.ok(commenterImageId !== null);
        await clickImageFrame(page, commenterImageId);
        const bar = page.getByRole("toolbar", { name: "Image settings", exact: true });
        await bar.waitFor({ state: "visible", timeout: 5_000 });
        assert.equal(await page.getByRole("button", { name: "Replace image" }).getAttribute("aria-disabled"), "true");
        const comment = page.getByRole("button", { name: "Comment on image", exact: true });
        assert.equal(await comment.getAttribute("aria-disabled"), null);
        await comment.click();
        const panel = page.locator("#doc-comments-panel");
        await panel.waitFor({ state: "visible", timeout: 5_000 });
        const draft = panel.getByRole("textbox", { name: "New comment" });
        await draft.waitFor({ state: "visible", timeout: 5_000 });
        assert.equal(await draft.evaluate((element) => document.activeElement === element), true);
        assert.match(await panel.innerText(), /On this image/);
      } finally {
        await commenterView.context.close();
      }

      const readerView = await openPage({
        browser,
        uiUrl,
        cookie: readerCookie,
        path: `/edit/${artifactId}`,
      });
      try {
        const page = readerView.page;
        await page.waitForSelector(".doc-editor-content", { timeout: 10_000 });
        await waitConnectedSaved(page, true);
        const figure = page.locator("figure.doc-image-node").first();
        const readerImageId = await figure.getAttribute("data-node-id");
        assert.ok(readerImageId !== null);
        await clickImageFrame(page, readerImageId);
        const bar = page.getByRole("toolbar", { name: "Image settings", exact: true });
        await bar.waitFor({ state: "visible", timeout: 5_000 });
        const comment = page.getByRole("button", { name: "Comment on image", exact: true });
        await page.waitForFunction(
          () =>
            document.querySelector('button[aria-label="Comment on image"]')?.getAttribute("aria-disabled") === "true",
          null,
          { timeout: 10_000 },
        );
        await comment.focus();
        const tooltip = page.getByRole("tooltip");
        await tooltip.waitFor({ state: "visible", timeout: 3_000 });
        assert.match((await tooltip.textContent()) ?? "", /You cannot comment on this document/);
        assert.equal(
          await page.getByRole("button", { name: "More image actions" }).getAttribute("aria-disabled"),
          null,
        );
        await page.getByRole("button", { name: "More image actions" }).click();
        await page
          .getByRole("menu", { name: "More image actions", exact: true })
          .waitFor({ state: "visible", timeout: 3_000 });
        await page.keyboard.press("Escape");
        await page.getByRole("button", { name: "Image details", exact: true }).click();
        const details = detailsDialog(page);
        await details.waitFor({ state: "visible", timeout: 3_000 });
        assert.equal(await details.getByLabel("Image alt text").isDisabled(), true);
      } finally {
        await readerView.context.close();
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);

test(
  "Doc images insert from file, clipboard, drop and authorized assets, resize, replace, align and export",
  { skip: SKIP_BROWSER, timeout: 300_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch({ args: ["--remote-debugging-port=0"] });
    try {
      const { uiUrl, database } = harness;
      const owner = await seedTrustedAccount(database, { name: "C3 Owner" });
      const cookie = await signInTrustedAccount(harness.apiUrl, uiUrl, owner);
      const artifactId = await seedDocArtifact(database.pool, {
        ownerId: owner.userId,
        title: "Imágenes C3",
        state: fixtureState(),
      });
      const { context, page } = await openEditor({ browser, origin: uiUrl, artifactId, cookie });
      try {
        await page.locator(`[data-node-id="${ids.paragraph}"]`).click();

        await page.getByRole("button", { name: "Image", exact: true }).click();
        const insertDialog = page.getByRole("dialog", { name: "Insert image" });
        await insertDialog.waitFor({ state: "visible", timeout: 5_000 });
        await insertDialog.getByLabel("Image file").setInputFiles({
          name: "foto-a.png",
          mimeType: "image/png",
          buffer: PNG_A,
        });
        await insertDialog.getByLabel("Alt text").fill("Foto real");
        await insertDialog.getByLabel("Caption").fill("Pie visible");
        await insertDialog.getByLabel("Image link").fill("https://example.test/destino");
        await insertDialog.getByRole("button", { name: "Insert image", exact: true }).click();
        await insertDialog.waitFor({ state: "hidden", timeout: 8_000 });
        const firstSha = digestOf(PNG_A);
        const withFirst = await waitDraft(database, artifactId, (state) => {
          const images = imagesOf(state);
          assert.equal(images.length, 1);
          assert.equal(images[0]?.attrs.sha256, firstSha);
          assert.equal(images[0]?.attrs.alt, "Foto real");
          assert.equal(images[0]?.attrs.caption, "Pie visible");
          assert.equal(images[0]?.attrs.link, "https://example.test/destino");
        });
        const firstImage = imagesOf(withFirst)[0] as ImageNode;
        const firstFigure = page.locator(`figure[data-node-id="${firstImage.attrs.nodeId}"]`);
        await firstFigure.waitFor({ state: "visible", timeout: 8_000 });
        await page.waitForFunction(
          (id) =>
            document.querySelector(`figure[data-node-id="${id}"]`)?.getAttribute("data-image-state") === "authorized",
          firstImage.attrs.nodeId,
          { timeout: 8_000 },
        );
        assert.equal(await firstFigure.locator("figcaption").innerText(), "Pie visible");
        assert.equal(await firstFigure.locator("img").getAttribute("alt"), "Foto real");
        assert.equal(
          await firstFigure.locator("a.doc-image-anchor").getAttribute("href"),
          "https://example.test/destino",
        );

        await page.locator(`[data-node-id="${ids.empty}"]`).click();
        await page.getByRole("button", { name: "Image", exact: true }).click();
        const assetDialog = page.getByRole("dialog", { name: "Insert image" });
        await assetDialog.getByRole("button", { name: "Authorized asset", exact: true }).click();
        await assetDialog
          .getByLabel("Authorized asset")
          .selectOption({ label: `Image ${firstSha.slice(0, 8)} · image/png · ${PNG_A.length} bytes` });
        await assetDialog.getByLabel("Alt text").fill("Desde recurso");
        await assetDialog.getByRole("button", { name: "Insert image", exact: true }).click();
        await assetDialog.waitFor({ state: "hidden", timeout: 8_000 });
        const withSecond = await waitDraft(database, artifactId, (state) => {
          const images = imagesOf(state);
          assert.equal(images.length, 2);
          assert.equal(images[1]?.attrs.sha256, firstSha);
          assert.equal(images[1]?.attrs.alt, "Desde recurso");
        });
        const secondImage = imagesOf(withSecond)[1] as ImageNode;

        await page.locator(`figure[data-node-id="${secondImage.attrs.nodeId}"] .doc-image-frame`).click();
        const bar = page.getByRole("toolbar", { name: "Image settings", exact: true });
        await bar.waitFor({ state: "visible", timeout: 5_000 });
        await bar.getByRole("button", { name: "Replace image", exact: true }).click();
        const replaceDialog = page.getByRole("dialog", { name: "Replace image" });
        await replaceDialog.waitFor({ state: "visible", timeout: 5_000 });
        await replaceDialog.getByLabel("Image file").setInputFiles({
          name: "foto-b.png",
          mimeType: "image/png",
          buffer: PNG_B,
        });
        await replaceDialog.getByLabel("Alt text").fill("Reemplazada");
        await replaceDialog.getByLabel("Caption").fill("Pie nuevo");
        await replaceDialog.getByRole("button", { name: "Replace image", exact: true }).click();
        await replaceDialog.waitFor({ state: "hidden", timeout: 8_000 });
        const secondSha = digestOf(PNG_B);
        const replaced = await waitDraft(database, artifactId, (state) => {
          const node = imagesOf(state).find((entry) => entry.attrs.nodeId === secondImage.attrs.nodeId);
          assert.ok(node !== undefined);
          assert.equal(node.attrs.sha256, secondSha);
          assert.equal(node.attrs.alt, "Reemplazada");
          assert.equal(node.attrs.caption, "Pie nuevo");
          assert.equal(node.attrs.width, null, "replace keeps layout");
          assert.equal(node.attrs.alignment, null, "replace keeps alignment");
        });
        assert.ok(replaced);

        await bar.getByRole("button", { name: "Image details", exact: true }).click();
        const panel = detailsDialog(page);
        await panel.waitFor({ state: "visible", timeout: 5_000 });
        await panel.getByLabel("Image alt text").fill("Alt editada");
        await panel.getByLabel("Image caption").fill("Pie editado");
        await panel.getByLabel("Image link", { exact: true }).fill("https://example.test/nuevo");
        await panel.getByRole("button", { name: "Apply image details" }).click();
        await waitDraft(database, artifactId, (state) => {
          const node = imagesOf(state).find((entry) => entry.attrs.nodeId === secondImage.attrs.nodeId);
          assert.equal(node?.attrs.alt, "Alt editada");
          assert.equal(node?.attrs.caption, "Pie editado");
          assert.equal(node?.attrs.link, "https://example.test/nuevo");
        });

        await panel.getByLabel("Image width").fill("320");
        await panel.getByRole("button", { name: "Apply width" }).click();
        await waitDraft(database, artifactId, (state) => {
          const node = imagesOf(state).find((entry) => entry.attrs.nodeId === secondImage.attrs.nodeId);
          assert.equal(node?.attrs.width, 320);
        });
        await page.keyboard.press("Escape");
        await panel.waitFor({ state: "hidden", timeout: 3_000 });
        const handle = page.locator(`figure[data-node-id="${secondImage.attrs.nodeId}"] .doc-image-resize-handle`);
        await handle.waitFor({ state: "visible", timeout: 5_000 });
        await handle.focus();
        await page.keyboard.press("ArrowRight");
        const resizedWidth = await waitDraft(database, artifactId, (state) => {
          const node = imagesOf(state).find((entry) => entry.attrs.nodeId === secondImage.attrs.nodeId);
          assert.ok((node?.attrs.width ?? 0) > 320);
        });
        assert.ok(resizedWidth);

        await page.locator(`[data-node-id="${ids.paragraph}"]`).click();
        await alignTo(page, "center");
        await waitDraft(database, artifactId, (state) => {
          assert.equal((paragraphOf(state, ids.paragraph).attrs as { alignment?: string }).alignment, "center");
        });
        await page.locator(`figure[data-node-id="${firstImage.attrs.nodeId}"] .doc-image-frame`).click();
        await alignTo(page, "right");
        await waitDraft(database, artifactId, (state) => {
          const node = imagesOf(state).find((entry) => entry.attrs.nodeId === firstImage.attrs.nodeId);
          assert.equal(node?.attrs.alignment, "right");
        });
        await waitSaved(page);

        await page.reload({ waitUntil: "domcontentloaded" });
        await page.waitForSelector(".doc-editor-content", { timeout: 10_000 });
        await waitConnectedSaved(page);
        assert.equal(await page.locator(`[data-node-id="${ids.paragraph}"]`).getAttribute("class"), "doc-align-center");
        assert.equal(
          await page.locator(`figure[data-node-id="${firstImage.attrs.nodeId}"]`).getAttribute("data-alignment"),
          "right",
        );
        await page.waitForFunction(
          (id) =>
            document.querySelector(`figure[data-node-id="${id}"]`)?.getAttribute("data-image-state") === "authorized",
          firstImage.attrs.nodeId,
          { timeout: 8_000 },
        );

        const secondClient = await openEditor({ browser, origin: uiUrl, artifactId, cookie });
        try {
          const secondPage = secondClient.page;
          assert.equal(
            await secondPage.locator(`[data-node-id="${ids.paragraph}"]`).getAttribute("class"),
            "doc-align-center",
          );
          assert.equal(
            await secondPage
              .locator(`figure[data-node-id="${firstImage.attrs.nodeId}"]`)
              .getAttribute("data-alignment"),
            "right",
          );
          await page.locator(`[data-node-id="${ids.paragraph}"]`).click();
          await alignTo(page, "right");
          await secondPage.waitForFunction(
            (id) => document.querySelector(`[data-node-id="${id}"]`)?.getAttribute("class") === "doc-align-right",
            ids.paragraph,
            { timeout: 12_000 },
          );
        } finally {
          await secondClient.context.close();
        }

        const exported = await fetchExportHtml(uiUrl, cookie, artifactId);
        assert.ok(exported.includes("doc-align-right"));
        assert.ok(exported.includes('data-image-state="authorized"'));
        assert.ok(exported.includes("data:image/png;base64,"));
        assert.ok(exported.includes('href="https://example.test/destino"'));
        assert.ok(exported.includes("Pie visible"));

        await page.locator(`[data-node-id="${ids.final}"]`).click();
        const beforePaste = imagesOf(await waitDraft(database, artifactId, () => undefined)).length;
        await dispatchImagePaste(page, PNG_A);
        await waitDraft(database, artifactId, (state) => {
          assert.equal(imagesOf(state).length, beforePaste + 1);
        });

        const beforeDrop = imagesOf(await waitDraft(database, artifactId, () => undefined)).length;
        await dispatchImageDrop(page, `[data-node-id="${ids.final}"]`, PNG_B);
        await waitDraft(database, artifactId, (state) => {
          assert.equal(imagesOf(state).length, beforeDrop + 1);
        });

        const droppedUrl = "https://images.example.test/drop.png";
        const urlDropBodies: Array<Record<string, unknown>> = [];
        await page.route("**/assets/from-url", async (route) => {
          urlDropBodies.push(JSON.parse(route.request().postData() ?? "{}") as Record<string, unknown>);
          await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ id: firstSha, sha256: firstSha, contentType: "image/png", sizeBytes: PNG_A.length }),
          });
        });
        const beforeUrlDropState = await waitDraft(database, artifactId, () => undefined);
        const beforeUrlDropIds = new Set(imagesOf(beforeUrlDropState).map((node) => node.attrs.nodeId));
        await dispatchUrlDrop(page, `[data-node-id="${ids.final}"]`, droppedUrl);
        const afterUrlDrop = await waitDraft(database, artifactId, (state) => {
          const added = imagesOf(state).filter((node) => !beforeUrlDropIds.has(node.attrs.nodeId));
          assert.equal(added.length, 1);
          assert.equal(added[0]?.attrs.sha256, firstSha);
        });
        assert.ok(afterUrlDrop);
        assert.deepEqual(urlDropBodies, [{ url: droppedUrl }]);
        const urlDropCount = imagesOf(afterUrlDrop).length;
        await dispatchUrlDrop(page, `[data-node-id="${ids.final}"]`, "javascript:alert(1)");
        await page.waitForTimeout(300);
        assert.equal(urlDropBodies.length, 1, "an unsafe dropped URL never reaches the import API");
        assert.equal(imagesOf(await waitDraft(database, artifactId, () => undefined)).length, urlDropCount);
        await page.unroute("**/assets/from-url");

        await page.locator(`[data-node-id="${ids.final}"]`).click();
        await page.getByRole("button", { name: "Image", exact: true }).click();
        const urlDialog = page.getByRole("dialog", { name: "Insert image" });
        await urlDialog.getByRole("button", { name: "From URL", exact: true }).click();
        await urlDialog.getByLabel("Image URL").fill("javascript:alert(1)");
        await urlDialog.getByRole("button", { name: "Insert image", exact: true }).click();
        await urlDialog.getByRole("alert").waitFor({ state: "visible", timeout: 3_000 });
        const beforeUrl = imagesOf(await waitDraft(database, artifactId, () => undefined)).length;
        await urlDialog.getByLabel("Image URL").fill(`data:image/png;base64,${PNG_B.toString("base64")}`);
        await urlDialog.getByRole("button", { name: "Insert image", exact: true }).click();
        await urlDialog.waitFor({ state: "hidden", timeout: 8_000 });
        await waitDraft(database, artifactId, (state) => {
          assert.equal(imagesOf(state).length, beforeUrl + 1);
        });

        await page.getByRole("button", { name: "Image", exact: true }).click();
        const failDialog = page.getByRole("dialog", { name: "Insert image" });
        await failDialog.getByLabel("Image file").setInputFiles({
          name: "vector.svg",
          mimeType: "image/svg+xml",
          buffer: Buffer.from("<svg/>"),
        });
        const beforeFail = imagesOf(await waitDraft(database, artifactId, () => undefined)).length;
        await failDialog.getByRole("button", { name: "Insert image", exact: true }).click();
        await failDialog.getByRole("alert").waitFor({ state: "visible", timeout: 3_000 });
        await failDialog.getByRole("button", { name: "Cancel", exact: true }).click();
        await failDialog.waitFor({ state: "hidden", timeout: 3_000 });
        assert.equal(imagesOf(await waitDraft(database, artifactId, () => undefined)).length, beforeFail);
      } finally {
        await context.close();
      }

      const missingSha = "f".repeat(64);
      const missingArtifactId = await seedDocArtifact(database.pool, {
        ownerId: owner.userId,
        title: "Recurso inaccesible",
        state: okState({
          formatVersion: 2,
          kind: "doc",
          doc: {
            type: "doc",
            attrs: { schemaVersion: 1 },
            content: [
              {
                type: "image",
                attrs: {
                  nodeId: nodeIdOf(1),
                  kind: "asset",
                  sha256: missingSha,
                  alt: "No autorizada",
                  caption: null,
                  width: null,
                  alignment: "center",
                },
              },
            ],
          },
        }),
      });
      const missingView = await openEditor({ browser, origin: uiUrl, artifactId: missingArtifactId, cookie });
      try {
        await missingView.page.waitForFunction(
          () => document.querySelector("figure.doc-image-node")?.getAttribute("data-image-state") === "unavailable",
          null,
          { timeout: 8_000 },
        );
        const assetResponse = await fetch(`${uiUrl}/artifact/${missingArtifactId}/asset/${missingSha}`, {
          headers: { cookie },
        });
        assert.equal(assetResponse.status, 404);
      } finally {
        await missingView.context.close();
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);
