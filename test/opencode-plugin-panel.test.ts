import assert from "node:assert/strict";
import test from "node:test";
import type { Association, AssociationEvent } from "@artiflow/plugin-core/association-list";
import { createPanelRpc, type OpenedInput, type PanelRpcResponse } from "../plugins/opencode/src/panel/rpc.ts";
import { SessionPanels } from "../plugins/opencode/src/panel/session-panels.ts";
import { createWrittenHandler } from "../plugins/opencode/src/panel/written.ts";

const panelFile = (name: string) => new URL(`../plugins/opencode/src/panel/${name}`, import.meta.url).href;

const entry = (artifactId: string, title?: string, kind?: string): Association => ({
  artifactId,
  ...(title ? { title } : {}),
  ...(kind ? { kind } : {}),
  at: "2026-11-08T12:00:00Z",
  action: "created",
});

test("panel rpc unwraps the output envelope and rejects failures", async () => {
  const calls: { rpcId: string; method: string; input: unknown; options: { server: "local"; directory: string } }[] =
    [];
  const responses: PanelRpcResponse[] = [];
  const call = (async (
    rpcId: string,
    method: string,
    input: unknown,
    options: { server: "local"; directory: string },
  ) => {
    calls.push({ rpcId, method, input, options });
    return responses.shift()!;
  }) as Parameters<typeof createPanelRpc>[0];
  const rpc = createPanelRpc(call, async () => {});

  responses.push({ ok: true, status: 200, json: { output: [entry("a")] }, text: "" });
  const list = await rpc.list("/work", "s");
  assert.deepEqual(list, [entry("a")]);
  assert.deepEqual(calls.at(-1), {
    rpcId: "artiflow.associated",
    method: "associated.list",
    input: { sessionID: "s" },
    options: { server: "local", directory: "/work" },
  });

  responses.push({ ok: true, status: 200, json: { output: { url: "https://a.example" } }, text: "" });
  assert.deepEqual(await rpc.configUrl("/work"), { url: "https://a.example" });
  assert.equal(calls.at(-1)?.method, "config.url");
  assert.deepEqual(calls.at(-1)?.input, {});

  const openedInput: OpenedInput = {
    requestId: "r",
    sessionID: "s",
    artifactId: "a",
    phase: "opening",
  };
  responses.push({ ok: true, status: 200, json: { output: { accepted: true } }, text: "" });
  assert.deepEqual(await rpc.opened("/work", openedInput), { accepted: true });
  assert.equal(calls.at(-1)?.method, "viewer.opened");
  assert.deepEqual(calls.at(-1)?.input, openedInput);

  responses.push({ ok: false, status: 500, text: "", error: "boom" });
  await assert.rejects(rpc.list("/work", "s"), /boom/);
  responses.push({ ok: false, status: 502, text: "bad gateway" });
  await assert.rejects(rpc.list("/work", "s"), /bad gateway/);
  responses.push({ ok: true, status: 200, text: "" });
  await assert.rejects(rpc.list("/work", "s"), /output/);
  responses.push({ ok: true, status: 200, json: {}, text: "" });
  await assert.rejects(rpc.list("/work", "s"), /output/);
  responses.push({ ok: true, status: 200, json: null, text: "" });
  await assert.rejects(rpc.list("/work", "s"), /output/);
});

test("session panels list the pinned index, known tabs, missing tabs and drop unknown instances", async () => {
  const panels = new SessionPanels(
    async () => [entry("a", "First", "html"), entry("b")],
    () => {},
  );
  await panels.refresh("s");
  assert.deepEqual(panels.tabs("s", ["artifact:a", "artifact:missing", "bogus", ""]), [
    { instance: "index", title: "Artifacts", pinned: true, draggable: false, fallback: true },
    { instance: "artifact:a", title: "First", icon: "globe", missing: false },
    { instance: "artifact:missing", title: "missing", icon: "stop", missing: true },
  ]);
  assert.deepEqual(panels.tabs("other", []), [
    { instance: "index", title: "Artifacts", pinned: true, draggable: false, fallback: true },
  ]);
});

const event = (overrides: Partial<AssociationEvent & { requestId?: string }> = {}) => ({
  sessionID: "s",
  artifactId: "a",
  title: "Alpha",
  kind: "html",
  action: "created" as const,
  ...overrides,
});

