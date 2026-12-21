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
import { wrapDocPersistenceMetadata } from "../apps/api/src/domain/documents/doc-tool-transport.ts";
import { memoryStore, type MemoryDriver } from "./helpers/storage-fakes.ts";
import { seedTrustedAccount, signInTrustedAccount } from "./helpers/trusted-accounts.ts";

const MIGRATIONS = fileURLToPath(new URL("../drizzle", import.meta.url));
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DATABASE_URL = process.env.DATABASE_URL ?? "";
const READY = Boolean(DATABASE_URL && process.env.ARTIFLOW_AUTH_SECRET);
const SKIP = READY ? false : "DATABASE_URL or ARTIFLOW_AUTH_SECRET missing; run with --env-file=.env.local";
const SKIP_BROWSER = SKIP || !existsSync(chromium.executablePath()) ? "Playwright Chromium missing" : false;

type TestElement = {
  textContent: string | null;
  getAttribute(name: string): string | null;
  focus(): void;
  dispatchEvent(event: Event): boolean;
};
declare const document: {
  querySelector(selector: string): TestElement | null;
  querySelectorAll(selector: string): ArrayLike<TestElement>;
};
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

const seedV2Artifact = async (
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
      process.execPath,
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
}): Promise<{ context: BrowserContext; page: Page }> => {
  const context = await input.browser.newContext({ viewport: { width: 1440, height: 900 } });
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

const waitConnectedSaved = async (page: Page): Promise<void> => {
  await page.waitForFunction(
    () =>
      document.querySelector('[data-testid="doc-connection"]')?.textContent === "Connected" &&
      document.querySelector('[data-testid="doc-save"]')?.textContent === "Saved",
    null,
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

test(
  "docs v2 images insert from file, clipboard, drop and authorized assets, resize, replace, align and export",
  { skip: SKIP_BROWSER, timeout: 300_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch({ args: ["--remote-debugging-port=0"] });
    try {
      const { uiUrl, database } = harness;
      const owner = await seedTrustedAccount(database, { name: "C3 Owner" });
      const cookie = await signInTrustedAccount(harness.apiUrl, uiUrl, owner);
      const artifactId = await seedV2Artifact(database.pool, {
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
        const panel = page.getByRole("region", { name: "Image settings" });
        await panel.waitFor({ state: "visible", timeout: 5_000 });
        await panel.getByRole("button", { name: "Replace image", exact: false }).last().click();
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
      const missingArtifactId = await seedV2Artifact(database.pool, {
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
