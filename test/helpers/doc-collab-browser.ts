import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { randomInt, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import net from "node:net";
import { fileURLToPath } from "node:url";

import { serve } from "@hono/node-server";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { escapeIdentifier, Pool } from "pg";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";

import { validateDocState, type DocBlockNode, type DocState } from "@artiflow/domain/doc";
import { buildAnchorMap } from "@artiflow/domain/doc-operations";

import { createApiApp } from "../../apps/api/src/app.ts";
import { createAuthHolder } from "../../apps/api/src/auth-holder.ts";
import { loadConfig, type AppConfig } from "../../apps/api/src/config.ts";
import { createDatabase, type Database } from "../../apps/api/src/adapters/postgres/db/client.ts";
import { drizzleDocumentStore } from "../../apps/api/src/adapters/postgres/documents-store.ts";
import { postgresDocStore } from "../../apps/api/src/adapters/postgres/doc-store.ts";
import { createRooms, type Rooms } from "../../apps/api/src/collab/rooms.ts";
import { attachCollabServer, createSessionAuthorizer, type CollabServer } from "../../apps/api/src/collab/socket.ts";
import { wrapDocPersistenceMetadata } from "../../apps/api/src/application/doc/transport.ts";
import { memoryStore } from "./storage-fakes.ts";
import { createPkce } from "./oauth.ts";

export type BrowserRect = { top: number; bottom: number; left: number; right: number; width: number; height: number };

export type BrowserElement = {
  textContent: string | null;
  tagName: string;
  innerText: string | null;
  getAttribute: (name: string) => string | null;
  hasAttribute: (name: string) => boolean;
  contains: (node: BrowserElement | null) => boolean;
  click: () => void;
  getBoundingClientRect: () => BrowserRect;
  childNodes: ArrayLike<BrowserElement>;
  nodeType: number;
  querySelectorAll: (selector: string) => ArrayLike<BrowserElement>;
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  parentElement: BrowserElement | null;
  firstChild: BrowserElement | null;
  className?: unknown;
  closest: (selector: string) => BrowserElement | null;
};

export type BrowserDocument = {
  querySelector: (selector: string) => BrowserElement | null;
  querySelectorAll: (selector: string) => ArrayLike<BrowserElement>;
  elementFromPoint: (x: number, y: number) => BrowserElement | null;
  body: BrowserElement;
  activeElement: BrowserElement | null;
  documentElement: { scrollWidth: number; clientWidth: number };
  visibilityState: string;
  hidden: boolean;
  addEventListener: (type: string, listener: (event: BrowserPointerEvent) => void) => void;
  createRange: () => {
    selectNodeContents: (node: BrowserElement) => void;
    collapse: (toStart: boolean) => void;
    setStart: (node: BrowserElement, offset: number) => void;
    setEnd: (node: BrowserElement, offset: number) => void;
    toString: () => string;
  };
  dispatchEvent: (event: unknown) => void;
};

export type BrowserPointerEvent = { pointerType?: string };

declare const document: BrowserDocument;

export type BrowserWindow = {
  innerWidth: number;
  innerHeight: number;
  getSelection: () => {
    anchorNode: BrowserElement | null;
    focusNode: BrowserElement | null;
    anchorOffset: number;
    focusOffset: number;
    isCollapsed: boolean;
    rangeCount: number;
    getRangeAt: (index: number) => {
      collapsed: boolean;
      startContainer: BrowserElement;
      endContainer: BrowserElement;
    };
    toString: () => string;
    removeAllRanges: () => void;
    addRange: (range: unknown) => void;
  } | null;
  getComputedStyle: (element: BrowserElement) => {
    display: string;
    position: string;
    visibility: string;
    opacity: string;
    pointerEvents: string;
  };
  matchMedia: (query: string) => { matches: boolean };
  dispatchEvent: (event: unknown) => void;
  requestAnimationFrame: (callback: () => void) => number;
};

declare const window: BrowserWindow;

export type BrowserMutationObserver = new (callback: () => void) => {
  observe: (target: BrowserElement, options: Record<string, unknown>) => void;
};

declare const MutationObserver: BrowserMutationObserver;

export const MIGRATIONS = fileURLToPath(new URL("../../drizzle", import.meta.url));

export const ROOT = fileURLToPath(new URL("../..", import.meta.url));

export const DATABASE_URL = process.env.DATABASE_URL ?? "";

export const READY = Boolean(DATABASE_URL && process.env.ARTIFLOW_AUTH_SECRET);

export const SKIP = READY ? false : "DATABASE_URL or ARTIFLOW_AUTH_SECRET missing; run with --env-file=.env.local";

export const NO_BROWSER = existsSync(chromium.executablePath())
  ? false
  : "Playwright Chromium not installed; browser e2e covers this";

export const SKIP_BROWSER = SKIP || NO_BROWSER;

export const nodeIdOf = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;

export const rawState = (content: unknown[]): Record<string, unknown> => ({
  formatVersion: 2,
  kind: "doc",
  doc: { type: "doc", attrs: { schemaVersion: 1 }, content },
});

export const okState = (input: unknown): DocState => {
  const validated = validateDocState(input);
  assert.equal(validated.ok, true, validated.ok ? "" : `${validated.error.reason} at ${validated.error.pointer}`);
  if (!validated.ok) throw new Error("invalid fixture");
  return validated.value;
};

export const paragraph = (nodeId: string, text: string) => ({
  type: "paragraph",
  attrs: { nodeId },
  content: text === "" ? [] : [{ type: "text", text }],
});

export const heading = (nodeId: string, text: string, level = 1, options: { titleLink?: boolean } = {}) => ({
  type: "heading",
  attrs: { nodeId, level, ...(options.titleLink === true ? { titleLink: true } : {}) },
  content: [{ type: "text", text }],
});

export const paragraphTexts = (state: DocState): string[] =>
  state.doc.content
    .filter((node): node is Extract<DocBlockNode, { type: "paragraph" }> => node.type === "paragraph")
    .map((node) =>
      node.content
        .map((child) => (child.type === "text" ? child.text : child.type === "hardBreak" ? "\n" : ""))
        .join(""),
    );

const PORT_RANGE_START = 20_000;
const PORT_RANGE_END = 30_000;

const canListen = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const probe = net.createServer();
    probe.once("error", () => resolve(false));
    probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(true)));
  });