function writtenHarness(options: { canEmbed?: boolean; accepted?: boolean; openedError?: Error } = {}) {
  const panels = new SessionPanels(
    async () => [],
    () => {},
  );
  const refreshed: string[] = [];
  const openTabs: { sessionId: string; artifactId: string; mode: string }[] = [];
  const toasts: string[] = [];
  const openedCalls: { directory: string; input: OpenedInput }[] = [];
  let canEmbed = options.canEmbed ?? false;
  const local = { id: "s", serverId: "local", directory: "/work" };
  const remote = { id: "r", serverId: "remote", directory: "/work" };
  const handler = createWrittenHandler({
    session: (sessionID) => (sessionID === "s" ? local : sessionID === "r" ? remote : undefined),
    panels,
    refresh: (session) => refreshed.push(session.id),
    openTab: (session, artifactId, mode) => openTabs.push({ sessionId: session.id, artifactId, mode }),
    toast: (title) => toasts.push(title),
    opened: async (directory, input) => {
      openedCalls.push({ directory, input });
      if (options.openedError) throw options.openedError;
      return { accepted: options.accepted ?? true };
    },
    canEmbed: () => canEmbed,
  });
  return {
    handler,
    panels,
    refreshed,
    openTabs,
    toasts,
    openedCalls,
    setCanEmbed(value: boolean) {
      canEmbed = value;
    },
  };
}

test("written handler ignores events for sessions that are not known local sessions", async () => {
  for (const sessionID of ["missing", "r"]) {
    const h = writtenHarness();
    await h.handler(event({ sessionID }));
    assert.deepEqual(h.panels.entries(sessionID), []);
    assert.deepEqual(h.refreshed, []);
    assert.deepEqual(h.openTabs, []);
    assert.deepEqual(h.toasts, []);
    assert.deepEqual(h.openedCalls, []);
  }
});

test("written handler records, refreshes, opens a background tab once and toasts without requestId", async () => {
  const h = writtenHarness();
  await h.handler(event({ action: "created" }));
  assert.equal(h.panels.entries("s")[0]?.artifactId, "a");
  assert.deepEqual(h.refreshed, ["s"]);
  assert.deepEqual(h.openTabs, [{ sessionId: "s", artifactId: "a", mode: "background" }]);
  assert.deepEqual(h.toasts, ["Artiflow: artifact created"]);
  assert.deepEqual(h.openedCalls, []);

  h.panels.tabs("s", ["artifact:a"]);
  await h.handler(event({ action: "updated" }));
  assert.equal(h.openTabs.length, 1);
  assert.deepEqual(h.toasts, ["Artiflow: artifact created", "Artiflow: artifact updated"]);
  assert.equal(h.panels.entries("s")[0]?.action, "updated");
  assert.equal(h.refreshed.length, 2);
});

test("written handler with requestId never attaches when embed is unavailable", async () => {
  const h = writtenHarness({ canEmbed: false });
  await h.handler(event({ requestId: "req-1" }));
  assert.deepEqual(h.openedCalls, []);
  assert.equal(h.panels.entries("s")[0]?.artifactId, "a");
  assert.deepEqual(h.refreshed, ["s"]);
  assert.deepEqual(h.openTabs, [{ sessionId: "s", artifactId: "a", mode: "background" }]);
  assert.deepEqual(h.toasts, ["Artiflow: artifact created"]);
});

test("written handler with embed support claims, opens selected and leaves confirmation later", async () => {
  const h = writtenHarness({ canEmbed: true, accepted: true });
  await h.handler(event({ requestId: "req-2" }));
  assert.deepEqual(h.openedCalls, [
    {
      directory: "/work",
      input: { requestId: "req-2", sessionID: "s", artifactId: "a", phase: "opening" },
    },
  ]);
  assert.equal(h.panels.entries("s")[0]?.artifactId, "a");
  assert.deepEqual(h.refreshed, ["s"]);
  assert.deepEqual(h.openTabs, [{ sessionId: "s", artifactId: "a", mode: "select" }]);
  assert.deepEqual(h.toasts, []);
  assert.equal(h.openedCalls.length, 1);
});

