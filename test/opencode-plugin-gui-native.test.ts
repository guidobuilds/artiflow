import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test, { before } from "node:test";
import { ensurePluginBundles } from "../scripts/ensure-plugin-bundles.ts";
import { createAssociationOpener } from "../plugins/opencode/src/association-open.ts";

before(async () => {
  await ensurePluginBundles();
});

function scheduler() {
  let now = 0;
  let tasks: { at: number; fn: () => void; cancelled: boolean }[] = [];
  const schedule = (fn: () => void, ms: number) => {
    const task = { at: now + ms, fn, cancelled: false };
    tasks.push(task);
    return () => {
      task.cancelled = true;
    };
  };
  const advance = (ms: number) => {
    now += ms;
    for (;;) {
      const next = tasks
        .filter((task) => !task.cancelled && task.at <= now)
        .sort((left, right) => left.at - right.at)[0];
      if (!next) return;
      tasks = tasks.filter((task) => task !== next);
      next.fn();
    }
  };
  return { schedule, now: () => now, advance };
}

function host(
  options: {
    panelState?: string | ((key: string) => string);
    acceptOpening?: boolean;
    acceptPanel?: boolean;
    throwPanel?: boolean;
    server?: {
      attached(input: { attached: boolean; clientId?: string }): { attached: boolean };
      opened(input: { phase: string; [key: string]: unknown }): { accepted: boolean } | Promise<{ accepted: boolean }>;
    };
  } = {},
) {
  const definitions = new Map<string, unknown>();
  const opens: unknown[] = [];
  const closedTabs: unknown[] = [];
  const viewerOpens: unknown[] = [];
  const disposed: unknown[] = [];
  const attachCalls: boolean[] = [];
  const attachInputs: { attached: boolean; clientId?: string }[] = [];
  const openedCalls: { phase: string; [key: string]: unknown }[] = [];
  const order: string[] = [];
  const timers = new Map<number, () => void>();
  let timerId = 0;
  const tickTimers = (limit = 200) => {
    for (let count = 0; count < limit && timers.size > 0; count++) {
      const [id, callback] = timers.entries().next().value as [number, () => void];
      timers.delete(id);
      callback();
    }
  };
  let listenerRegistered = false;
  const persisted = {
    value: { mode: "grid" },
    set(value: { mode: string }) {
      this.value = value;
    },
  };
  const session = { key: "server:session", id: "s", server: { builtin: true, connected: true } };
  let written: (event: unknown) => void = () => {};
  const entries = [{ artifactId: "a", title: "Alpha", kind: "html", at: new Date().toISOString(), action: "created" }];
  const bridge = {
    config: async () => ({ base: "https://a.example", error: null }),
    open: async (input: unknown) => {
      viewerOpens.push(input);
      return "embed";
    },
    dispose: async (input: unknown) => {
      disposed.push(input);
    },
    state: () => ({ views: [] }),
    show: async () => {},
  };
  const rpc = {
    "associated.list": async () => entries,
    "viewer.token": async () => "access",
    "viewer.attached": async (input: { attached: boolean; clientId?: string }) => {
      attachCalls.push(input.attached);
      attachInputs.push(input);
      order.push(`attach:${input.attached}`);
      return options.server ? options.server.attached(input) : { attached: input.attached };
    },
    "viewer.opened": async (input: { phase: string; [key: string]: unknown }) => {
      openedCalls.push(input);
      if (input.phase === "panel" && options.throwPanel) throw new Error("viewer.opened unavailable");
      if (options.server) return options.server.opened(input);
      const accepted =
        input.phase === "opening"
          ? (options.acceptOpening ?? true)
          : input.phase === "panel"
            ? (options.acceptPanel ?? true)
            : true;
      return { accepted };
    },
    events: {
      on: (_name: string, callback: typeof written) => {
        listenerRegistered = true;
        order.push("subscribe");
        written = callback;
        return () => {};
      },
    },
  };
  const context = {
    id: "artiflow",
    signal: new AbortController().signal,
    main: () => bridge,
    storage: {
      store: (key: string) => {
        assert.equal(key, "index-layout");
        return persisted;
      },
    },
    client: { rpc: () => rpc },
    sessions: { list: () => [session] },
    layout: {
      open: (...args: unknown[]) => {
        opens.push(args);
      },
      close: (...args: unknown[]) => {
        closedTabs.push(args);
      },
      ...(options.panelState === "missing"
        ? {}
        : {
            state: (key: string) => {
              if (options.panelState === "throw") throw new Error("layout unavailable");
              return typeof options.panelState === "function"
                ? options.panelState(key)
                : (options.panelState ?? "visible");
            },
          }),
    },
    toast: { show: () => {} },
    system: { openExternal: async () => {} },
    ui: { Icon: () => {} },
    embeds: { View: () => {} },
    add: (kind: string, definition: unknown) => {
      definitions.set(kind, definition);
    },
  };
  const solid = {
    createSignal: (initial: unknown) => {
      let value = initial;
      return [
        () => value,
        (next: unknown) => {
          value = typeof next === "function" ? next(value) : next;
        },
      ];
    },
    createResource: (load: () => Promise<unknown>) => {
      let value: unknown;
      void load().then((result) => {
        value = result;
      });
      return [() => value];
    },
    createEffect: (effect: () => void) => effect(),
    createMemo: <T>(memo: () => T) => memo,
    onCleanup: () => {},
    untrack: <T>(fn: () => T) => fn(),
    Show: "Show",
    For: "For",
  };
  const schema = new Proxy(
    {},
    {
      get:
        () =>
        (..._args: unknown[]) => ({}),
    },
  );
  const exports = {} as { default: { setup: (context: unknown) => (() => void) | void } };
  runInNewContext(readFileSync(new URL("../plugins/opencode/dist/gui.cjs", import.meta.url), "utf8"), {
    exports,
    URL,
    console,
    setTimeout: (callback: () => void) => {
      const id = ++timerId;
      timers.set(id, callback);
      return id;
    },
    clearTimeout: (id: number) => {
      timers.delete(id);
    },
    setInterval: () => 1,
    clearInterval: () => {},
    require(name: string) {
      if (name === "solid-js/web")
        return {
          template: () => () => ({}),
          delegateEvents: () => {},
          createComponent: (component: unknown, props: unknown) => ({ component, props }),
        };
      if (name === "solid-js") return solid;
      if (name === "effect") return { Schema: schema };
      if (name === "@opencode/plugin/gui")
        return {
          Plugin: { define: (definition: unknown) => definition },
          Ipc: { define: (definition: unknown) => definition },
          Command: "Command",
          Panel: "Panel",
          SettingsPage: "SettingsPage",
          usePlugin: () => context,
          usePanel: () => ({ visible: () => true }),
        };
      if (["electron", "node:crypto", "node:path"].includes(name)) return {};
      throw new Error(`Unexpected module ${name}`);
    },
  });
  const cleanup = exports.default.setup(context);
  const panel = definitions.get("Panel") as {
    list: (input: unknown) => unknown[];
    focus: (input: unknown) => unknown;
    restore: (input: unknown) => unknown;
    closed: (input: unknown) => unknown;
    render: (input: unknown) => unknown;
  };
  const input = (id: string) => ({ session: { ...session }, tab: { id, title: "Alpha" }, screen: {} });
  const flush = async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  };
  return {
    panel,
    input,
    session,
    opens,
    closedTabs,
    viewerOpens,
    disposed,
    attachCalls,
    attachInputs,
    openedCalls,
    order,
    listenerReady: () => listenerRegistered,
    cleanup,
    persisted,
    flush,
    tickTimers,
    deliver: (data: unknown) => written({ data }),
    write: (artifactId: string, overrides: Record<string, unknown> = {}) =>
      written({
        data: {
          sessionID: "s",
          artifactId,
          title: artifactId,
          kind: "html",
          action: "updated",
          ...overrides,
        },
      }),
    request: (artifactId: string, overrides: Record<string, unknown> = {}) =>
      written({
        data: {
          sessionID: "s",
          artifactId,
          title: artifactId,
          kind: "markdown",
          action: "created",
          requestId: `open-${artifactId}`,
          ...overrides,
        },
      }),
  };
}