export const freePort = async (): Promise<number> => {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const port = randomInt(PORT_RANGE_START, PORT_RANGE_END);
    if (await canListen(port)) return port;
  }
  throw new Error(`no free port between ${PORT_RANGE_START} and ${PORT_RANGE_END}`);
};

const waitForVite = async (vite: ChildProcess, url: string): Promise<void> => {
  let stderr = "";
  vite.stderr?.on("data", (chunk: Buffer) => {
    stderr = (stderr + chunk.toString()).slice(-4_000);
  });
  const exited = new Promise<never>((_resolve, reject) => {
    vite.once("error", reject);
    vite.once("exit", (code, signal) => reject(new Error(`Vite stopped (${signal ?? code}): ${stderr}`)));
  });
  exited.catch(() => undefined);
  await Promise.race([
    waitForHttp(url).catch((error: unknown) => {
      throw new Error(`${String(error)}; Vite stderr: ${stderr}`);
    }),
    exited,
  ]);
};

export const waitForHttp = async (url: string, timeoutMs = 30_000): Promise<void> => {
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

export const seedArtifact = async (
  pool: Pool,
  input: { ownerId: string; editorId?: string; readerId?: string; state: DocState; title: string },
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
  if (input.editorId !== undefined) {
    await pool.query(
      `insert into "artifactShares" ("artifactId", "sharedWithUserId", "grantedByUserId", "role") values ($1, $2, $3, 'editor')`,
      [artifactId, input.editorId, input.ownerId],
    );
  }
  if (input.readerId !== undefined) {
    await pool.query(
      `insert into "artifactShares" ("artifactId", "sharedWithUserId", "grantedByUserId", "role") values ($1, $2, $3, 'reader')`,
      [artifactId, input.readerId, input.ownerId],
    );
  }
  return artifactId;
};

export const draftState = async (database: Database, artifactId: string): Promise<{ seq: number; state: DocState }> => {
  const rows = await database.pool.query<{ seq: number; state: unknown }>(
    `select seq, state from "documentDrafts" where "artifactId" = $1 and "tabId" = 'main'`,
    [artifactId],
  );
  const row = rows.rows[0];
  assert.ok(row);
  const validated = validateDocState(row.state);
  assert.equal(validated.ok, true);
  if (!validated.ok) throw new Error("invalid draft");
  return { seq: row.seq, state: validated.value };
};

export const earnToken = async (input: {
  baseUrl: string;
  origin: string;
  cookie: string;
  scope: string;
  resource: string;
}): Promise<string> => {
  const redirectUri = `${input.origin}/oauth/callback`;
  const request = (path: string, init: RequestInit = {}) =>
    fetch(`${input.baseUrl}${path}`, { ...init, signal: AbortSignal.timeout(30_000) });
  const registration = await request("/api/auth/oauth2/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "C1a browser e2e",
      redirect_uris: [redirectUri],
      application_type: "native",
      token_endpoint_auth_method: "none",
      resources: [input.resource],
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
    scope: input.scope,
    resource: input.resource,
    state: randomUUID(),
    code_challenge: pkce.challenge,
    code_challenge_method: "S256",
  });
  const authorized = await request(`/api/auth/oauth2/authorize?${params}`, {
    headers: { "sec-fetch-mode": "cors", cookie: input.cookie },
    redirect: "manual",
  });
  if (authorized.status !== 200) throw new Error(`authorize failed: HTTP ${authorized.status}`);
  const { url } = (await authorized.json()) as { url: string };
  assert.ok(url.startsWith("/consent?"));
  const consent = await request("/api/auth/oauth2/consent", {
    method: "POST",
    headers: { "content-type": "application/json", origin: input.origin, cookie: input.cookie },
    body: JSON.stringify({ accept: true, oauth_query: url.slice("/consent?".length) }),
  });
  if (consent.status !== 200) throw new Error(`consent failed: HTTP ${consent.status}`);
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
      resource: input.resource,
    }).toString(),
  });
  if (exchanged.status !== 200) throw new Error(`exchange failed: HTTP ${exchanged.status} ${await exchanged.text()}`);
  return ((await exchanged.json()) as { access_token: string }).access_token;
};