test("written handler only records and refreshes when embed claim is refused or rejects", async () => {
  const refused = writtenHarness({ canEmbed: true, accepted: false });
  await refused.handler(event({ requestId: "req-3" }));
  assert.equal(refused.openedCalls.length, 1);
  assert.equal(refused.panels.entries("s")[0]?.artifactId, "a");
  assert.deepEqual(refused.refreshed, ["s"]);
  assert.deepEqual(refused.openTabs, []);
  assert.deepEqual(refused.toasts, []);

  const failed = writtenHarness({ canEmbed: true, openedError: new Error("offline") });
  await failed.handler(event({ requestId: "req-4" }));
  assert.equal(failed.openedCalls.length, 1);
  assert.equal(failed.panels.entries("s")[0]?.artifactId, "a");
  assert.deepEqual(failed.refreshed, ["s"]);
  assert.deepEqual(failed.openTabs, []);
  assert.deepEqual(failed.toasts, []);
});

test("recent writes disappear after the artifact is opened and expire with time", async () => {
  const row = entry("a");
  const now = Date.parse(row.at);
  const panels = new SessionPanels(
    async () => [row],
    () => {},
  );
  await panels.refresh("s");
  assert.equal(panels.isRecent("s", row, now), true);
  const before = panels.version();
  panels.markOpened("s", "a", row.at);
  assert.equal(panels.version(), before + 1);
  assert.equal(panels.isRecent("s", row, now), false);
  panels.markOpened("s", "a", row.at);
  assert.equal(panels.version(), before + 1);
  assert.equal(panels.isRecent("s", entry("b"), now), true);
  assert.equal(panels.isRecent("s", entry("b"), now + 180_000), false);

  const node =
    (type: string) =>
    (...args: unknown[]) => ({ type, args });
  const fakeUi = {
    segmented: node("segmented"),
    icon: node("icon"),
    text: node("text"),
    frame: node("frame"),
    button: node("button"),
  };
  const { renderIndexView } = await import(panelFile("index-view.ts"));
  const rendered = renderIndexView({
    ui: fakeUi,
    width: 600,
    mode: "grid",
    rows: [entry("b")],
    error: "",
    now,
    recent: () => true,
    onMode: () => {},
    onOpen: () => {},
    onRetry: () => {},
  });
  assert.match(JSON.stringify(rendered), /"label":"Recent write"/);
});

test("stale list answers do not replace a newer write", async () => {
  const pending: { resolve: (entries: Association[]) => void; reject: (error: Error) => void }[] = [];
  const panels = new SessionPanels(
    () =>
      new Promise((resolve, reject) => {
        pending.push({ resolve, reject });
      }),
    () => {},
  );
  const first = panels.refresh("s");
  panels.written("s", { sessionID: "s", artifactId: "written", action: "created" });
  pending[0]?.resolve([entry("stale")]);
  await first;
  assert.equal(panels.entries("s")[0]?.artifactId, "written");

  const second = panels.refresh("s");
  panels.written("s", { sessionID: "s", artifactId: "later", action: "updated" });
  pending[1]?.reject(new Error("offline"));
  await second;
  assert.equal(panels.entries("s")[0]?.artifactId, "later");
  assert.equal(panels.error("s"), "");
});

test("panel reads wait for a plugin that the server is still loading", async () => {
  const unavailable = { ok: false, status: 400, error: "RPC is unavailable", json: { type: "rpc.unavailable" } };
  const harness = (responses: PanelRpcResponse[]) => {
    const waits: number[] = [];
    let calls = 0;
    const call = (async () => {
      calls += 1;
      return responses.shift() ?? unavailable;
    }) as Parameters<typeof createPanelRpc>[0];
    const rpc = createPanelRpc(call, async (seconds) => {
      waits.push(seconds);
    });
    return { rpc, waits, calls: () => calls };
  };

  const loading = harness([unavailable, unavailable, { ok: true, status: 200, json: { output: [entry("a")] } }]);
  assert.equal((await loading.rpc.list("/w", "s"))[0]?.artifactId, "a");
  assert.equal(loading.waits.length, 2);

  const absent = harness([]);
  await assert.rejects(absent.rpc.configUrl("/w"), /RPC is unavailable/);
  assert.equal(absent.calls(), absent.waits.length + 1);

  const broken = harness([{ ok: false, status: 500, error: "boom" }]);
  await assert.rejects(broken.rpc.list("/w", "s"), /boom/);
  assert.deepEqual(broken.waits, []);

  const claim = harness([]);
  await assert.rejects(
    claim.rpc.opened("/w", { requestId: "r", sessionID: "s", artifactId: "a", phase: "opening" }),
    /RPC is unavailable/,
  );
  assert.deepEqual(claim.waits, []);
});