const plain = (value: unknown) => JSON.parse(JSON.stringify(value));

test("built GUI subscribes before announcing attachment and detaches when it unmounts", async () => {
  const h = host();
  await h.flush();
  assert.deepEqual(h.attachCalls, [true]);
  assert.ok(h.listenerReady());
  assert.deepEqual(h.order, ["subscribe", "attach:true"]);
  assert.equal(typeof h.attachInputs[0]?.clientId, "string");
  assert.ok(h.attachInputs[0]?.clientId);
  h.cleanup?.();
  await h.flush();
  assert.deepEqual(h.attachCalls, [true, false]);
  assert.equal(h.attachInputs[1]?.clientId, h.attachInputs[0]?.clientId);
});

test("built GUI calls host select once for new writes, but reloads existing tabs without any layout call", async () => {
  const h = host();
  h.panel.list({ session: h.session, screen: {}, open: ["artifact:a"] });
  h.write("a");
  await h.flush();
  assert.equal(h.opens.length, 0);
  assert.deepEqual(plain(h.viewerOpens), [
    { key: '["server:session","artifact:a"]', artifactId: "a", token: "access", reload: true },
  ]);
  h.write("new");
  await h.flush();
  assert.equal(h.opens.length, 1);
  assert.deepEqual(plain(h.opens[0]), ["artiflow:artifact:new", h.session, { tab: "select", background: true }]);
  assert.equal(h.viewerOpens.length, 1);
});

