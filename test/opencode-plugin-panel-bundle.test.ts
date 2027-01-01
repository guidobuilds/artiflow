import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { before } from "node:test";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";
import { ensurePluginBundles } from "../scripts/ensure-plugin-bundles.ts";

const bundlePath = fileURLToPath(new URL("../plugins/opencode/gui/init.js", import.meta.url));
const plain = (value: unknown) => JSON.parse(JSON.stringify(value)) as unknown;

before(async () => {
  await ensurePluginBundles();
});

function fakeTimers() {
  let now = 0;
  let nextId = 1;
  const timers = new Map<number, { at: number; every?: number; fn: () => void }>();
  const setTimeoutFn = (fn: () => void, ms = 0) => {
    const id = nextId++;
    timers.set(id, { at: now + Math.max(0, ms), fn });
    return id;
  };
  const setIntervalFn = (fn: () => void, ms = 0) => {
    const id = nextId++;
    const every = Math.max(1, ms);
    timers.set(id, { at: now + every, every, fn });
    return id;
  };
  const clear = (id?: number | null) => {
    if (typeof id === "number") timers.delete(id);
  };
  const advance = (ms: number) => {
    now += ms;
    for (let ran = 0; ran < 1000; ran += 1) {
      const due = [...timers.entries()]
        .filter(([, timer]) => timer.at <= now)
        .sort((left, right) => left[1].at - right[1].at)[0];
      if (!due) return;
      const [id, timer] = due;
      if (timer.every) timer.at += timer.every;
      else timers.delete(id);
      timer.fn();
    }
  };
  return {
    now: () => now,
    setTimeout: setTimeoutFn,
    setInterval: setIntervalFn,
    clearTimeout: clear,
    clearInterval: clear,
    advance,
  };
}

function fakeSignal() {
  let version = 0;
  const callbacks = new Set<(...args: unknown[]) => void>();
  return {
    Version: () => version,
    Fire: (...args: unknown[]) => {
      version += 1;
      for (const callback of callbacks) callback(...args);
    },
    Connect: (callback: (...args: unknown[]) => void) => {
      callbacks.add(callback);
      return { Connected: true, Disconnect: () => callbacks.delete(callback) };
    },
    Once: (callback: (...args: unknown[]) => void) => {
      const connection = {
        Connected: true,
        Disconnect: () => callbacks.delete(wrapper),
      };
      const wrapper = (...args: unknown[]) => {
        callbacks.delete(wrapper);
        connection.Connected = false;
        callback(...args);
      };
      callbacks.add(wrapper);
      return connection;
    },
    Wait: () =>
      new Promise((resolve) => {
        const wrapper = (...args: unknown[]) => resolve(args[0]);
        callbacks.add(wrapper);
      }),
  };
}

interface UiNode {
  type: string;
  args: unknown[];
}