export const callMcp = async (
  baseUrl: string,
  token: string,
  name: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> => {
  const response = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    signal: AbortSignal.timeout(20_000),
  });
  assert.equal(response.status, 200);
  const body = (await response.json()) as {
    result?: { isError?: boolean; content?: { type?: string; text?: string }[] };
    error?: { message?: string };
  };
  assert.ok(body.result, `MCP call failed: ${body.error?.message ?? "no result"}`);
  return JSON.parse(body.result.content?.[0]?.text ?? "{}") as Record<string, unknown>;
};

export const openEditor = async (input: {
  browser: Browser;
  origin: string;
  artifactId: string;
  cookie: string;
  viewport?: { width: number; height: number };
  touch?: boolean;
  readOnly?: boolean;
  blockGenerationStream?: boolean;
}): Promise<{ context: BrowserContext; page: Page }> => {
  const context = await input.browser.newContext({
    viewport: input.viewport ?? { width: 1440, height: 900 },
    ...(input.touch === true ? { hasTouch: true, isMobile: true } : {}),
  });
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
  if (input.blockGenerationStream === true) {
    await context.addInitScript(() => {
      class SilentEventSource {
        onmessage: ((event: MessageEvent) => void) | null = null;
        onerror: ((event: Event) => void) | null = null;
        close(): void {}
      }
      Object.defineProperty(globalThis, "EventSource", { value: SilentEventSource, configurable: true });
    });
  }
  const page = await context.newPage();
  page.on("console", (message) => console.log("[browser console]", message.type(), message.text().slice(0, 400)));
  page.on("pageerror", (error) => console.log("[browser pageerror]", error.message));
  page.on("requestfailed", (request) => console.log("[browser failed]", request.url(), request.failure()?.errorText));
  page.on("response", (response) => {
    if (response.status() >= 400)
      void response
        .text()
        .then((text) => console.log("[browser response]", response.status(), response.url(), text.slice(0, 300)))
        .catch(() => undefined);
  });
  await page.goto(`${input.origin}/edit/${input.artifactId}`, { waitUntil: "domcontentloaded" });
  try {
    await page.waitForSelector(".doc-editor-content", { timeout: 8_000 });
  } catch (error) {
    console.log(
      "[openEditor debug]",
      page.url(),
      (
        await page
          .locator("body")
          .innerText()
          .catch(() => "")
      ).slice(0, 600),
    );
    throw error;
  }
  await page.waitForFunction(
    (readOnly) =>
      document.querySelector('[data-testid="doc-connection"]')?.textContent ===
        (readOnly ? "Read-only" : "Connected") &&
      document.querySelector('[data-testid="doc-save"]')?.textContent === "Saved",
    input.readOnly === true,
    { timeout: 20_000 },
  );
  return { context, page };
};