test("built panel reconstructs stable native tabs from keys and closes/restores through the host", async () => {
  const h = host();
  h.panel.focus(h.input("index"));
  await h.flush();
  const tabs = h.panel.list({ session: { ...h.session }, screen: {}, open: ["artifact:a"] });
  assert.deepEqual(
    plain(
      tabs.map((raw: unknown) => {
        const tab = raw as { id: string; title: string; pinned: boolean; closable: boolean; group: string };
        return {
          id: tab.id,
          title: tab.title,
          pinned: tab.pinned,
          closable: tab.closable,
          group: tab.group,
        };
      }),
    ),
    [
      { id: "index", title: "Artifacts", pinned: true, closable: false, group: "artifacts" },
      { id: "artifact:a", title: "Alpha", closable: "hover", group: "artifacts" },
    ],
  );
  assert.equal(typeof (tabs[1] as { label?: unknown }).label, "function");
  assert.equal(h.panel.list({ session: { ...h.session }, screen: {}, open: ["artifact:a"] })[1], tabs[1]);
  assert.deepEqual(plain(h.panel.closed(h.input("artifact:a"))), { title: "Alpha", icon: "globe", data: "a" });
  assert.deepEqual(plain(h.disposed), [{ key: '["server:session","artifact:a"]' }]);
  h.panel.restore({ ...h.input("artifact:a"), id: "artifact:a", data: "a" });
  assert.deepEqual(plain(h.opens), [["artiflow:artifact:a", h.session, { tab: "select" }]]);
  assert.equal(h.panel.closed(h.input("index")), false);
});

test("index persists layout, opens cards via host select, and never requests an embed", async () => {
  const h = host();
  const render = h.panel.render(h.input("index")) as {
    props: { fallback: { props: { mode: string; onMode: (m: string) => void; onOpen: (id: unknown) => void } } };
  };
  const index = render.props.fallback;
  assert.equal(index.props.mode, "grid");
  index.props.onMode("list");
  assert.deepEqual(plain(h.persisted.value), { mode: "list" });
  assert.equal(index.props.mode, "list");
  index.props.onOpen({ artifactId: "a" });
  index.props.onOpen({ artifactId: "a" });
  assert.deepEqual(plain(h.opens), [
    ["artiflow:artifact:a", h.session, { tab: "select" }],
    ["artiflow:artifact:a", h.session, { tab: "select" }],
  ]);
  await h.flush();
  assert.equal(h.viewerOpens.length, 0);
});

test("a requested open selects the matching session panel visibly before the host accepts it", async () => {
  const h = host();
  h.request("new");
  await h.flush();
  await h.flush();
  assert.equal(h.opens.length, 1);
  assert.deepEqual(plain(h.opens[0]), ["artiflow:artifact:new", h.session, { tab: "select" }]);
  assert.deepEqual(
    h.openedCalls.map((call) => call.phase),
    ["opening", "panel"],
  );
  assert.equal(h.openedCalls[0]?.sessionID, "s");
  assert.equal(h.openedCalls[0]?.artifactId, "new");
  assert.equal(h.openedCalls[1]?.panel, "visible");
  assert.equal(h.openedCalls[0]?.clientId, h.attachInputs[0]?.clientId);
  assert.equal(h.openedCalls[1]?.clientId, h.attachInputs[0]?.clientId);
  assert.equal(h.viewerOpens.length, 0);
  assert.equal(h.closedTabs.length, 0);
});