const collectNodes = (root: unknown, found: UiNode[] = []): UiNode[] => {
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

test("the built panel registers its contributions and drives index, command and event flows", async () => {
  const timers = fakeTimers();
  const deferred: (() => void)[] = [];
  const abort = new AbortController();
  const task = {
    signal: abort.signal,
    spawn(callback: (...args: unknown[]) => unknown, ...args: unknown[]) {
      try {
        const result = callback(...args);
        void Promise.resolve(result).catch(() => {});
      } catch {
        return { cancel() {} };
      }
      return { cancel() {} };
    },
    defer(callback: (...args: unknown[]) => unknown, ...args: unknown[]) {
      deferred.push(() => {
        callback(...args);
      });
      return { cancel() {} };
    },
    delay(seconds: number, callback: (...args: unknown[]) => unknown, ...args: unknown[]) {
      const id = timers.setTimeout(() => {
        callback(...args);
      }, seconds * 1000);
      return { cancel: () => timers.clearTimeout(id) };
    },
    wait(seconds = 0) {
      return new Promise((resolve) => {
        timers.setTimeout(() => resolve(seconds), seconds * 1000);
      });
    },
    cancel() {},
  };
  const flushDeferred = () => {
    while (deferred.length > 0) deferred.shift()?.();
  };
  const flush = async () => {
    for (let index = 0; index < 20; index += 1) await Promise.resolve();
  };

  const listEntries = [
    { artifactId: "a", title: "Alpha", kind: "html", at: "2026-11-08T12:00:00Z", action: "created" },
    { artifactId: "b", title: "Beta", kind: "doc", at: "2026-11-08T11:00:00Z", action: "updated" },
  ];
  const rpcCalls: { rpcId: string; method: string; input: unknown; options: unknown }[] = [];
  let eventCallback: ((event: unknown) => void) | undefined;
  const connected = fakeSignal();
  const server = {
    Connected: connected,
    OnEvent(prefix: string, options: unknown) {
      assert.equal(prefix, "rpc.artiflow.associated.written");
      assert.deepEqual(plain(options), { server: "local" });
      return {
        Connect(callback: (event: unknown) => void) {
          eventCallback = callback;
          return { Connected: true, Disconnect() {} };
        },
      };
    },
    async RpcAsync(rpcId: string, method: string, input: unknown, options: unknown) {
      rpcCalls.push({ rpcId, method, input, options });
      if (method === "config.url")
        return { ok: true, status: 200, json: { output: { url: "https://artiflow.example" } }, text: "" };
      if (method === "associated.list") return { ok: true, status: 200, json: { output: listEntries }, text: "" };
      if (method === "viewer.opened") return { ok: true, status: 200, json: { output: { accepted: true } }, text: "" };
      if (method === "viewer.embedUrl")
        return {
          ok: true,
          status: 200,
          json: { output: { url: "https://artiflow.example/api/viewer/exchange#code=1" } },
          text: "",
        };
      if (method === "viewer.metadata")
        return {
          ok: true,
          status: 200,
          json: {
            output: {
              metadata: {
                artifactId: "a",
                revisionId: "rev-1",
                revisionNumber: 1,
                kind: "html",
                sha256: "bytes",
                sizeBytes: 12,
              },
            },
          },
          text: "",
        };
      if (method === "viewer.attached")
        return { ok: true, status: 200, json: { output: { attached: true } }, text: "" };
      if (method === "viewer.consent") return { ok: true, status: 200, json: { output: { ok: true } }, text: "" };
      return { ok: false, status: 404, text: "unknown method", error: "unknown method" };
    },
  };
  const embedOptions: {
    url?: string;
    width?: number;
    height?: number;
  }[] = [];
  const embedsCreated: string[] = [];
  const embedsClosed: string[] = [];
  const embedsReloaded: string[] = [];
  const embedsNavigated: { id: string; url: string }[] = [];
  const embedsEvaluated: { id: string; js: string }[] = [];
  const embedStates = new Map<
    string,
    { status: string; url: string; title: string; loading: boolean; canGoBack: boolean; canGoForward: boolean }
  >();
  let embedNextId = 1;
  let embedEvalResult: unknown = { state: "pending", artifact: undefined, open: undefined };
  let embedEvalError = false;
  const embedsChanged = fakeSignal();
  const embedsService = {
    Available: () => true,
    async CreateAsync(options: { url?: string; width?: number; height?: number }) {
      embedOptions.push(options);
      const id = `embed-${embedNextId++}`;
      embedsCreated.push(id);
      embedStates.set(id, {
        status: "loading",
        url: options.url ?? "",
        title: "",
        loading: false,
        canGoBack: false,
        canGoForward: false,
      });
      return id;
    },
    Navigate(id: string, url: string) {
      embedsNavigated.push({ id, url });
      const state = embedStates.get(id);
      if (!state) throw new Error("gone");
      state.url = url;
      state.status = "loading";
    },
    Reload(id: string) {
      embedsReloaded.push(id);
    },
    Close(id: string) {
      embedsClosed.push(id);
      embedStates.delete(id);
    },
    State(id: string) {
      const state = embedStates.get(id);
      if (!state) throw new Error("gone");
      return { ...state };
    },
    async EvalAsync(id: string, js: string) {
      embedsEvaluated.push({ id, js });
      if (!embedStates.has(id)) throw new Error("gone");
      if (embedEvalError) throw new Error("eval failed");
      return embedEvalResult;
    },
    Changed: embedsChanged,
    Message: fakeSignal(),
  };
  const localSession = {
    id: "s",
    serverId: "local",
    directory: "/workspace",
    title: "Session",
    busy: false,
    version: 1,
    messagesVersion: 0,
    cost: 0,
  };
  let routed: typeof localSession | null = null;
  const routedChanged = fakeSignal();
  const sessions = {
    List: () => [localSession],
    Routed: () => routed,
    RoutedChanged: routedChanged,
  };
  const layoutCalls: { panelId: string; options: unknown }[] = [];
  const layout = {
    OpenPanel(panelId: string, options?: unknown) {
      layoutCalls.push({ panelId, options });
    },
    PanelState: (panelId: string) => (panelId === `artiflow:${panelProps.instance}` ? "visible" : "closed"),
  };
  const openedUrls: string[] = [];
  const system = {
    OpenExternal(url: string) {
      openedUrls.push(url);
    },
  };
  const toasts: { title?: string; description?: string }[] = [];
  const toast = {
    Show(spec: { title?: string; description?: string }) {
      toasts.push(spec);
      return { Dismiss() {}, Update() {} };
    },
    Info() {
      return { Dismiss() {}, Update() {} };
    },
    Success() {
      return { Dismiss() {}, Update() {} };
    },
    Error() {
      return { Dismiss() {}, Update() {} };
    },
  };
  const storeValues = new Map<
    string,
    { Get: () => unknown; Set: (value: unknown) => void; Version: () => number; Changed: unknown }
  >();
  const store = {
    Value<T>(name: string, initial: T) {
      if (!storeValues.has(name)) {
        let value: unknown = initial;
        let version = 0;
        const changed = fakeSignal();
        storeValues.set(name, {
          Get: () => value,
          Set: (next: unknown) => {
            value = next;
            version += 1;
            changed.Fire(next);
          },
          Version: () => version,
          Changed: changed,
        });
      }
      return storeValues.get(name) as {
        Get: () => T;
        Set: (value: T) => void;
        Version: () => number;
        Changed: unknown;
      };
    },
  };
  const services: Record<string, unknown> = {
    Server: server,
    Sessions: sessions,
    Layout: layout,
    System: system,
    Toast: toast,
    Store: store,
    Embeds: embedsService,
  };
  const panels: {
    id?: string;
    render?: (view: unknown, props: unknown) => unknown;
    list?: (id: string, open: string[]) => unknown;
    onClose?: (props: unknown) => void;
  }[] = [];
  const commands: { id?: string; run?: () => unknown }[] = [];
  const settingsPages: { id?: string }[] = [];
  const ctx = {
    id: "artiflow",
    half: "window",
    contract: "1.22",
    options: {},
    CreateSignal: () => fakeSignal(),
    GetService(name: string) {
      return services[name];
    },
    services,
    AddPanel(spec: {
      id?: string;
      render?: (view: unknown, props: unknown) => unknown;
      list?: (id: string, open: string[]) => unknown;
      onClose?: (props: unknown) => void;
    }) {
      panels.push(spec);
      return { Withdraw() {}, Refresh() {} };
    },
    AddCommand(spec: { id?: string; run?: () => unknown }) {
      commands.push(spec);
      return { Withdraw() {}, Refresh() {} };
    },
    AddSettingsPage(spec: { id?: string }) {
      settingsPages.push(spec);
      return { Withdraw() {}, Refresh() {} };
    },
  };

  const ui = new Proxy(
    {},
    {
      get(_target, property) {
        return (...args: unknown[]) => ({ type: String(property), args });
      },
    },
  );
  const pluginLibrary = {
    contract: "1.22",
    defineWindow(setup: (context: unknown) => void) {
      return { setup };
    },
    defineApp() {
      return {};
    },
  };
  const context = createContext({
    module: { exports: {} as unknown },
    exports: {},
    require(specifier: string) {
      if (specifier === "@opencode/plugin") return pluginLibrary;
      if (specifier === "@opencode/ui") return ui;
      throw new Error(`unexpected require: ${specifier}`);
    },
    task,
    console,
    URL,
    AbortController,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
  });
  runInContext(readFileSync(bundlePath, "utf8"), context, { filename: bundlePath });
  const exported = context.module.exports as { default?: { setup?: (activeContext: unknown) => void } };
  assert.equal(typeof exported.default?.setup, "function");
  exported.default?.setup?.(ctx);

  assert.equal(panels.length, 1);
  assert.equal(panels[0]?.id, "main");
  assert.equal(commands.length, 1);
  assert.equal(commands[0]?.id, "artiflow");
  assert.equal(settingsPages.length, 1);
  assert.equal(settingsPages[0]?.id, "artiflow");
  await flush();
  assert.deepEqual(plain(rpcCalls), []);
  routed = localSession;
  routedChanged.Fire(localSession);
  await flush();
  assert.deepEqual(plain(rpcCalls.map(({ method, options }) => ({ method, options }))), [
    { method: "config.url", options: { server: "local", directory: "/workspace" } },
  ]);

  const view = {
    dark: false,
    reducedMotion: false,
    Memo: (_key: string, _version: unknown, build: () => unknown) => build(),
    Handler: (callback: unknown) => callback,
  };
  const panelProps = {
    sessionId: "s",
    directory: "/workspace",
    instance: "index",
    active: true,
    placement: "side",
    width: 600,
    height: 400,
  };
  const renderPanel = () => panels[0]?.render?.(view, panelProps);
  renderPanel();
  flushDeferred();
  await flush();
  const rendered = renderPanel();
  const buttons = collectNodes(rendered).filter((node) => {
    if (node.type !== "frame") return false;
    const props = node.args[0] as { role?: string } | undefined;
    return props?.role === "button";
  });
  assert.equal(buttons.length, 2);
  assert.deepEqual(
    buttons.map((node) => (node.args[0] as { label?: string }).label),
    ["Alpha", "Beta"],
  );
  const firstCard = buttons[0]?.args[0] as { onPress?: () => void };
  firstCard.onPress?.();
  assert.deepEqual(plain(layoutCalls.at(-1)), {
    panelId: "main",
    options: { sessionId: "s", instance: "artifact:a", mode: "select" },
  });

  await commands[0]?.run?.();
  assert.equal(openedUrls.at(-1), "https://artiflow.example/library");

  assert.ok(eventCallback);
  eventCallback({
    type: "rpc.artiflow.associated.written",
    data: { sessionID: "s", artifactId: "c", title: "Gamma", kind: "html", action: "created" },
    serverId: "local",
    directory: "/workspace",
  });
  assert.deepEqual(plain(layoutCalls.at(-1)), {
    panelId: "main",
    options: { sessionId: "s", instance: "artifact:c", background: true },
  });
  assert.equal(toasts.length, 1);
  assert.equal(toasts[0]?.title, "Artiflow: artifact created");
  await flush();
  assert.equal(toasts.length, 1);

  const artifactProps = { ...panelProps, instance: "artifact:a" };
  panelProps.instance = "artifact:a";
  const firstArtifactRender = renderPanel();
  collectNodes(firstArtifactRender);
  flushDeferred();
  await flush();
  assert.equal(rpcCalls.filter((call) => call.method === "viewer.embedUrl").length, 1);
  assert.equal(embedsCreated.length, 1);
  assert.equal(embedOptions[0]?.url, "https://artiflow.example/api/viewer/exchange#code=1");
  assert.equal(typeof embedOptions[0]?.width, "number");
  assert.equal(typeof embedOptions[0]?.height, "number");
  const embeddedRender = renderPanel();
  const embedNodes = collectNodes(embeddedRender).filter((node) => node.type === "embed");
  assert.equal(embedNodes.length, 1);
  const embedNode = embedNodes[0]!;
  assert.equal((embedNode.args[0] as { embed: string }).embed, "embed-1");
  assert.equal((embedNode.args[0] as { label: string }).label, "Alpha");

  embedEvalResult = { state: "login", artifact: "a", open: undefined };
  timers.advance(500);
  await flush();
  timers.advance(500);
  await flush();
  assert.equal(rpcCalls.filter((call) => call.method === "viewer.embedUrl").length, 2);
  assert.equal(embedsCreated.length, 1);
  assert.deepEqual(embedsNavigated.at(-1), {
    id: "embed-1",
    url: "https://artiflow.example/api/viewer/exchange#code=1",
  });
  const signInRender = renderPanel();
  const signInNodes = collectNodes(signInRender);
  assert.ok(
    signInNodes.some((node) => node.type === "text" && node.args[0] === "Sign in to Artiflow to view this artifact."),
  );
  assert.ok(
    signInNodes.some(
      (node) => node.type === "button" && (node.args[0] as { text: string }).text === "Sign in to Artiflow",
    ),
  );
  assert.ok(
    signInNodes.some((node) => node.type === "button" && (node.args[0] as { text: string }).text === "Open in browser"),
  );
  assert.equal(signInNodes.filter((node) => node.type === "embed").length, 0);

  panels[0]?.onClose?.({ ...artifactProps, active: false });
  assert.deepEqual(embedsClosed, ["embed-1"]);

  const attachedCall = rpcCalls.find((call) => call.method === "viewer.attached");
  assert.equal(typeof (attachedCall?.input as { clientId?: string } | undefined)?.clientId, "string");

  abort.abort();
});