export const waitSaved = async (page: Page, timeout = 15_000): Promise<void> => {
  await page.waitForFunction(() => document.querySelector('[data-testid="doc-save"]')?.textContent === "Saved", null, {
    timeout,
  });
};

export const waitParagraphs = async (page: Page, expected: readonly string[], timeout = 15_000): Promise<void> => {
  try {
    await page.waitForFunction(
      (texts) => {
        const actual = Array.from(document.querySelectorAll(".doc-editor-content > p")).map(
          (node) => node.textContent ?? "",
        );
        return texts.every((text) => actual.includes(text));
      },
      [...expected],
      { timeout },
    );
  } catch (error) {
    const actual = await page.evaluate(() => ({
      texts: Array.from(document.querySelectorAll(".doc-editor-content > p")).map((node) => node.textContent ?? ""),
      conflict: document.querySelector(".doc-conflict-bar")?.textContent ?? null,
      save: document.querySelector('[data-testid="doc-save"]')?.textContent,
      connection: document.querySelector('[data-testid="doc-connection"]')?.textContent,
    }));
    throw new Error(
      `paragraphs did not converge: expected ${JSON.stringify(expected)} actual ${JSON.stringify(actual)} (${error instanceof Error ? error.message : "timeout"})`,
    );
  }
};

export const waitBlockOrder = async (page: Page, ids: readonly string[], timeout = 15_000): Promise<void> => {
  try {
    await page.waitForFunction(
      (expected) => {
        const actual = Array.from(document.querySelectorAll(".doc-editor-content > *")).map((node) =>
          node.getAttribute("data-node-id"),
        );
        return JSON.stringify(actual) === JSON.stringify(expected);
      },
      [...ids],
      { timeout },
    );
  } catch (error) {
    const actual = await page.evaluate(() =>
      Array.from(document.querySelectorAll(".doc-editor-content > *")).map((node) => ({
        id: node.getAttribute("data-node-id"),
        text: node.textContent ?? "",
      })),
    );
    throw new Error(
      `block order did not converge: expected ${JSON.stringify(ids)} actual ${JSON.stringify(actual)} (${error instanceof Error ? error.message : "timeout"})`,
    );
  }
};

export const waitHeadingText = async (
  page: Page,
  nodeId: string,
  expected: string,
  timeout = 15_000,
): Promise<void> => {
  await page.waitForFunction(
    ({ id, text }) => document.querySelector(`.doc-editor-content h1[data-node-id="${id}"]`)?.textContent === text,
    { id: nodeId, text: expected },
    { timeout },
  );
};

export const readHeaderTitle = (page: Page): Promise<string> =>
  page.evaluate(() => {
    const input = document.querySelector('input[aria-label="Document title"]') as unknown as {
      value?: string;
    } | null;
    if (input !== null) return input.value ?? "";
    return (document.querySelector("#doc-title")?.textContent ?? "").trim();
  });

