import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { runInNewContext, Script } from "node:vm";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { ARTIFACT_VIEWER_RESOURCE_URI, createArtifactTools } from "../apps/api/src/mcp/artifact-tools.ts";
import { createMcpBackend } from "../apps/api/src/mcp/backend.ts";
import type { Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import { MCP_SERVER_INFO } from "../apps/api/src/mcp/mount.ts";
import { WRAPPER_CSP } from "../apps/api/src/viewer/html.ts";
import {
  mcpAppsViewerHtml,
  SCENE_DOCUMENT_CSP,
  VIEWER_DOCUMENT_CSP,
  viewerImageOrigin,
} from "@artiflow/mcp-apps/viewer";
import { markdownViewerPage, renderMarkdownFragment } from "../apps/api/src/viewer/views/markdown.ts";
import { jsonPayloadOf } from "./mcp-reply.ts";
import { plainScriptBodies, scriptTags } from "./helpers/html-scan.ts";

const noopDb = {} as never;
const noopDatabase = { db: noopDb } as unknown as Database;
const noopStorage = {} as never;
const INSTANCE_ORIGIN = "https://artifacts.example.com";

type ToolCall = (name: string, args: Record<string, unknown>) => ReturnType<Client["callTool"]>;

const connect = async (
  claims = { userId: "user-1", scopes: ["artifacts:write"] },
  backend: Parameters<typeof createArtifactTools>[0]["backend"] = createMcpBackend(
    noopDatabase as never,
    noopStorage as never,
  ),
  publicOrigin = INSTANCE_ORIGIN,
): Promise<{
  tools: Awaited<ReturnType<Client["listTools"]>>["tools"];
  callTool: ToolCall;
  readResource: (uri: string) => ReturnType<Client["readResource"]>;
  server: McpServer;
}> => {
  const server = createArtifactTools({ backend, publicOrigin })(claims);
  const client = new Client({ name: "mcp-apps-viewer-test", version: "0.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(clientTransport), client.connect(serverTransport)]);
  return {
    tools: (await client.listTools()).tools,
    callTool: (name, args) => client.callTool({ name, arguments: args }),
    readResource: (uri: string) => client.readResource({ uri }),
    server,
  };
};

test("artifact_commit and artifact_write declare the MCP Apps viewer resource in tools/list", async () => {
  const { tools } = await connect();
  for (const name of ["artifact_commit", "artifact_write"]) {
    const tool = tools.find((candidate) => candidate.name === name);
    assert.ok(tool, `${name} is advertised`);
    const meta = (tool as { _meta?: { ui?: { resourceUri?: string } } })._meta as Record<string, unknown>;
    assert.equal((meta?.ui as { resourceUri?: string })?.resourceUri, ARTIFACT_VIEWER_RESOURCE_URI);
    assert.equal(
      meta?.["ui/resourceUri"],
      ARTIFACT_VIEWER_RESOURCE_URI,
      "claude-ai-mcp#71: the legacy flat key rides along for hosts that ignore the nested form",
    );
  }
  assert.match(ARTIFACT_VIEWER_RESOURCE_URI, /^ui:\/\//, "UI resources use the ui:// scheme");
});

test("artifact_commit declares an output schema so hosts receive structuredContent", async () => {
  const { tools } = await connect();
  const commit = tools.find((tool) => tool.name === "artifact_commit") as { outputSchema?: Record<string, unknown> };
  assert.ok(commit, "artifact_commit is advertised");
  const properties = (commit.outputSchema ?? {}) as { properties?: Record<string, unknown> };
  assert.ok(properties.properties?.artifactId, "the viewer reads the artifact id from structuredContent");
  assert.ok(properties.properties?.revisionId);
});

test("text-only tools stay text-only: artifact_get carries no UI binding", async () => {
  const { tools } = await connect();
  const get = tools.find((tool) => tool.name === "artifact_get");
  assert.ok(get, "artifact_get is advertised");
  assert.equal((get as { _meta?: { ui?: unknown } })._meta?.ui, undefined);
});

test("resources/read serves the viewer as an mcp-app HTML document", async () => {
  const { readResource } = await connect();
  const result = await readResource(ARTIFACT_VIEWER_RESOURCE_URI);
  const content = result.contents[0];
  assert.ok(content, "the viewer resource has content");
  assert.equal(content.uri, ARTIFACT_VIEWER_RESOURCE_URI);
  assert.equal(content.mimeType, "text/html;profile=mcp-app");
  const html = (content as { text?: string }).text ?? "";
  assert.match(html, /^<!DOCTYPE html>/, "the viewer is a complete HTML5 document");
  assert.ok(html.length > 0);
  const meta = (content as { _meta?: { ui?: { csp?: { connectDomains?: string[]; frameDomains?: string[] } } } })._meta
    ?.ui;
  assert.deepEqual(meta?.csp?.connectDomains ?? [], [], "the viewer fetches data only through the host tool proxy");
  assert.ok((meta?.csp?.frameDomains ?? []).length > 0, "nested artifact iframes need an explicit frame domain");
});

test("only the twenty-one read tools declare readOnlyHint", async () => {
  const { tools } = await connect();
  const readOnly = tools
    .filter((tool) => (tool as { annotations?: { readOnlyHint?: boolean } }).annotations?.readOnlyHint === true)
    .map((tool) => tool.name)
    .sort();
  assert.deepEqual(readOnly, [
    "artifact_generation_get",
    "artifact_get",
    "artifact_get_markdown",
    "artifact_get_scene",
    "artifact_list_comments",
    "artifact_list_notifications",
    "artifact_resolve_link",
    "document_diff",
    "document_export",
    "document_outline",
    "document_query",
    "document_read",
    "document_suggestions",
    "document_tabs",
    "document_v2_history",
    "document_v2_read",
    "document_v2_suggestions",
    "howto",
    "scene_outline",
    "scene_read",
    "scene_system",
  ]);
  const others = tools.filter((tool) => !readOnly.includes(tool.name)).map((tool) => tool.name);
  assert.equal(others.length, 29, "the registry holds fifty tools: twenty-one reads and twenty-nine writers");
  assert.ok(others.includes("asset_upload"), "the asset upload writes, so it is one of the twenty-seven");
  assert.ok(others.includes("scene_apply"), "scene_apply writes, so it is one of the twenty-seven");
  assert.ok(others.includes("document_suggest"), "a proposal writes, so it is one of the twenty-seven");
  assert.ok(others.includes("document_decide"), "a decision writes, so it is one of the twenty-seven");
  assert.ok(others.includes("document_v2_apply"), "the Docs v2 apply writes, so it is one of the twenty-nine");
  assert.ok(others.includes("document_v2_suggest"), "a Docs v2 suggestion writes, so it is one of the twenty-nine");
  assert.ok(others.includes("document_v2_decide"), "a Docs v2 decision writes, so it is one of the twenty-nine");
  assert.ok(
    others.includes("document_v2_version_create"),
    "saving a named Docs v2 version writes, so it is one of the twenty-seven",
  );
  assert.ok(
    others.includes("document_v2_restore"),
    "restoring a Docs v2 version writes, so it is one of the twenty-seven",
  );
  assert.ok(others.includes("document_tab_delete"), "deleting a tab writes, so it is one of the twenty-four");
  assert.ok(others.includes("artifact_generation_start"), "starting a session writes, so it is one of the twenty-four");
  assert.ok(
    others.includes("artifact_generation_update"),
    "updating a session writes, so it is one of the twenty-four",
  );
  assert.ok(others.includes("artifact_edit_announce"), "announcing an edit writes, so it is one of the twenty-four");
  for (const name of others)
    assert.equal(
      (tools.find((tool) => tool.name === name) as { annotations?: Record<string, unknown> }).annotations,
      undefined,
      `${name} writes, so it carries no annotations`,
    );
});

test("MCP_SERVER_INFO stays the server identity for every mount", async () => {
  assert.equal(MCP_SERVER_INFO.name, "artiflow");
});

type ViewerElement = {
  textContent: string;
  className: string;
  hidden: boolean;
  src?: string;
  onclick?: (() => void) | null;
  innerHTML?: string;
};
type ViewerBlob = { type: string; body: string };
type Viewer = {
  status: ViewerElement;
  statusIcon: ViewerElement;
  title: ViewerElement;
  titleText: ViewerElement;
  titleIcon: ViewerElement;
  version: ViewerElement;
  open: ViewerElement;
  text: ViewerElement;
  frame: ViewerElement;
  blobs: ViewerBlob[];
  revocations: string[];
  posted: { id?: number | string; method?: string; params?: Record<string, unknown> }[];
  windowOpens: unknown[][];
  tick: (ms: number) => Promise<void>;
  send: (data: unknown, source?: unknown) => void;
  deliver: (payload: Record<string, unknown>) => Promise<void>;
};

const openViewer = (html: string, options: { windowOpenResult?: unknown } = {}): Viewer => {
  const script = plainScriptBodies(html)[0];
  assert.ok(script, "the viewer ships its logic in one inline script");
  const status: ViewerElement = { textContent: "", className: "", hidden: false };
  const statusIcon: ViewerElement = { textContent: "", className: "", hidden: true };
  const title: ViewerElement = { textContent: "", className: "", hidden: true };
  const titleText: ViewerElement = { textContent: "", className: "", hidden: true };
  const titleIcon: ViewerElement = { textContent: "", className: "", hidden: true, innerHTML: "" };
  const version: ViewerElement = { textContent: "", className: "", hidden: true };
  const open: ViewerElement = { textContent: "", className: "", hidden: true };
  const text: ViewerElement = { textContent: "", className: "", hidden: true };
  const frame: ViewerElement = { textContent: "", className: "", hidden: true, src: "" };
  const elements: Record<string, ViewerElement> = {
    status,
    "status-icon": statusIcon,
    title,
    "title-text": titleText,
    "title-icon": titleIcon,
    version,
    "open-link": open,
    text,
    frame,
  };
  const blobs: ViewerBlob[] = [];
  const revocations: string[] = [];
  const posted: { id?: number | string; method?: string; params?: Record<string, unknown> }[] = [];
  const windowOpens: unknown[][] = [];
  const parent = {
    postMessage: (message: { id?: number | string; method?: string; params?: Record<string, unknown> }) =>
      posted.push(message),
  };
  const windowOpenResult = "windowOpenResult" in options ? options.windowOpenResult : {};
  let now = 0;
  let timerSeq = 0;
  const timers: { id: number; at: number; fn: () => void }[] = [];
  const setTimeout = (fn: () => void, ms: number): number => {
    const id = ++timerSeq;
    timers.push({ id, at: now + ms, fn });
    return id;
  };
  const clearTimeout = (id: number): void => {
    const index = timers.findIndex((timer) => timer.id === id);
    if (index >= 0) timers.splice(index, 1);
  };
  const tick = async (ms: number): Promise<void> => {
    now += ms;
    for (const timer of timers.filter((timer) => timer.at <= now)) {
      clearTimeout(timer.id);
      timer.fn();
    }
    await new Promise((resolve) => setImmediate(resolve));
  };
  let onMessage: ((event: { data: unknown; source?: unknown }) => void) | undefined;
  runInNewContext(script, {
    document: { getElementById: (id: string) => elements[id] },
    window: {
      parent,
      open: (...args: unknown[]) => {
        windowOpens.push(args);
        return windowOpenResult;
      },
      addEventListener: (type: string, handler: (event: { data: unknown; source?: unknown }) => void) => {
        if (type === "message") onMessage = handler;
      },
    },
    setTimeout,
    clearTimeout,
    atob: (value: string) => Buffer.from(value, "base64").toString("latin1"),
    TextDecoder,
    URL: {
      createObjectURL: (blob: ViewerBlob) => {
        blobs.push(blob);
        return `blob:viewer/${blobs.length}`;
      },
      revokeObjectURL: (url: string) => {
        revocations.push(url);
      },
    },
    Blob: class {
      readonly type: string;
      readonly body: string;
      constructor(parts: string[], options?: { type?: string }) {
        this.type = options?.type ?? "";
        this.body = parts.join("");
      }
    },
  });
  const send = (data: unknown, source: unknown = parent): void => {
    assert.ok(onMessage, "the viewer subscribes to host messages");
    onMessage({ data, source });
  };
  const deliver = async (payload: Record<string, unknown>): Promise<void> => {
    send({
      jsonrpc: "2.0",
      method: "ui/notifications/tool-result",
      params: { structuredContent: { artifactId: "artifact-1" } },
    });
    const call = posted.find((message) => message.method === "tools/call");
    assert.ok(call?.id !== undefined, "the viewer asks the host proxy for artifact_get");
    send({ jsonrpc: "2.0", id: call.id, result: { structuredContent: payload } });
    await new Promise((resolve) => setImmediate(resolve));
  };
  return {
    status,
    statusIcon,
    title,
    titleText,
    titleIcon,
    version,
    open,
    text,
    frame,
    blobs,
    revocations,
    posted,
    windowOpens,
    tick,
    send,
    deliver,
  };
};

test("a tool result with a canonical url asks the host to open it and keeps the preview", async () => {
  const viewer = openViewer(await viewerHtml());
  const url = "https://artifacts.example.com/artifact/artifact-1";
  const result = {
    jsonrpc: "2.0",
    method: "ui/notifications/tool-result",
    params: { structuredContent: { artifactId: "artifact-1", url } },
  };
  viewer.send(result);
  const opened = viewer.posted.find((message) => message.method === "ui/open-link");
  assert.ok(opened, "the viewer requests the host open the canonical artifact URL");
  assert.notEqual(opened.id, undefined);
  assert.deepEqual(JSON.parse(JSON.stringify(opened.params)), { url });
  assert.equal(viewer.open.hidden, false, "the manual fallback stays available");
  viewer.send({ jsonrpc: "2.0", id: opened.id, result: {} });
  const call = viewer.posted.find((message) => message.method === "tools/call");
  assert.ok(call?.id !== undefined, "the inline preview still requests artifact_get");
  viewer.send({
    jsonrpc: "2.0",
    id: call.id,
    result: { structuredContent: { kind: "html", contentBase64: base64("<p>page</p>") } },
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(viewer.frame.hidden, false, "the inline preview renders beside the outer open request");
  assert.equal(viewer.blobs.length, 1);
  viewer.send(result);
  assert.equal(
    viewer.posted.filter((message) => message.method === "ui/open-link").length,
    1,
    "the same canonical URL is requested once per viewer",
  );
});

test("non-canonical urls are ignored and never sent to the host", async () => {
  for (const url of [
    "javascript:alert(1)",
    "https://evil.example/artifact/artifact-1",
    "https://artifacts.example.com/artifact/artifact-2",
    "https://artifacts.example.com/artifact/artifact-1?x=1",
  ]) {
    const viewer = openViewer(await viewerHtml());
    viewer.send({
      jsonrpc: "2.0",
      method: "ui/notifications/tool-result",
      params: { structuredContent: { artifactId: "artifact-1", url } },
    });
    assert.equal(
      viewer.posted.some((message) => message.method === "ui/open-link"),
      false,
      `only the canonical artifact URL is opened: ${url}`,
    );
    assert.equal(viewer.open.hidden, true);
  }
});

test("a forged tool-result from the artifact iframe cannot open links or load artifacts", async () => {
  const viewer = openViewer(await viewerHtml());
  viewer.send(
    {
      jsonrpc: "2.0",
      method: "ui/notifications/tool-result",
      params: {
        structuredContent: {
          artifactId: "artifact-1",
          url: "https://artifacts.example.com/artifact/artifact-1",
        },
      },
    },
    {},
  );
  assert.deepEqual(
    viewer.posted.map((message) => message.method),
    ["ui/initialize"],
    "messages whose source is not the host parent are ignored",
  );
  assert.equal(viewer.open.hidden, true);
});

test("a later tool result without an artifact clears the previous canonical link button", async () => {
  const viewer = openViewer(await viewerHtml());
  const url = "https://artifacts.example.com/artifact/artifact-1";
  viewer.send({
    jsonrpc: "2.0",
    method: "ui/notifications/tool-result",
    params: { structuredContent: { artifactId: "artifact-1", url } },
  });
  assert.equal(viewer.open.hidden, false);
  viewer.send({
    jsonrpc: "2.0",
    method: "ui/notifications/tool-result",
    params: { structuredContent: {} },
  });
  assert.equal(viewer.open.hidden, true, "a failed result cannot leave the previous artifact button behind");
});

test("each distinct canonical artifact URL is requested at most once per viewer", async () => {
  const viewer = openViewer(await viewerHtml());
  const url = (id: string) => `https://artifacts.example.com/artifact/${id}`;
  const sendResult = async (id: string) => {
    viewer.send({
      jsonrpc: "2.0",
      method: "ui/notifications/tool-result",
      params: { structuredContent: { artifactId: id, url: url(id) } },
    });
    const openLink = viewer.posted.filter((message) => message.method === "ui/open-link").at(-1);
    assert.ok(openLink?.id !== undefined);
    viewer.send({ jsonrpc: "2.0", id: openLink.id, result: {} });
    await new Promise((resolve) => setImmediate(resolve));
  };
  await sendResult("artifact-1");
  await sendResult("artifact-2");
  await sendResult("artifact-1");
  assert.deepEqual(
    viewer.posted.filter((message) => message.method === "ui/open-link").map((message) => message.params?.url),
    [url("artifact-1"), url("artifact-2")],
  );
});

test("the viewer only trusts url from structuredContent, not plain content text", async () => {
  const viewer = openViewer(await viewerHtml());
  viewer.send({
    jsonrpc: "2.0",
    method: "ui/notifications/tool-result",
    params: {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            artifactId: "artifact-1",
            url: "https://artifacts.example.com/artifact/artifact-1",
          }),
        },
      ],
    },
  });
  assert.equal(
    viewer.posted.some((message) => message.method === "ui/open-link"),
    false,
  );
  assert.equal(viewer.open.hidden, true);
});

test("a host rejection or timeout of ui/open-link falls back to window.open", async () => {
  const rejected = openViewer(await viewerHtml());
  const url = "https://artifacts.example.com/artifact/artifact-1";
  rejected.send({
    jsonrpc: "2.0",
    method: "ui/notifications/tool-result",
    params: { structuredContent: { artifactId: "artifact-1", url } },
  });
  const opening = rejected.posted.find((message) => message.method === "ui/open-link");
  assert.ok(opening?.id !== undefined);
  rejected.send({ jsonrpc: "2.0", id: opening.id, result: { isError: true } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(rejected.windowOpens.length, 1);
  assert.equal(rejected.windowOpens[0]?.[0], url);

  const timedOut = openViewer(await viewerHtml());
  timedOut.send({
    jsonrpc: "2.0",
    method: "ui/notifications/tool-result",
    params: { structuredContent: { artifactId: "artifact-1", url } },
  });
  await timedOut.tick(3000);
  assert.equal(timedOut.windowOpens.length, 1);
  assert.equal(timedOut.windowOpens[0]?.[0], url);
});

test("the fallback button opens the browser directly, and asks the host when popups are blocked", async () => {
  const url = "https://artifacts.example.com/artifact/artifact-1";
  const direct = openViewer(await viewerHtml());
  direct.send({
    jsonrpc: "2.0",
    method: "ui/notifications/tool-result",
    params: { structuredContent: { artifactId: "artifact-1", url } },
  });
  const opening = direct.posted.find((message) => message.method === "ui/open-link");
  assert.ok(opening?.id !== undefined);
  direct.send({ jsonrpc: "2.0", id: opening.id, result: {} });
  direct.windowOpens.length = 0;
  direct.open.onclick?.();
  assert.equal(direct.windowOpens.length, 1);
  assert.equal(direct.windowOpens[0]?.[0], url);
  assert.equal(
    direct.posted.filter((message) => message.method === "ui/open-link").length,
    1,
    "a successful direct open does not also ask the host",
  );

  const blocked = openViewer(await viewerHtml(), { windowOpenResult: null });
  blocked.send({
    jsonrpc: "2.0",
    method: "ui/notifications/tool-result",
    params: { structuredContent: { artifactId: "artifact-1", url } },
  });
  const first = blocked.posted.find((message) => message.method === "ui/open-link");
  assert.ok(first?.id !== undefined);
  blocked.send({ jsonrpc: "2.0", id: first.id, result: {} });
  blocked.open.onclick?.();
  assert.equal(
    blocked.posted.filter((message) => message.method === "ui/open-link").length,
    2,
    "a blocked direct popup falls back to the host bridge",
  );
});

test("the viewer script never touches shared or global storage", async () => {
  const script = plainScriptBodies(await viewerHtml())[0];
  assert.ok(script, "the viewer ships its logic in one inline script");
  for (const forbidden of [
    "localStorage",
    "sessionStorage",
    "window.top",
    "globalThis",
    "indexedDB",
    "document.cookie",
  ]) {
    assert.ok(!script.includes(forbidden), `the viewer must not use ${forbidden}`);
  }
});

test("a hung host request times out and its late reply is ignored", async () => {
  const viewer = openViewer(await viewerHtml());
  viewer.send({
    jsonrpc: "2.0",
    method: "ui/notifications/tool-result",
    params: { structuredContent: { artifactId: "artifact-1" } },
  });
  await viewer.tick(180000);
  assert.equal(viewer.status.className, "error", "the timeout becomes an error state");
  assert.match(viewer.status.textContent, /did not answer within 180000 ms/);
  assert.match(
    viewer.status.textContent,
    /\/artifact\/artifact-1/,
    "the error names the canonical private path of the known artifact",
  );
  const frozen = viewer.status.textContent;
  const call = viewer.posted.find((message) => message.method === "tools/call");
  assert.ok(call?.id !== undefined);
  viewer.send({
    jsonrpc: "2.0",
    id: call.id,
    result: { structuredContent: { kind: "html", contentBase64: base64("<p>late</p>") } },
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(viewer.status.textContent, frozen, "the late reply does not overwrite the error state");
  assert.deepEqual(viewer.blobs, [], "the late reply never renders");
});

test("a new tool result tears down the previous load and stale replies cannot render", async () => {
  const viewer = openViewer(await viewerHtml());
  const page1 = "<p>first</p>";
  const page2 = "<p>second</p>";
  viewer.send({
    jsonrpc: "2.0",
    method: "ui/notifications/tool-result",
    params: { structuredContent: { artifactId: "artifact-1" } },
  });
  const first = viewer.posted.at(-1);
  assert.ok(first?.id !== undefined);
  viewer.send({
    jsonrpc: "2.0",
    method: "ui/notifications/tool-result",
    params: { structuredContent: { artifactId: "artifact-2" } },
  });
  const second = viewer.posted.at(-1);
  assert.ok(second?.id !== undefined, "a distinct request is sent for the new artifact");
  assert.notEqual(second.id, first.id);
  viewer.send({
    jsonrpc: "2.0",
    id: second.id,
    result: { structuredContent: { kind: "html", contentBase64: base64(page2) } },
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(viewer.frame.hidden, false);
  assert.equal(viewer.blobs.length, 1);
  assert.equal(viewer.blobs[0]!.body.includes(page2), true, "only the newer artifact renders");
  viewer.send({
    jsonrpc: "2.0",
    id: first.id,
    result: { structuredContent: { kind: "html", contentBase64: base64(page1) } },
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(viewer.blobs.length, 1, "the stale first reply never creates a document");
  assert.equal(viewer.blobs[0]!.body.includes(page1), false);
  assert.equal(viewer.text.textContent, "", "the stale reply never lands in the text path either");
});

test("loading a different artifact revokes the previous blob document", async () => {
  const viewer = openViewer(await viewerHtml());
  await viewer.deliver({ kind: "html", contentBase64: base64("<p>first</p>") });
  const firstUrl = String(viewer.frame.src);
  assert.match(firstUrl, /^blob:viewer\//);
  assert.deepEqual(viewer.revocations, [], "nothing is revoked while the artifact is current");
  viewer.send({
    jsonrpc: "2.0",
    method: "ui/notifications/tool-result",
    params: { structuredContent: { artifactId: "artifact-2" } },
  });
  assert.deepEqual(viewer.revocations, [firstUrl], "the previous document is revoked on identity switch");
  assert.equal(viewer.frame.hidden, true, "the previous frame is reset until the new load answers");
  await viewer.tick(180000);
  assert.equal(viewer.status.className, "error");
  assert.match(
    viewer.status.textContent,
    /\/artifact\/artifact-2/,
    "the error names the new artifact, not the old one",
  );
});

test("two viewer instances keep independent state", async () => {
  const failed = openViewer(await viewerHtml());
  failed.send({
    jsonrpc: "2.0",
    method: "ui/notifications/tool-result",
    params: { structuredContent: { artifactId: "artifact-1" } },
  });
  await failed.tick(180000);
  assert.equal(failed.status.className, "error");
  const working = openViewer(await viewerHtml());
  await working.deliver({ kind: "html", contentBase64: base64("<p>other pane</p>") });
  assert.equal(working.status.className, "", "the other instance renders normally");
  assert.equal(working.frame.hidden, false);
  assert.equal(failed.status.className, "error", "the failed instance keeps its own state");
});

test("an error result names the known artifact's canonical private path", async () => {
  for (const { message, result } of [
    { message: /could not be read/, result: { isError: true, content: [{ type: "text", text: "denied" }] } },
    { message: /response was empty/, result: { content: [{ type: "text", text: "not json" }] } },
    { message: /no readable content/, result: { structuredContent: { kind: "html" } } },
  ]) {
    const viewer = openViewer(await viewerHtml());
    viewer.send({
      jsonrpc: "2.0",
      method: "ui/notifications/tool-result",
      params: { structuredContent: { artifactId: "artifact-1" } },
    });
    const call = viewer.posted.find((message) => message.method === "tools/call");
    assert.ok(call?.id !== undefined, "the viewer asks the host proxy for artifact_get");
    viewer.send({ jsonrpc: "2.0", id: call.id, result });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(viewer.status.className, "error");
    assert.match(viewer.status.textContent, message);
    assert.match(viewer.status.textContent, /\/artifact\/artifact-1/);
    assert.ok(!viewer.status.textContent.includes("http"), "no absolute origin is invented");
    assert.deepEqual(viewer.blobs, [], "errors never render a frame");
  }
});

test("the viewer fetches the pinned revision and skips identical bytes on a re-pin", async () => {
  const viewer = openViewer(await viewerHtml());
  const page = "<p>page</p>";
  const sha = digest(new TextEncoder().encode(page));
  viewer.send({
    jsonrpc: "2.0",
    method: "ui/notifications/tool-result",
    params: { structuredContent: { artifactId: "artifact-1", revisionId: "rev-7", sha256: sha } },
  });
  const first = viewer.posted.find((message) => message.method === "tools/call");
  assert.ok(first?.id !== undefined);
  const args = JSON.parse(
    JSON.stringify((first as unknown as { params?: { arguments?: Record<string, unknown> } }).params?.arguments),
  );
  assert.deepEqual(args, { artifactId: "artifact-1", revisionId: "rev-7" }, "the fetch targets the pinned revision");
  viewer.send({
    jsonrpc: "2.0",
    id: first.id,
    result: { structuredContent: { kind: "html", sha256: sha, contentBase64: base64(page) } },
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(viewer.frame.hidden, false);
  const callsAfterRender = viewer.posted.filter((message) => message.method === "tools/call").length;
  viewer.send({
    jsonrpc: "2.0",
    method: "ui/notifications/tool-result",
    params: { structuredContent: { artifactId: "artifact-1", revisionId: "rev-8", sha256: sha } },
  });
  assert.equal(
    viewer.posted.filter((message) => message.method === "tools/call").length,
    callsAfterRender,
    "identical bytes on a newer revision skip the refetch",
  );
  assert.equal(viewer.frame.hidden, false, "the rendered bytes stay on screen");
  assert.deepEqual(viewer.blobs.length, 1, "no second document is created");
});

test("a tool result with changed bytes reloads the new pinned revision", async () => {
  const viewer = openViewer(await viewerHtml());
  const page1 = "<p>one</p>";
  const page2 = "<p>two</p>";
  const sha1 = digest(new TextEncoder().encode(page1));
  const sha2 = digest(new TextEncoder().encode(page2));
  viewer.send({
    jsonrpc: "2.0",
    method: "ui/notifications/tool-result",
    params: { structuredContent: { artifactId: "artifact-1", revisionId: "rev-1", sha256: sha1 } },
  });
  const first = viewer.posted.find((message) => message.method === "tools/call");
  assert.ok(first?.id !== undefined);
  viewer.send({
    jsonrpc: "2.0",
    id: first.id,
    result: { structuredContent: { kind: "html", sha256: sha1, contentBase64: base64(page1) } },
  });
  await new Promise((resolve) => setImmediate(resolve));
  viewer.send({
    jsonrpc: "2.0",
    method: "ui/notifications/tool-result",
    params: { structuredContent: { artifactId: "artifact-1", revisionId: "rev-2", sha256: sha2 } },
  });
  const calls = artifactReadCalls(viewer);
  assert.equal(calls.length, 2, "changed bytes trigger a reload");
  const second = calls[1] as unknown as { id?: number; params?: { arguments?: Record<string, unknown> } };
  assert.deepEqual(JSON.parse(JSON.stringify(second.params?.arguments)), {
    artifactId: "artifact-1",
    revisionId: "rev-2",
  });
  viewer.send({
    jsonrpc: "2.0",
    id: second.id,
    result: { structuredContent: { kind: "html", sha256: sha2, contentBase64: base64(page2) } },
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(viewer.blobs.length, 2);
  assert.equal(viewer.blobs[1]!.body.includes(page2), true, "the new bytes render");
  assert.deepEqual(viewer.revocations, [`blob:viewer/1`], "the superseded document is revoked");
});

test("a tool result with only the artifact id still loads the current revision", async () => {
  const viewer = openViewer(await viewerHtml());
  viewer.send({
    jsonrpc: "2.0",
    method: "ui/notifications/tool-result",
    params: { structuredContent: { artifactId: "artifact-1" } },
  });
  const call = viewer.posted.find((message) => message.method === "tools/call");
  assert.ok(call?.id !== undefined);
  const args = JSON.parse(
    JSON.stringify((call as unknown as { params?: { arguments?: Record<string, unknown> } }).params?.arguments),
  );
  assert.deepEqual(args, { artifactId: "artifact-1" }, "no invented revision pin without a revisionId");
  viewer.send({
    jsonrpc: "2.0",
    id: call.id,
    result: { structuredContent: { kind: "html", contentBase64: base64("<p>page</p>") } },
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(viewer.frame.hidden, false);
});

let viewerDocument: string | undefined;
const viewerHtml = async (): Promise<string> => {
  if (viewerDocument === undefined) {
    const { readResource } = await connect();
    const content = (await readResource(ARTIFACT_VIEWER_RESOURCE_URI)).contents[0];
    viewerDocument = (content as { text?: string }).text ?? "";
  }
  return viewerDocument;
};
const base64 = (value: string): string => Buffer.from(value, "utf8").toString("base64");

const digest = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

test("artifact_get returns the artifact kind so the viewer routes instead of guessing", async () => {
  for (const kind of ["markdown", "html"]) {
    const bytes = new TextEncoder().encode(kind === "markdown" ? "# Notes\n" : "<p>page</p>");
    const called: string[] = [];
    const backend = {
      ...createMcpBackend(noopDatabase as never, noopStorage as never),
      selectReadRevision: async () => {
        called.push("read");
        return {
          id: "rev-1",
          revisionNumber: 1,
          storageKey: "revisions/rev-1",
          sha256: digest(bytes),
          sizeBytes: bytes.length,
          deletedAt: null,
          kind,
          title: "Notes artifact",
        };
      },
      getRevisionBytes: async () => ({ ok: true, value: { bytes, sizeBytes: bytes.length } }),
      documentVersion: async () => ({
        ok: true,
        value: { draftSeq: 1, publishedSeq: 1, revisionId: "rev-1" },
      }),
    } as unknown as Parameters<typeof createArtifactTools>[0]["backend"];
    const { callTool } = await connect({ userId: "user-1", scopes: ["artifacts:write"] }, backend);
    const result = await callTool("artifact_get", { artifactId: "artifact-1" });
    assert.equal(result.isError ?? false, false);
    assert.deepEqual(called, ["read"]);
    const payload = jsonPayloadOf(result);
    assert.equal(payload.kind, kind, "artifact_get carries the stored kind verbatim");
    const envelope = {
      artifactId: "artifact-1",
      revisionId: "rev-1",
      kind,
      sha256: digest(bytes),
      sizeBytes: bytes.length,
      contentBase64: base64(kind === "markdown" ? "# Notes\n" : "<p>page</p>"),
    };
    const documentHtml =
      kind === "markdown"
        ? markdownViewerPage(renderMarkdownFragment("# Notes\n"), "none", {
            plan: { kind: "none" },
            revisionNumber: 1,
            sha256: digest(bytes),
          }).html
        : undefined;
    assert.deepEqual(
      payload,
      kind === "markdown"
        ? {
            ...envelope,
            title: "Notes artifact",
            revisionNumber: 1,
            documentHtml,
            provenance: { external: ["contentBase64", "documentHtml"] },
            versionState: {
              content: "published",
              draftSeq: 1,
              publishedSeq: 1,
              revisionId: "rev-1",
              unpublished: false,
            },
          }
        : envelope,
      kind === "markdown"
        ? "a kind with a draft reports which version the bytes come from and renders the document"
        : "a kind with no draft keeps the legacy envelope byte for byte",
    );
    if (kind === "markdown") {
      const rendered = String((payload as Record<string, unknown>).documentHtml);
      assert.ok(rendered.includes("<h1>Notes</h1>"), "documentHtml renders the same bytes the envelope carries");
      assert.equal(rendered.includes("<header"), false, "the formatted document carries no bar");
      assert.equal(rendered.includes('id="viewer-comments"'), false, "and mounts no comments");
      assert.equal(rendered.includes("const refresh = {"), false, "and no refresh script");
    }
    if (kind === "html") assert.equal(result.structuredContent, undefined, "and no structured copy of the bytes");
  }
});

test("artifact_get reports the published revision the viewer serves even when the draft moved on", async () => {
  const bytes = new TextEncoder().encode("# Notes\n");
  const backend = {
    ...createMcpBackend(noopDatabase as never, noopStorage as never),
    selectReadRevision: async () => ({
      id: "rev-1",
      revisionNumber: 1,
      storageKey: "revisions/rev-1",
      sha256: digest(bytes),
      sizeBytes: bytes.length,
      deletedAt: null,
      kind: "markdown",
    }),
    getRevisionBytes: async () => ({ ok: true, value: { bytes, sizeBytes: bytes.length } }),
    documentVersion: async () => ({ ok: true, value: { draftSeq: 4, publishedSeq: 1, revisionId: "rev-1" } }),
  } as unknown as Parameters<typeof createArtifactTools>[0]["backend"];
  const { callTool } = await connect({ userId: "user-1", scopes: ["artifacts:write"] }, backend);
  const payload = jsonPayloadOf(await callTool("artifact_get", { artifactId: "artifact-1" }));
  assert.deepEqual(
    payload.versionState,
    { content: "published", draftSeq: 4, publishedSeq: 1, revisionId: "rev-1", unpublished: true },
    "the viewer shows the published bytes while three edits wait as a draft",
  );
});

test("a markdown artifact stays inert text when its body carries a script tag", async () => {
  const body = "# Notes\n\n<script>alert(1)</script>";
  const viewer = openViewer(await viewerHtml());
  await viewer.deliver({
    artifactId: "artifact-1",
    revisionId: "rev-1",
    sha256: digest(new TextEncoder().encode(body)),
    sizeBytes: body.length,
    contentBase64: base64(body),
    kind: "markdown",
  });
  assert.equal(viewer.text.hidden, false, "markdown bodies render as inert text");
  assert.equal(viewer.text.textContent, body, "the script tag is shown as characters, never parsed");
  assert.equal(viewer.frame.hidden, true, "markdown never reaches the HTML path");
  assert.deepEqual(viewer.blobs, [], "no blob document is created for markdown");
});

test("a payload without a kind, or with an unexpected kind, fails closed to inert text", async () => {
  for (const kind of [undefined, "template", "", "HTML"]) {
    const viewer = openViewer(await viewerHtml());
    const payload: Record<string, unknown> = {
      artifactId: "artifact-1",
      revisionId: "rev-1",
      sha256: digest(new TextEncoder().encode("<p>hi</p>")),
      sizeBytes: 9,
      contentBase64: base64("<p>hi</p>"),
      ...(kind === undefined ? {} : { kind }),
    };
    await viewer.deliver(payload);
    assert.equal(viewer.frame.hidden, true, `kind ${JSON.stringify(kind)} must not render a frame`);
    assert.deepEqual(viewer.blobs, [], `kind ${JSON.stringify(kind)} must not create a blob document`);
    assert.equal(viewer.text.hidden, false, `kind ${JSON.stringify(kind)} shows the inert text`);
    assert.equal(viewer.text.textContent, "<p>hi</p>");
  }
});

test("an html artifact renders in the frame and its blob document carries the dashboard CSP", async () => {
  const page = "<html><body><p>page</p></body></html>";
  const viewer = openViewer(await viewerHtml());
  await viewer.deliver({
    artifactId: "artifact-1",
    revisionId: "rev-1",
    sha256: digest(new TextEncoder().encode(page)),
    sizeBytes: page.length,
    contentBase64: base64(page),
    kind: "html",
  });
  assert.equal(viewer.frame.hidden, false, "an explicit html kind renders in the nested frame");
  assert.equal(viewer.text.hidden, true, "the text element is hidden for a rendered frame");
  assert.match(String(viewer.frame.src), /^blob:viewer\//);
  assert.equal(viewer.blobs.length, 1, "exactly one blob document is created");
  const blob = viewer.blobs[0]!;
  assert.equal(blob.type, "text/html");
  const meta = `<meta http-equiv="Content-Security-Policy" content="${WRAPPER_CSP}">`;
  assert.equal(blob.body, meta + page, "the policy element precedes the artifact elements unchanged");
  assert.match(WRAPPER_CSP, /^default-src 'none'/, "the mirrored policy keeps the dashboard's deny-all default");
});

test("a doctype artifact keeps its doctype first and the CSP element right after it", async () => {
  const page = "<!DOCTYPE html>\n<html><head><title>t</title></head><body><p>page</p></body></html>";
  const viewer = openViewer(await viewerHtml());
  await viewer.deliver({
    artifactId: "artifact-1",
    revisionId: "rev-1",
    sha256: digest(new TextEncoder().encode(page)),
    sizeBytes: page.length,
    contentBase64: base64(page),
    kind: "html",
  });
  const blob = viewer.blobs[0]!;
  const doctype = "<!DOCTYPE html>";
  const meta = `<meta http-equiv="Content-Security-Policy" content="${WRAPPER_CSP}">`;
  assert.equal(blob.body, doctype + meta + page.slice(doctype.length), "the artifact keeps its doctype first");
  assert.ok(blob.body.indexOf(meta) < blob.body.indexOf("<html>"), "the policy still precedes every artifact element");
});

test("a hostile capability map cannot break out of the inline script", () => {
  const html = mcpAppsViewerHtml({
    "</script><script>alert(1)</script>": { viewer: "sandboxed-html" },
    "line\u2028separator\u2029and<b>&amp;": { viewer: "inline-markdown" },
  });
  assert.equal(scriptTags(html).length, 1, "a hostile key never adds a script tag");
  const script = plainScriptBodies(html)[0] ?? "";
  assert.ok(script.length > 0, "the inline script is still extractable");
  assert.equal(script.includes("</script"), false, "no closing tag ever lands inside the script");
  assert.doesNotThrow(() => new Script(script), "the escaped map keeps the script parseable");
  const map = script.match(/var KIND_VIEWERS = (.*);/)?.[1] ?? "";
  assert.ok(map.length > 0, "the emitted map is present");
  for (const char of ["<", ">", "&", "\u2028", "\u2029"])
    assert.equal(map.includes(char), false, `the emitted map carries no raw ${JSON.stringify(char)}`);
});

type PostedCall = {
  id?: number;
  method?: string;
  params?: { name?: string; arguments?: Record<string, unknown> };
};

const CANVAS_SCENE_DOCUMENT = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Home</title></head><body><div class="scene-stage" id="stage"><div class="scene-tools"><button type="button" id="fit" title="Fit the surface to the screen">Fit</button></div><div class="scene-surface" id="surface" data-surface-w="200" data-surface-h="100"><section class="scene-frame" data-frame-id="f1" style="left:0px;top:0px"><p class="scene-frame-name">Home</p><div class="scene-artboard" style="width:200px;height:100px"><iframe class="scene-artboard-frame" sandbox="allow-scripts" referrerpolicy="no-referrer" title="Home" src="data:text/html;charset=utf-8;base64,PHNjcmlwdD50b3AucG9zdE1lc3NhZ2UoJycpPC9zY3JpcHQ+" style="width:200px;height:100%"></iframe></div></section></div></div><nav class="scene-index" id="frame-index" aria-label="Frames"></nav></body></html>`;

const DECK_SCENE_DOCUMENT = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Pitch</title></head><body><div class="scene-stage scene-slides" id="stage"><div class="scene-tools"><button type="button" id="prev">Back</button><button type="button" id="next">Forward</button><p class="scene-counter" id="frame-counter">1 / 3</p></div><section class="scene-frame" data-frame-id="s1"><p class="scene-frame-name">Intro</p></section></div><nav class="scene-index" id="frame-index" aria-label="Slides" hidden></nav></body></html>`;

const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

const toolCalls = (viewer: Viewer): PostedCall[] =>
  (viewer.posted as PostedCall[]).filter((message) => message.method === "tools/call");

const artifactReadCalls = (viewer: Viewer): PostedCall[] =>
  toolCalls(viewer).filter((message) => message.params?.arguments?.metadataOnly !== true);

const metadataCalls = (viewer: Viewer): PostedCall[] =>
  toolCalls(viewer).filter((message) => message.params?.arguments?.metadataOnly === true);

const answerScene = async (
  viewer: Viewer,
  payload: { kind: string; documentHtml?: string; refusal?: boolean },
): Promise<PostedCall | undefined> => {
  await viewer.deliver({
    artifactId: "artifact-1",
    revisionId: "rev-1",
    kind: payload.kind,
    sha256: digest(new TextEncoder().encode(payload.kind)),
  });
  await flush();
  const calls = artifactReadCalls(viewer);
  const call = calls[calls.length - 1];
  viewer.send({
    jsonrpc: "2.0",
    id: call?.id,
    result:
      payload.refusal === true
        ? {
            isError: true,
            content: [
              { type: "text", text: JSON.stringify({ error: "wrong_kind", message: "artifact_is_not_a_canvas" }) },
            ],
          }
        : {
            structuredContent: {
              artifactId: "artifact-1",
              revisionId: "rev-1",
              kind: payload.kind,
              documentHtml: payload.documentHtml ?? "",
            },
          },
  });
  await flush();
  return call;
};

test("a canvas artifact draws the scene document instead of its JSON", async () => {
  const viewer = openViewer(await viewerHtml());
  const call = await answerScene(viewer, { kind: "canvas", documentHtml: CANVAS_SCENE_DOCUMENT });
  assert.deepEqual(
    artifactReadCalls(viewer).map((message) => message.params?.name),
    ["artifact_get", "artifact_get_scene"],
    "one read finds the kind, the second asks for the rendered scene",
  );
  assert.deepEqual(
    call?.params?.arguments === undefined ? null : JSON.parse(JSON.stringify(call.params.arguments)),
    { artifactId: "artifact-1" },
    "the scene read names the artifact only",
  );
  assert.equal(viewer.frame.hidden, false, "a canvas reaches the nested frame");
  assert.equal(viewer.text.hidden, true, "the raw scene JSON never shows as text");
  assert.match(String(viewer.frame.src), /^blob:viewer\//);
  assert.equal(viewer.blobs.length, 1, "exactly one blob document is created");
  assert.equal(viewer.blobs[0]?.type, "text/html");
  const doctype = "<!doctype html>";
  const meta = `<meta http-equiv="Content-Security-Policy" content="${SCENE_DOCUMENT_CSP(INSTANCE_ORIGIN)}">`;
  assert.equal(
    viewer.blobs[0]?.body,
    doctype + meta + CANVAS_SCENE_DOCUMENT.slice(doctype.length),
    "the scene document keeps its doctype first and its navigation intact",
  );
  assert.ok(viewer.blobs[0]?.body.includes('class="scene-surface"'), "the canvas surface is what the frame draws");
  assert.equal(viewer.status.hidden, false);
  assert.equal(viewer.status.textContent, "You can view");
  assert.equal(viewer.statusIcon.hidden, false);
});

test("a deck artifact arrives as a presentation, not as one canvas surface", async () => {
  const viewer = openViewer(await viewerHtml());
  await answerScene(viewer, { kind: "deck", documentHtml: DECK_SCENE_DOCUMENT });
  const body = viewer.blobs[0]?.body ?? "";
  assert.equal(viewer.frame.hidden, false, "a deck reaches the nested frame");
  assert.ok(body.includes('class="scene-stage scene-slides"'), "the deck document is the slide presentation");
  assert.ok(body.includes('id="prev"') && body.includes('id="next"'), "the deck keeps its own navigation");
  assert.ok(body.includes('id="frame-counter"'), "the deck keeps its slide counter");
  assert.equal(body.includes('class="scene-surface"'), false, "a deck is never drawn as a canvas surface");
});

test("the scene frame allows images from exactly one origin and no other source", () => {
  assert.equal(SCENE_DOCUMENT_CSP(INSTANCE_ORIGIN).includes(`img-src ${INSTANCE_ORIGIN};`), true);
  assert.equal(/img-src [^;]*\*/.test(SCENE_DOCUMENT_CSP(INSTANCE_ORIGIN)), false, "no wildcard image source");
  assert.equal(/img-src [^;]*;/.exec(SCENE_DOCUMENT_CSP(INSTANCE_ORIGIN))?.[0].split(" ").length, 2);
  assert.equal(SCENE_DOCUMENT_CSP(undefined).includes("img-src 'none';"), true, "no origin names no source");
  assert.equal(SCENE_DOCUMENT_CSP("not a url").includes("img-src 'none';"), true);
  assert.equal(SCENE_DOCUMENT_CSP("javascript:alert(1)").includes("img-src 'none';"), true);
  assert.equal(viewerImageOrigin("https://artifacts.example.com/path?q=1"), INSTANCE_ORIGIN);
  assert.equal(viewerImageOrigin("http://localhost:5173"), "http://localhost:5173");
  assert.equal(viewerImageOrigin("file:///etc/passwd"), null);
});

test("a hostile scene document cannot widen the image source the frame applies", async () => {
  const hostile = `<html><head><meta http-equiv="content-security-policy" content="img-src *"></head><body><img src="https://elsewhere.example/pixel.png"></body></html>`;
  const viewer = openViewer(await viewerHtml());
  await answerScene(viewer, { kind: "canvas", documentHtml: hostile });
  const body = viewer.blobs[0]?.body ?? "";
  const injected = `<meta http-equiv="Content-Security-Policy" content="${SCENE_DOCUMENT_CSP(INSTANCE_ORIGIN)}">`;
  assert.ok(body.startsWith(injected), "the viewer policy comes first, before anything the scene carries");
  assert.equal(/img-src [^;]*\*/.test(injected), false, "the policy the viewer applies names one origin");
});

test("a scene the server refuses keeps the refusal in the status and draws nothing", async () => {
  const viewer = openViewer(await viewerHtml());
  await answerScene(viewer, { kind: "canvas", refusal: true });
  assert.equal(viewer.frame.hidden, true, "a refused scene never reaches the frame");
  assert.deepEqual(viewer.blobs, [], "no blob document is created");
  assert.equal(viewer.status.className, "error");
  assert.match(viewer.status.textContent, /The scene could not be read: .*artifact_is_not_a_canvas/);
});

test("a scene reply without a document is reported instead of drawing an empty frame", async () => {
  const viewer = openViewer(await viewerHtml());
  await answerScene(viewer, { kind: "canvas" });
  assert.equal(viewer.frame.hidden, true);
  assert.deepEqual(viewer.blobs, []);
  assert.match(viewer.status.textContent, /The scene response carried no document/);
});

test("only a real http origin becomes the one image source the scene frame allows", () => {
  for (const value of [
    undefined,
    "",
    "garbage",
    "javascript:alert(1)",
    "data:text/html,x",
    "file:///etc/passwd",
    "blob:https://x.example/y",
    "//evil.example",
    "ws://x.example",
    "https://a.example b",
    'https://evil.example"',
    "https://evil.example';img-src *",
  ])
    assert.equal(viewerImageOrigin(value), null, `no origin for ${JSON.stringify(value)}`);
  assert.equal(viewerImageOrigin("HTTPS://Artifacts.Example.COM:8443/x"), "https://artifacts.example.com:8443");
  assert.equal(viewerImageOrigin("https://user:pw@host.example/"), "https://host.example");
  assert.equal(viewerImageOrigin("https://artifacts.example.com/p?q=1#f"), INSTANCE_ORIGIN);
  for (const value of ["garbage", "javascript:alert(1)", "file:///etc/passwd", 'https://evil.example"'])
    assert.equal(SCENE_DOCUMENT_CSP(value).includes("img-src 'none';"), true, `${String(value)} names no source`);
});

test("the scene policy allows data: artboard frames and nothing else widens", () => {
  const withOrigin = SCENE_DOCUMENT_CSP(INSTANCE_ORIGIN);
  const withoutOrigin = SCENE_DOCUMENT_CSP();
  for (const policy of [withOrigin, withoutOrigin]) {
    assert.match(policy, /; frame-src data:;/, "the scene frame allows the artboard data: frames");
    assert.equal(policy.includes("connect-src"), false, "no connect-src enters the scene policy");
    assert.equal(/frame-src [^;]*\*/.test(policy), false, "no wildcard frame source");
  }
  assert.equal(
    withOrigin,
    `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src ${INSTANCE_ORIGIN}; frame-src data:; base-uri 'none'; form-action 'none'`,
    "the scene policy keeps its exact order and its one image origin",
  );
  assert.equal(
    withoutOrigin,
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'none'; frame-src data:; base-uri 'none'; form-action 'none'",
    "without an origin the image source stays none",
  );
  assert.ok(
    CANVAS_SCENE_DOCUMENT.includes(
      '<iframe class="scene-artboard-frame" sandbox="allow-scripts" referrerpolicy="no-referrer" title="Home" src="data:text/html;charset=utf-8;base64,',
    ),
    "the canvas scene document carries an artboard data: frame the policy must allow",
  );
});

test("a canvas scene document keeps its artboard frame inside the stamped policy", async () => {
  const viewer = openViewer(await viewerHtml());
  await answerScene(viewer, { kind: "canvas", documentHtml: CANVAS_SCENE_DOCUMENT });
  const body = viewer.blobs[0]?.body ?? "";
  const meta = `<meta http-equiv="Content-Security-Policy" content="${SCENE_DOCUMENT_CSP(INSTANCE_ORIGIN)}">`;
  assert.ok(body.startsWith("<!doctype html>" + meta), "the stamped policy precedes the scene elements");
  assert.equal(body.includes("frame-src data:"), true, "the policy the frame applies admits the artboard frame");
  assert.ok(body.includes('class="scene-artboard-frame"'), "the artboard frame is what the policy admits");
});

test("a markdown payload with documentHtml renders the formatted document in the frame", async () => {
  const document = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Document</title></head><body><main class="mdpage" id="document"><h1>Notes</h1></main></body></html>`;
  const viewer = openViewer(await viewerHtml());
  await viewer.deliver({
    artifactId: "artifact-1",
    revisionId: "rev-1",
    sha256: digest(new TextEncoder().encode("# Notes\n")),
    sizeBytes: 8,
    contentBase64: base64("# Notes\n"),
    kind: "markdown",
    documentHtml: document,
  });
  assert.equal(viewer.frame.hidden, false, "a formatted document reaches the frame");
  assert.equal(viewer.text.hidden, true, "the inert text fallback stays hidden");
  assert.equal(viewer.blobs.length, 1, "one blob document is created");
  const doctype = "<!doctype html>";
  const meta = `<meta http-equiv="Content-Security-Policy" content="${VIEWER_DOCUMENT_CSP}">`;
  assert.equal(
    viewer.blobs[0]?.body,
    doctype + meta + document.slice(doctype.length),
    "the document keeps its doctype first and the viewer policy right after it",
  );
  assert.match(VIEWER_DOCUMENT_CSP, /^default-src 'none';/);
  assert.equal(VIEWER_DOCUMENT_CSP.includes("frame-src data:"), false, "the document policy does not widen frames");
});

test("a markdown payload without documentHtml stays inert text", async () => {
  const body = "<h1>Notes</h1>";
  const viewer = openViewer(await viewerHtml());
  await viewer.deliver({
    artifactId: "artifact-1",
    revisionId: "rev-1",
    sha256: digest(new TextEncoder().encode(body)),
    sizeBytes: body.length,
    contentBase64: base64(body),
    kind: "markdown",
  });
  assert.equal(viewer.frame.hidden, true, "no document means no frame");
  assert.deepEqual(viewer.blobs, [], "no blob document is created");
  assert.equal(viewer.text.hidden, false);
  assert.equal(viewer.text.textContent, body);
});

test("connecting and loading show the transient statuses in the bar", async () => {
  const html = await viewerHtml();
  assert.ok(html.includes(">Connecting…<"), "the bar opens with the connecting status");
  const viewer = openViewer(html);
  viewer.send({
    jsonrpc: "2.0",
    method: "ui/notifications/tool-result",
    params: { structuredContent: { artifactId: "artifact-1" } },
  });
  assert.equal(viewer.status.textContent, "Loading artifact…");
  assert.equal(viewer.statusIcon.hidden, true, "the eye belongs to the viewer status alone");
  const call = artifactReadCalls(viewer)[0];
  assert.ok(call?.id !== undefined);
  viewer.send({
    jsonrpc: "2.0",
    id: call.id,
    result: { structuredContent: { kind: "html", contentBase64: base64("<p>page</p>") } },
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(viewer.status.textContent, "You can view");
  assert.equal(viewer.statusIcon.hidden, false);
});

test("after a successful load the bar shows the title, version and viewer status from one metadata read", async () => {
  const viewer = openViewer(await viewerHtml());
  await viewer.deliver({ artifactId: "artifact-1", kind: "html", contentBase64: base64("<p>page</p>") });
  const calls = metadataCalls(viewer);
  assert.equal(calls.length, 1, "exactly one metadata read is issued");
  assert.deepEqual(
    JSON.parse(JSON.stringify(calls[0]?.params)),
    { name: "artifact_get", arguments: { artifactId: "artifact-1", metadataOnly: true } },
    "the metadata read names the artifact and asks for metadata only",
  );
  assert.equal(viewer.title.hidden, true, "the title stays hidden until the metadata answers");
  assert.equal(viewer.version.hidden, true);
  viewer.send({
    jsonrpc: "2.0",
    id: calls[0]?.id,
    result: {
      structuredContent: {
        artifactId: "artifact-1",
        revisionId: "rev-1",
        revisionNumber: 2,
        kind: "html",
        sha256: "abc",
        sizeBytes: 9,
        title: "Pricing page",
      },
    },
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(viewer.title.hidden, false);
  assert.equal(viewer.titleText.textContent, "Pricing page");
  assert.ok(String(viewer.titleIcon.innerHTML).includes("<svg"), "the kind icon rides the title");
  assert.equal(viewer.version.hidden, false);
  assert.equal(viewer.version.textContent, "v2");
  assert.equal(viewer.status.textContent, "You can view");
  assert.equal(viewer.statusIcon.hidden, false);
  assert.equal(viewer.frame.hidden, false, "the artifact keeps rendering beside the bar");
  assert.equal(metadataCalls(viewer).length, 1, "a second load of the same artifact asks for no second read");
});

test("a re-delivery with new bytes repopulates the bar from one fresh metadata read", async () => {
  const viewer = openViewer(await viewerHtml());
  const page1 = "<p>one</p>";
  const page2 = "<p>two</p>";
  const sha1 = digest(new TextEncoder().encode(page1));
  const sha2 = digest(new TextEncoder().encode(page2));
  const answer = async (call: PostedCall | undefined, payload: Record<string, unknown>): Promise<void> => {
    assert.ok(call?.id !== undefined);
    viewer.send({ jsonrpc: "2.0", id: call.id, result: { structuredContent: payload } });
    await new Promise((resolve) => setImmediate(resolve));
  };
  viewer.send({
    jsonrpc: "2.0",
    method: "ui/notifications/tool-result",
    params: { structuredContent: { artifactId: "artifact-1", revisionId: "rev-1", sha256: sha1 } },
  });
  await answer(artifactReadCalls(viewer)[0], { kind: "html", sha256: sha1, contentBase64: base64(page1) });
  assert.equal(metadataCalls(viewer).length, 1, "the first successful load asks for metadata once");
  await answer(metadataCalls(viewer)[0], { kind: "html", title: "Plan", revisionNumber: 1 });
  assert.equal(viewer.titleText.textContent, "Plan");
  assert.equal(viewer.version.textContent, "v1");
  viewer.send({
    jsonrpc: "2.0",
    method: "ui/notifications/tool-result",
    params: { structuredContent: { artifactId: "artifact-1", revisionId: "rev-2", sha256: sha2 } },
  });
  assert.equal(viewer.title.hidden, true, "the teardown wipe clears the old title");
  assert.equal(viewer.version.hidden, true, "the teardown wipe clears the old version");
  await answer(artifactReadCalls(viewer)[1], { kind: "html", sha256: sha2, contentBase64: base64(page2) });
  assert.equal(metadataCalls(viewer).length, 2, "the fresh load asks for metadata again");
  await answer(metadataCalls(viewer)[1], { kind: "html", title: "Plan v2", revisionNumber: 2 });
  assert.equal(viewer.title.hidden, false, "the title comes back after re-delivery");
  assert.equal(viewer.titleText.textContent, "Plan v2");
  assert.equal(viewer.version.hidden, false, "the version comes back after re-delivery");
  assert.equal(viewer.version.textContent, "v2");
  assert.equal(viewer.frame.hidden, false, "the new bytes still render");
  assert.equal(metadataCalls(viewer).length, 2, "exactly one metadata read per fresh load");
});

test("a failed metadata read still renders the artifact without title or version", async () => {
  const viewer = openViewer(await viewerHtml());
  await viewer.deliver({ artifactId: "artifact-1", kind: "html", contentBase64: base64("<p>page</p>") });
  const call = metadataCalls(viewer)[0];
  assert.ok(call?.id !== undefined);
  viewer.send({
    jsonrpc: "2.0",
    id: call.id,
    result: { isError: true, content: [{ type: "text", text: "denied" }] },
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(viewer.frame.hidden, false, "the artifact still renders");
  assert.equal(viewer.blobs.length, 1);
  assert.equal(viewer.title.hidden, true);
  assert.equal(viewer.version.hidden, true);
  assert.equal(viewer.status.textContent, "You can view");
  assert.equal(viewer.status.className, "", "a failed metadata read is not an artifact error");
});
