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

test("panel rpc unwraps the output envelope, adds timeouts and rejects failures", async () => {
  const calls: {
    rpcId: string;
    method: string;
    input: unknown;
    options: { server: "local"; directory: string; timeout?: number };
  }[] = [];
  const responses: PanelRpcResponse[] = [];
  const call = (async (
    rpcId: string,
    method: string,
    input: unknown,
    options: { server: "local"; directory: string; timeout?: number },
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

  responses.push({
    ok: true,
    status: 200,
    json: { output: { url: "https://a.example/api/viewer/exchange#code=x" } },
    text: "",
  });
  assert.deepEqual(await rpc.embedUrl("/work", "art-1"), {
    url: "https://a.example/api/viewer/exchange#code=x",
  });
  assert.equal(calls.at(-1)?.method, "viewer.embedUrl");
  assert.deepEqual(calls.at(-1)?.input, { artifactId: "art-1" });
  assert.deepEqual(calls.at(-1)?.options, { server: "local", directory: "/work", timeout: 30 });

  const metadata = {
    artifactId: "art-1",
    revisionId: "rev-1",
    revisionNumber: 1,
    kind: "doc",
    sha256: "bytes",
    sizeBytes: 12,
  };
  responses.push({ ok: true, status: 200, json: { output: { metadata } }, text: "" });
  assert.deepEqual(await rpc.metadata("/work", "art-1"), { metadata });
  assert.equal(calls.at(-1)?.method, "viewer.metadata");
  assert.deepEqual(calls.at(-1)?.input, { artifactId: "art-1" });

  responses.push({ ok: true, status: 200, json: { output: { error: "denied" } }, text: "" });
  assert.deepEqual(await rpc.metadata("/work", "art-1"), { error: "denied" });

  responses.push({ ok: true, status: 200, json: { output: { ok: true } }, text: "" });
  assert.deepEqual(await rpc.consent("/work"), { ok: true });
  assert.equal(calls.at(-1)?.method, "viewer.consent");
  assert.deepEqual(calls.at(-1)?.input, {});
  assert.deepEqual(calls.at(-1)?.options, { server: "local", directory: "/work", timeout: 200 });

  responses.push({ ok: true, status: 200, json: { output: { attached: true } }, text: "" });
  assert.deepEqual(await rpc.attached("/work", { attached: true, clientId: "c" }), { attached: true });
  assert.equal(calls.at(-1)?.method, "viewer.attached");
  assert.deepEqual(calls.at(-1)?.input, { attached: true, clientId: "c" });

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
  for (const input of [
    { requestId: "r", sessionID: "s", artifactId: "a", phase: "panel", panel: "visible" },
    { requestId: "r", sessionID: "s", artifactId: "a", phase: "failed" },
  ] satisfies OpenedInput[]) {
    responses.push({ ok: true, status: 200, json: { output: { accepted: true } }, text: "" });
    assert.deepEqual(await rpc.opened("/work", input), { accepted: true });
    assert.deepEqual(calls.at(-1)?.input, input);
  }

  for (const invalid of [{ url: 4 }, { error: "unavailable" }, { error: "other" }]) {
    responses.push({ ok: true, status: 200, json: { output: invalid }, text: "" });
    await assert.rejects(rpc.embedUrl("/work", "art-1"), /invalid/);
  }
  responses.push({ ok: true, status: 200, json: { output: { metadata: { artifactId: "a" } } }, text: "" });
  await assert.rejects(rpc.metadata("/work", "a"), /invalid/);
  responses.push({ ok: true, status: 200, json: { output: { ok: false } }, text: "" });
  await assert.rejects(rpc.consent("/work"), /invalid/);
  responses.push({ ok: true, status: 200, json: { output: { attached: "yes" } }, text: "" });
  await assert.rejects(rpc.attached("/work", { attached: true }), /invalid/);
  responses.push({ ok: true, status: 200, json: { output: { accepted: 1 } }, text: "" });
  await assert.rejects(rpc.opened("/work", openedInput), /invalid/);

  responses.push({ ok: false, status: 500, text: "", error: "boom" });
  await assert.rejects(rpc.list("/work", "s"), /boom/);
  responses.push({ ok: false, status: 502, text: "bad gateway" });
  await assert.rejects(rpc.list("/work", "s"), /bad gateway/);
  responses.push({ ok: false, status: 402, text: "", error: "You do not have access to this artifact." });
  await assert.rejects(rpc.consent("/work"), /You do not have access/);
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

function writtenHarness(
  options: {
    canEmbed?: boolean;
    accepted?: boolean;
    openedError?: Error;
    routed?: boolean;
    ready?: (waits: number) => boolean;
  } = {},
) {
  const panels = new SessionPanels(
    async () => [],
    () => {},
  );
  const refreshed: string[] = [];
  const openTabs: { sessionId: string; artifactId: string; mode: string }[] = [];
  const toasts: string[] = [];
  const openedCalls: { directory: string; input: OpenedInput }[] = [];
  const reloads: { sessionId: string; artifactId: string }[] = [];
  const waits: number[] = [];
  let now = 1_000_000;
  let canEmbed = options.canEmbed ?? false;
  let routed = options.routed ?? true;
  const ready = options.ready ?? (() => true);
  const local = { id: "s", serverId: "local", directory: "/work" };
  const remote = { id: "r", serverId: "remote", directory: "/work" };
  const handler = createWrittenHandler({
    session: (sessionID) => (sessionID === "s" ? local : sessionID === "r" ? remote : undefined),
    routed: () => routed,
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
    reloadViewer: (session, artifactId) => reloads.push({ sessionId: session.id, artifactId }),
    ready: () => ready(waits.length),
    wait: async (seconds) => {
      waits.push(seconds);
      now += seconds * 1000;
    },
    now: () => now,
  });
  return {
    handler,
    panels,
    refreshed,
    openTabs,
    toasts,
    openedCalls,
    reloads,
    waits,
    setCanEmbed(value: boolean) {
      canEmbed = value;
    },
    setRouted(value: boolean) {
      routed = value;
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

test("written handler claims only when the embed is available and the session is routed", async () => {
  const notRouted = writtenHarness({ canEmbed: true, accepted: true, routed: false });
  await notRouted.handler(event({ requestId: "req-0" }));
  assert.deepEqual(notRouted.openedCalls, []);
  assert.equal(notRouted.panels.entries("s")[0]?.artifactId, "a");
  assert.deepEqual(notRouted.refreshed, ["s"]);
  assert.deepEqual(notRouted.openTabs, [{ sessionId: "s", artifactId: "a", mode: "background" }]);
  assert.deepEqual(notRouted.toasts, ["Artiflow: artifact created"]);

  const unavailable = writtenHarness({ canEmbed: false, accepted: true });
  await unavailable.handler(event({ requestId: "req-1" }));
  assert.deepEqual(unavailable.openedCalls, []);
  assert.deepEqual(unavailable.openTabs, [{ sessionId: "s", artifactId: "a", mode: "background" }]);
});

test("written handler claims, opens selected and confirms the visible panel after the tab renders", async () => {
  const h = writtenHarness({ canEmbed: true, accepted: true, ready: (waits) => waits >= 2 });
  await h.handler(event({ requestId: "req-2" }));
  assert.deepEqual(h.openedCalls, [
    {
      directory: "/work",
      input: { requestId: "req-2", sessionID: "s", artifactId: "a", phase: "opening" },
    },
    {
      directory: "/work",
      input: {
        requestId: "req-2",
        sessionID: "s",
        artifactId: "a",
        phase: "panel",
        panel: "visible",
      },
    },
  ]);
  assert.equal(h.panels.entries("s")[0]?.artifactId, "a");
  assert.deepEqual(h.refreshed, ["s"]);
  assert.deepEqual(h.openTabs, [{ sessionId: "s", artifactId: "a", mode: "select" }]);
  assert.deepEqual(h.toasts, []);
  assert.equal(h.waits.length, 2);
  assert.equal(h.reloads.length, 0);
});

test("written handler confirms failure when the selected tab does not render in two seconds", async () => {
  const h = writtenHarness({ canEmbed: true, accepted: true, ready: () => false });
  await h.handler(event({ requestId: "req-fail" }));
  assert.deepEqual(h.openedCalls.at(-1), {
    directory: "/work",
    input: { requestId: "req-fail", sessionID: "s", artifactId: "a", phase: "failed" },
  });
  assert.equal(h.waits.length, 20);
  assert.equal(
    h.waits.every((seconds) => seconds === 0.1),
    true,
  );
  assert.deepEqual(h.openTabs, [{ sessionId: "s", artifactId: "a", mode: "select" }]);
});

test("an event for an already open tab reloads its viewer", async () => {
  const background = writtenHarness();
  background.panels.tabs("s", ["artifact:a"]);
  await background.handler(event({ action: "updated" }));
  assert.deepEqual(background.reloads, [{ sessionId: "s", artifactId: "a" }]);
  assert.deepEqual(background.openTabs, []);
  assert.deepEqual(background.toasts, ["Artiflow: artifact updated"]);

  const claimed = writtenHarness({ canEmbed: true, accepted: true });
  claimed.panels.tabs("s", ["artifact:a"]);
  await claimed.handler(event({ requestId: "req-open", action: "updated" }));
  assert.deepEqual(claimed.reloads, [{ sessionId: "s", artifactId: "a" }]);
  assert.deepEqual(claimed.openTabs, [{ sessionId: "s", artifactId: "a", mode: "select" }]);
  assert.equal(claimed.openedCalls[0]?.input.phase, "opening");
  assert.equal(claimed.openedCalls.at(-1)?.input.phase, "panel");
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

const collectNodes = (root: unknown, found: { type: string; args: unknown[] }[] = []) => {
  if (Array.isArray(root)) {
    for (const child of root) collectNodes(child, found);
    return found;
  }
  if (root === null || typeof root !== "object") return found;
  const record = root as { type?: unknown; args?: unknown };
  if (typeof record.type === "string" && Array.isArray(record.args)) {
    found.push({ type: record.type, args: record.args });
    for (const arg of record.args) collectNodes(arg, found);
    return found;
  }
  for (const value of Object.values(record)) collectNodes(value, found);
  return found;
};

test("an artifact view with an embed draws the header, loading status, embed and phase banners", async () => {
  const { renderArtifactView } = await import(panelFile("artifact-view.ts"));
  const fakeNode =
    (type: string) =>
    (...args: unknown[]) => ({ type, args });
  const fakeUi = {
    icon: fakeNode("icon"),
    text: fakeNode("text"),
    frame: fakeNode("frame"),
    button: fakeNode("button"),
    iconButton: fakeNode("iconButton"),
    embed: fakeNode("embed"),
  };
  const now = Date.parse("2026-11-08T13:00:00Z");
  const row = { ...entry("a", "Alpha", "html"), at: "2026-11-08T12:00:00Z" };
  const render = (snapshot: Record<string, unknown>, overrides: Record<string, unknown> = {}) =>
    renderArtifactView({
      ui: fakeUi,
      artifactId: "a",
      entry: row,
      config: { base: "https://a.example", error: null },
      now,
      onOpen: () => {},
      onReload: () => {},
      embed: {
        snapshot: { phase: "idle", message: "", embed: undefined, ...snapshot },
        consent: "idle",
        consentError: "",
        onReload: () => {},
        onSignIn: () => {},
        onCancel: () => {},
        ...overrides,
      },
    });

  const opening = collectNodes(render({ phase: "opening", embed: "e1" }));
  assert.deepEqual(
    opening.filter((node) => node.type === "iconButton").map((node) => (node.args[0] as { label: string }).label),
    ["Reload", "Open in browser"],
  );
  assert.deepEqual(
    opening.filter((node) => node.type === "embed").map((node) => node.args[0]),
    [{ key: "viewer", embed: "e1", grow: 1, w: "full", label: "Alpha" }],
  );
  const loading = opening.find((node) => node.type === "text" && (node.args[0] as string) === "Loading artifact…");
  assert.deepEqual(loading?.args[1], {
    role: "status",
    size: 12,
    color: "text-weak",
    px: 12,
    py: 6,
  });
  const texts = (snapshot: Record<string, unknown>, overrides: Record<string, unknown> = {}) =>
    collectNodes(render(snapshot, overrides)).map((node) =>
      node.type === "text"
        ? String(node.args[0])
        : node.type === "button"
          ? `button:${(node.args[0] as { text: string }).text}`
          : "",
    );
  const ready = texts({ phase: "ready", embed: "e1" });
  assert.ok(!ready.includes("Loading artifact…"));
  assert.ok(collectNodes(render({ phase: "ready", embed: "e1" })).some((node) => node.type === "embed"));

  assert.ok(texts({ phase: "login" }).includes("Sign in to Artiflow to view this artifact."));
  assert.ok(texts({ phase: "login" }).includes("button:Sign in to Artiflow"));
  assert.ok(texts({ phase: "login" }).includes("button:Open in browser"));
  assert.ok(!collectNodes(render({ phase: "login", embed: "e1" })).some((node) => node.type === "embed"));

  assert.ok(texts({ phase: "missing" }).includes("This artifact does not exist (or was deleted) on the instance."));
  assert.ok(texts({ phase: "denied" }).includes("You do not have access to this artifact."));
  assert.ok(
    texts({ phase: "error", message: "The viewer did not answer in time." }).includes(
      "The viewer did not answer in time.",
    ),
  );
  assert.ok(texts({ phase: "login" }, { consent: "pending" }).includes("Waiting for consent in your browser…"));
  assert.ok(
    texts({ phase: "login" }, { consent: "error", consentError: "Artiflow sign-in failed: denied" }).includes(
      "Artiflow sign-in failed: denied",
    ),
  );

  let signedIn = 0;
  let cancelled = 0;
  const interactive = collectNodes(
    render(
      { phase: "login" },
      {
        onSignIn: () => {
          signedIn += 1;
        },
        onCancel: () => {
          cancelled += 1;
        },
      },
    ),
  );
  for (const node of interactive.filter((item) => item.type === "button")) {
    const props = node.args[0] as { text: string; onPress: () => void };
    if (props.text === "Sign in to Artiflow") props.onPress();
  }
  assert.equal(signedIn, 1);
  assert.equal(cancelled, 0);

  const pendingButtons = collectNodes(
    render({ phase: "login" }, { consent: "pending", onCancel: () => (cancelled += 1) }),
  )
    .filter((node) => node.type === "button")
    .map((node) => (node.args[0] as { text: string }).text);
  assert.deepEqual(pendingButtons, ["Cancel"]);

  const opened: string[] = [];
  const header = renderArtifactView({
    ui: fakeUi,
    artifactId: "a",
    entry: row,
    config: { base: "https://a.example", error: null },
    now,
    onOpen: (url: string) => opened.push(url),
    onReload: () => {},
    embed: {
      snapshot: { phase: "ready", message: "", embed: "e1" },
      consent: "idle",
      consentError: "",
      onReload: () => {},
      onSignIn: () => {},
      onCancel: () => {},
    },
  });
  for (const node of collectNodes(header).filter((item) => item.type === "iconButton")) {
    const props = node.args[0] as { label: string; onPress: () => void };
    if (props.label === "Open in browser") props.onPress();
  }
  assert.equal(opened.length, 1);
  assert.match(opened[0] ?? "", /^https:\/\/a\.example\/artifact\/a/);
});

test("an artifact view without an embed keeps the original view", async () => {
  const { renderArtifactView } = await import(panelFile("artifact-view.ts"));
  const fakeNode =
    (type: string) =>
    (...args: unknown[]) => ({ type, args });
  const fakeUi = {
    icon: fakeNode("icon"),
    text: fakeNode("text"),
    frame: fakeNode("frame"),
    button: fakeNode("button"),
    iconButton: fakeNode("iconButton"),
    embed: fakeNode("embed"),
  };
  const rendered = renderArtifactView({
    ui: fakeUi,
    artifactId: "a",
    entry: entry("a", "Alpha", "html"),
    config: { base: "https://a.example", error: null },
    now: Date.parse("2026-11-08T13:00:00Z"),
    onOpen: () => {},
    onReload: () => {},
  });
  const nodes = collectNodes(rendered);
  assert.ok(
    nodes.some((node) => node.type === "button" && (node.args[0] as { text: string }).text === "Open in Artiflow"),
  );
  assert.ok(nodes.some((node) => node.type === "button" && (node.args[0] as { text: string }).text === "Reload"));
  assert.ok(!nodes.some((node) => node.type === "embed"));
});