export const waitHeaderTitle = async (page: Page, expected: string, timeout = 15_000): Promise<void> => {
  await page.waitForFunction(
    (text) => {
      const input = document.querySelector('input[aria-label="Document title"]') as unknown as {
        value?: string;
      } | null;
      if (input !== null) return (input.value ?? "") === text;
      return (document.querySelector("#doc-title")?.textContent ?? "").trim() === text;
    },
    expected,
    { timeout },
  );
};

export const moveBlockUp = async (page: Page, nodeId: string): Promise<void> => {
  await page.locator(`.doc-editor-content [data-node-id="${nodeId}"]`).click();
  await page.waitForSelector(".doc-gutter-handle", { state: "visible", timeout: 8_000 });
  await page.locator(".doc-gutter-handle").click();
  await page.getByRole("menuitem", { name: "Move block up" }).click();
};

export const placeCaretAtEnd = async (page: Page, nodeId: string): Promise<void> => {
  const selector = `.doc-editor-content [data-node-id="${nodeId}"]`;
  await page.locator(selector).first().click();
  await page.keyboard.press("End");
};

type EditorSelectionState = {
  nodeText: string | null;
  domSelection: string;
  editorSelection: string;
  domWithinNode: boolean;
  editorWithinNode: boolean;
  activeClass: string;
};

const EDITOR_SELECTION_POLL_MS = 50;
const EDITOR_SELECTION_ATTEMPT_MS = 500;
const EDITOR_SELECTION_TIMEOUT_MS = 5_000;

const readEditorSelection = (page: Page, nodeId: string): Promise<EditorSelectionState> =>
  page.evaluate((id) => {
    const node = document.querySelector(`.doc-editor-content [data-node-id="${id}"]`);
    const active = document.activeElement;
    const selection = window.getSelection();
    const anchor = selection?.anchorNode ?? null;
    const focus = selection?.focusNode ?? null;
    const content = document.querySelector(".doc-editor-content") as unknown as {
      editor?: {
        state: {
          selection: { from: number; to: number };
          doc: {
            textBetween: (from: number, to: number) => string;
            descendants: (
              callback: (
                node: { attrs?: Record<string, unknown> | null; nodeSize: number },
                pos: number,
              ) => boolean | void,
            ) => void;
          };
        };
      };
    } | null;
    const state = content?.editor?.state;
    const span: { current: { from: number; to: number } | null } = { current: null };
    state?.doc.descendants((child, pos) => {
      if (span.current === null && child.attrs?.nodeId === id) {
        span.current = { from: pos + 1, to: pos + child.nodeSize - 1 };
        return false;
      }
      return true;
    });
    return {
      nodeText: node?.textContent ?? null,
      domSelection: selection?.toString() ?? "",
      editorSelection: state !== undefined ? state.doc.textBetween(state.selection.from, state.selection.to) : "",
      domWithinNode:
        node !== null && anchor !== null && focus !== null && node.contains(anchor) && node.contains(focus),
      editorWithinNode:
        span.current !== null &&
        state !== undefined &&
        state.selection.from >= span.current.from &&
        state.selection.to <= span.current.to,
      activeClass: typeof active?.className === "string" ? active.className : "",
    };
  }, nodeId);