test("a requested open for another session never claims or selects a panel", async () => {
  const h = host();
  h.request("foreign", { sessionID: "other-session" });
  await h.flush();
  assert.deepEqual(h.openedCalls, []);
  assert.deepEqual(h.opens, []);
});

test("a late requested open rejected before opening leaves no panel and no browser duplicate", async () => {
  const h = host({ acceptOpening: false });
  h.request("late");
  await h.flush();
  await h.flush();
  assert.deepEqual(
    h.openedCalls.map((call) => call.phase),
    ["opening"],
  );
  assert.deepEqual(h.opens, []);
  assert.equal(h.viewerOpens.length, 0);
});

test("a panel still loading is confirmed only once it is visible without waiting for page load", async () => {
  let reads = 0;
  const h = host({
    panelState: () => {
      reads += 1;
      return reads === 1 ? "closed" : "visible";
    },
  });
  h.request("loading");
  await h.flush();
  h.tickTimers(1);
  await h.flush();
  await h.flush();
  assert.deepEqual(
    h.openedCalls.map((call) => call.phase),
    ["opening", "panel"],
  );
  assert.equal(h.openedCalls[1]?.panel, "visible");
  assert.ok(reads >= 2);
});

test("an active hidden pane is not accepted as visible", async () => {
  const h = host({ panelState: "active" });
  h.request("hidden");
  await h.flush();
  h.tickTimers(200);
  await h.flush();
  await h.flush();
  assert.deepEqual(
    h.openedCalls.map((call) => call.phase),
    ["opening", "failed"],
  );
});

test("missing or throwing layout state never confirms a panel", async () => {
  for (const panelState of ["missing", "throw"] as const) {
    const h = host({ panelState });
    h.request("unavailable");
    await h.flush();
    await h.flush();
    assert.deepEqual(
      h.openedCalls.map((call) => call.phase),
      ["opening", "failed"],
    );
    assert.equal(h.opens.length, 1);
  }
});

test("a panel that never becomes available reports failure instead of confirming loading", async () => {
  const h = host({ panelState: "closed" });
  h.request("stuck");
  await h.flush();
  h.tickTimers(200);
  await h.flush();
  await h.flush();
  assert.deepEqual(
    h.openedCalls.map((call) => call.phase),
    ["opening", "failed"],
  );
  assert.equal(h.opens.length, 1);
});

test("an expired or rejected panel acknowledgement leaves the visible tab alone", async () => {
  const h = host({ acceptPanel: false });
  h.request("raced");
  await h.flush();
  await h.flush();
  assert.deepEqual(
    h.openedCalls.map((call) => call.phase),
    ["opening", "panel"],
  );
  assert.equal(h.opens.length, 1);
  assert.deepEqual(h.closedTabs, []);
  assert.deepEqual(h.disposed, []);
});

test("a transient panel RPC failure leaves the opened tab in place", async () => {
  const h = host({ throwPanel: true });
  h.request("transient");
  await h.flush();
  await h.flush();
  assert.equal(h.opens.length, 1);
  assert.deepEqual(
    h.openedCalls.map((call) => call.phase),
    ["opening", "panel"],
  );
  assert.deepEqual(h.closedTabs, []);
  assert.deepEqual(h.disposed, []);
});

test("an explicit rejection never closes an existing user tab", async () => {
  const h = host({ acceptPanel: false });
  h.panel.list({ session: h.session, screen: {}, open: ["artifact:existing"] });
  h.request("existing");
  await h.flush();
  await h.flush();
  assert.equal(h.opens.length, 1);
  assert.deepEqual(plain(h.opens[0]), ["artiflow:artifact:existing", h.session, { tab: "select" }]);
  assert.deepEqual(plain(h.viewerOpens), [
    { key: '["server:session","artifact:existing"]', artifactId: "existing", token: "access", reload: true },
  ]);
  assert.deepEqual(h.closedTabs, []);
  assert.deepEqual(h.disposed, []);
});