export const selectUntilEditorHolds = async (input: {
  page: Page;
  nodeId: string;
  expected?: string;
  attempt: () => Promise<void>;
}): Promise<void> => {
  const deadline = Date.now() + EDITOR_SELECTION_TIMEOUT_MS;
  let debug: EditorSelectionState | null = null;
  for (;;) {
    await input.page.locator(`.doc-editor-content [data-node-id="${input.nodeId}"]`).first().click();
    await input.page.waitForFunction(
      () => document.activeElement === document.querySelector(".doc-editor-content"),
      null,
      { timeout: 5_000 },
    );
    await input.attempt();
    const attemptDeadline = Date.now() + EDITOR_SELECTION_ATTEMPT_MS;
    while (Date.now() < attemptDeadline) {
      debug = await readEditorSelection(input.page, input.nodeId);
      const held =
        input.expected === undefined
          ? debug.nodeText !== null &&
            debug.nodeText !== "" &&
            debug.domSelection === debug.nodeText &&
            debug.editorSelection === debug.nodeText &&
            debug.domWithinNode &&
            debug.editorWithinNode
          : debug.domSelection === input.expected &&
            debug.editorSelection === input.expected &&
            debug.domWithinNode &&
            debug.editorWithinNode;
      if (held) return;
      await input.page.waitForTimeout(EDITOR_SELECTION_POLL_MS);
    }
    assert.ok(
      Date.now() < deadline,
      `the editor holds the selection ${JSON.stringify(input.expected ?? "the whole block text")} of ${input.nodeId}: ${JSON.stringify(debug)}`,
    );
  }
};

export const typeBurst = async (page: Page, text: string, minDelayMs: number, maxDelayMs: number): Promise<void> => {
  for (const character of text) {
    await page.keyboard.type(character);
    const delay = minDelayMs + Math.floor(Math.random() * (maxDelayMs - minDelayMs + 1));
    await page.waitForTimeout(delay);
  }
};

export const watchConflicts = async (page: Page): Promise<void> => {
  await page.evaluate(() => {
    const host = globalThis as unknown as {
      __c1aConflictSeen?: number;
      MutationObserver: typeof MutationObserver;
      document: BrowserDocument;
    };
    host.__c1aConflictSeen = 0;
    const mark = (): void => {
      if (host.document.querySelector(".doc-conflict-bar") !== null) host.__c1aConflictSeen = 1;
    };
    mark();
    new host.MutationObserver(mark).observe(host.document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  });
};

export const conflictSeen = (page: Page): Promise<number> =>
  page.evaluate(() => {
    const host = globalThis as unknown as { __c1aConflictSeen?: number };
    return host.__c1aConflictSeen ?? 0;
  });

export type Harness = {
  apiUrl: string;
  uiUrl: string;
  database: Database;
  stop: () => Promise<void>;
};

export const startHarness = async (): Promise<Harness> => {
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
  const databaseRef: { current: Database | null } = { current: null };
  let server: ReturnType<typeof serve> | null = null;
  let collab: CollabServer | null = null;
  let rooms: Rooms | null = null;
  let vite: ChildProcess | null = null;
  let admin: Pool | null = null;
  let databaseName = "";
  const rawUrl = new URL(DATABASE_URL);
  admin = new Pool({ connectionString: DATABASE_URL, max: 1, connectionTimeoutMillis: 5000 });
  databaseName = `artiflow_c1a_browser_${randomUUID().replaceAll("-", "")}`;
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
    const viteBin = `${ROOT}node_modules/vite/bin/vite.js`;
    vite = spawn(
      "node",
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
    await waitForVite(vite, `${uiUrl}/`);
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

export type LiveGenerationView = {
  status?: string;
  reservations?: { id: string; label?: string; state: string }[];
  currentIntent?: unknown;
};

export async function waitLiveReservationState(
  apiUrl: string,
  cookie: string,
  artifactId: string,
  reservationId: string,
  expected: string,
  timeout = 25_000,
): Promise<LiveGenerationView> {
  const deadline = Date.now() + timeout;
  let last: unknown = null;
  while (Date.now() < deadline) {
    const response = await fetch(`${apiUrl}/api/artifacts/${artifactId}/generation/live?tab=main`, {
      headers: { cookie },
      signal: AbortSignal.timeout(10_000),
    });
    if (response.status === 200) {
      const live = (await response.json()) as { generation?: LiveGenerationView };
      const row = live.generation?.reservations?.find((entry) => entry.id === reservationId);
      last = { status: live.generation?.status, state: row?.state };
      if (row?.state === expected) return live.generation ?? {};
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`reservation ${reservationId} never reached ${expected}: ${JSON.stringify(last)}`);
}

export function draftBlockTextOf(state: DocState, nodeId: string): string | null {
  const node = state.doc.content.find((entry) => (entry.attrs as { nodeId?: string } | undefined)?.nodeId === nodeId);
  if (node === undefined) return null;
  const loose = node as unknown as { attrs?: { source?: string }; content?: unknown[] };
  if (typeof loose.attrs?.source === "string") return loose.attrs.source;
  if (!Array.isArray(loose.content)) return "";
  return loose.content
    .map((child) => {
      const record = child as { type?: string; text?: string; content?: unknown[] };
      if (record.type === "text") return record.text ?? "";
      if (Array.isArray(record.content)) {
        return record.content
          .map((inner) => {
            const innerRecord = inner as { type?: string; text?: string };
            return innerRecord.type === "text" ? (innerRecord.text ?? "") : "";
          })
          .join("");
      }
      return "";
    })
    .join("");
}

export async function waitDraftBlockText(
  database: Database,
  artifactId: string,
  nodeId: string,
  expected: string,
  timeout = 20_000,
): Promise<{ seq: number; state: DocState }> {
  const deadline = Date.now() + timeout;
  let last: unknown = null;
  while (Date.now() < deadline) {
    const row = await draftState(database, artifactId);
    const text = draftBlockTextOf(row.state, nodeId);
    last = text;
    if (text === expected) return row;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`draft block ${nodeId} never became ${JSON.stringify(expected)}: ${JSON.stringify(last)}`);
}

export async function reservationBadgeCenter(page: Page, reservationId: string): Promise<{ x: number; y: number }> {
  const badge = page.locator(`.doc-editor-content [data-node-id="${reservationId}"] .doc-reservation-badge`);
  await badge.waitFor({ state: "visible", timeout: 20_000 });
  await badge.scrollIntoViewIfNeeded();
  const box = await badge.boundingBox();
  assert.ok(box !== null, `reservation ${reservationId} badge has a box`);
  return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
}

export async function waitReservationPendingBadge(
  page: Page,
  reservationId: string,
  label: string,
  timeout = 20_000,
): Promise<void> {
  try {
    await page.waitForFunction(
      ({ id, text }) => {
        const node = document.querySelector(`.doc-editor-content [data-node-id="${id}"]`);
        const inner = node?.innerText ?? "";
        return (
          node?.getAttribute("data-reservation-state") === "pending" &&
          node?.getAttribute("data-reservation-id") === id &&
          inner.includes(text) &&
          inner.includes("[!pending]") === false
        );
      },
      { id: reservationId, text: `Planned: ${label}` },
      { timeout },
    );
  } catch (error) {
    const state = await page.evaluate((id) => {
      const node = document.querySelector(`.doc-editor-content [data-node-id="${id}"]`);
      return {
        editor: document.querySelector(".doc-editor-content")?.innerText ?? "",
        nodeState: node?.getAttribute("data-reservation-state") ?? null,
        nodeText: node?.innerText ?? null,
        save: document.querySelector('[data-testid="doc-save"]')?.textContent ?? null,
        active: document.activeElement?.getAttribute("class") ?? null,
      };
    }, reservationId);
    throw new Error(
      `reservation ${reservationId} pending badge not restored (${label}): ${JSON.stringify(state)} ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export const openLibrarySession = async (input: {
  browser: Browser;
  origin: string;
  cookie: string;
  viewport?: { width: number; height: number };
  touch?: boolean;
  minimumRows: number;
}): Promise<{ context: BrowserContext; page: Page }> => {
  const context = await input.browser.newContext({
    viewport: input.viewport ?? { width: 900, height: 700 },
    ...(input.touch === true ? { hasTouch: true, isMobile: true } : {}),
  });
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
  await page.goto(`${input.origin}/`, { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: "Library" }).waitFor({ timeout: 20_000 });
  await page.waitForFunction(
    (minimum) => document.querySelectorAll('[role="row"]').length >= minimum,
    input.minimumRows,
    { timeout: 20_000 },
  );
  return { context, page };
};