test("a requested open selects and reloads an existing tab, then confirms its visible panel", async () => {
  const h = host();
  h.panel.list({ session: h.session, screen: {}, open: ["artifact:new"] });
  h.request("new");
  await h.flush();
  await h.flush();
  assert.equal(h.opens.length, 1);
  assert.deepEqual(plain(h.opens[0]), ["artiflow:artifact:new", h.session, { tab: "select" }]);
  assert.deepEqual(plain(h.viewerOpens), [
    { key: '["server:session","artifact:new"]', artifactId: "new", token: "access", reload: true },
  ]);
  assert.deepEqual(
    h.openedCalls.map((call) => call.phase),
    ["opening", "panel"],
  );
  assert.equal(h.closedTabs.length, 0);
});

test("a GUI claim survives a later emit rejection while the panel acknowledgement is delayed", async () => {
  const browserOpens: string[] = [];
  let deliver: (data: unknown) => void = () => {};
  let rejectEmit!: (error: Error) => void;
  let resolvePanel!: () => void;
  let markPanel!: () => void;
  const panelStarted = new Promise<void>((resolve) => {
    markPanel = resolve;
  });
  const opener = createAssociationOpener({
    emitEvent: (value, requestId) => {
      deliver(requestId ? { ...value, requestId } : value);
      return new Promise<void>((_resolve, reject) => {
        rejectEmit = reject;
      });
    },
    openExternal: async (url) => {
      browserOpens.push(url);
    },
    viewerUrl: (artifactId) => `https://artifacts.example/artifact/${artifactId}`,
    confirmationTimeoutMs: 1_000,
    panelTimeoutMs: 2_000,
  });
  const h = host({
    server: {
      attached: (input) => opener.attached(input),
      opened: (input) => {
        if (input.phase === "panel") {
          markPanel();
          return new Promise((resolve) => {
            resolvePanel = () => resolve(opener.confirm(input as never));
          });
        }
        return opener.confirm(input as never);
      },
    },
  });
  deliver = h.deliver;
  await h.flush();
  const pending = opener(
    { sessionID: "s", artifactId: "a", title: "A", kind: "markdown", action: "created" },
    "generation_start",
  );
  await panelStarted;
  await h.flush();
  assert.equal(h.opens.length, 1);
  rejectEmit(new Error("emit failed after claim"));
  await h.flush();
  assert.deepEqual(browserOpens, []);
  assert.deepEqual(h.closedTabs, []);
  resolvePanel();
  await h.flush();
  await h.flush();
  assert.equal(await pending, "gui");
  assert.deepEqual(browserOpens, []);
  assert.deepEqual(h.closedTabs, []);
  assert.deepEqual(h.disposed, []);
  assert.equal(h.opens.length, 1);
});

test("a panel acknowledgement after claim expiry is rejected without closing the visible tab", async () => {
  const timer = scheduler();
  const browserOpens: string[] = [];
  let deliver: (data: unknown) => void = () => {};
  let resolvePanel!: () => void;
  let markPanel!: () => void;
  const panelStarted = new Promise<void>((resolve) => {
    markPanel = resolve;
  });
  const opener = createAssociationOpener({
    emitEvent: (value, requestId) => {
      deliver(requestId ? { ...value, requestId } : value);
      return Promise.resolve();
    },
    openExternal: async (url) => {
      browserOpens.push(url);
    },
    viewerUrl: (artifactId) => `https://artifacts.example/artifact/${artifactId}`,
    confirmationTimeoutMs: 100,
    panelTimeoutMs: 200,
    presenceTtlMs: 300,
    now: timer.now,
    schedule: timer.schedule,
  });
  const h = host({
    server: {
      attached: (input) => opener.attached(input),
      opened: (input) => {
        if (input.phase === "panel") {
          markPanel();
          return new Promise((resolve) => {
            resolvePanel = () => resolve(opener.confirm(input as never));
          });
        }
        return opener.confirm(input as never);
      },
    },
  });
  deliver = h.deliver;
  await h.flush();
  const pending = opener(
    { sessionID: "s", artifactId: "late", title: "Late", kind: "markdown", action: "created" },
    "generation_start",
  );
  await panelStarted;
  await h.flush();
  assert.equal(h.opens.length, 1);
  timer.advance(200);
  assert.equal(await pending, "none");
  assert.deepEqual(browserOpens, []);
  resolvePanel();
  await h.flush();
  await h.flush();
  assert.deepEqual(browserOpens, []);
  assert.equal(h.opens.length, 1);
  assert.deepEqual(h.closedTabs, []);
  assert.deepEqual(h.disposed, []);
});
