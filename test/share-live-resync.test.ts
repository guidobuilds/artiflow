import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";

import { SHARE_CANVAS_LIVE_SCRIPT } from "../apps/api/src/viewer/share-canvas-live-script.ts";
import { SHARE_LIVE_SCRIPT } from "../apps/api/src/viewer/share-live-script.ts";

type Kind = "markdown" | "canvas";
type Reply = { status: number; body?: unknown } | "offline";
type Timer = { at: number; run: () => void; every: number | null };
type Listener = (event: Record<string, unknown>) => void;

const CONFIG = { snapshotUrl: "/snapshot", eventsUrl: "/events", fragmentUrl: "/fragment", metaUrl: "/meta" };
const RETRY_BURST = 8;

const tick = async () => {
  for (let turn = 0; turn < 30; turn += 1) await Promise.resolve();
};

const generationOf = (seq: number, status = "active") => ({
  progressSeq: seq,
  shareableSeq: seq,
  generation: {
    sessionId: "s",
    status,
    activity: status === "active" ? "working" : "idle",
    shareableSeq: seq,
    currentIntent: status === "active" ? { label: "B", reservationId: "b" } : null,
    reservations: [
      { id: "a", label: "A", state: seq > 0 ? "completed" : "pending" },
      { id: "b", label: "B", state: status === "completed" ? "completed" : "pending" },
    ],
  },
});

const fragmentOf = (kind: Kind, seq: number) => ({
  status: 200,
  body:
    kind === "markdown"
      ? { shareableSeq: seq, current: true, html: `seq ${seq}` }
      : { shareableSeq: seq, current: true, surface: `seq ${seq}`, index: "", w: 1, h: 1, x: 0, y: 0 },
});

class FakeNode {
  readonly dataset: Record<string, string> = {};
  readonly listeners = new Map<string, Listener[]>();
  readonly classList = { add() {}, remove() {}, contains: () => false };
  hidden = true;
  textContent = "";
  className = "";
  shown = "";
  swaps = 0;
  contentWindow: { postMessage: (message: Record<string, unknown>) => void } | null = null;
  content = { children: [] as FakeNode[], childNodes: [] as FakeNode[] };
  child: FakeNode | null = null;
  set innerHTML(value: string) {
    const node = new FakeNode();
    node.textContent = value;
    this.content = { children: [], childNodes: [node] };
  }
  querySelector(): FakeNode | null {
    return this.child;
  }
  querySelectorAll(): FakeNode[] {
    return [];
  }
  setAttribute(): void {}
  addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  removeEventListener(type: string, listener: Listener): void {
    this.listeners.set(
      type,
      (this.listeners.get(type) ?? []).filter((entry) => entry !== listener),
    );
  }
  emit(type: string, event: Record<string, unknown> = {}): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
  replaceChildren(...nodes: FakeNode[]): void {
    this.swaps += 1;
    this.shown = nodes.map((node) => node.textContent).join("");
  }
  replaceWith(node: FakeNode): void {
    this.replaceChildren(node);
  }
}

const open = async (kind: Kind, replies: { snapshot: Reply; fragment: Reply; meta: Reply }) => {
  const clock = { now: 0, next: 1 };
  const timers = new Map<number, Timer>();
  const calls: string[] = [];
  const streams: { closed: boolean; onmessage?: (event: { data: string }) => void; onerror?: () => void }[] = [];
  const page = new FakeNode();
  const bar = new FakeNode();
  const config = new FakeNode();
  const shell = new FakeNode();
  config.textContent = JSON.stringify(CONFIG);
  const states: Record<string, unknown>[] = [];
  if (kind === "canvas") {
    shell.child = page;
    page.contentWindow = {
      postMessage: (message) => {
        states.push(message);
        const update = message.update as { surface: string } | null;
        if (update !== null) {
          page.swaps += 1;
          page.shown = update.surface;
        }
      },
    };
  }
  const window = Object.assign(new FakeNode(), {
    innerHeight: 800,
    matchMedia: () => ({ matches: true }),
  });
  const document = Object.assign(new FakeNode(), {
    hidden: false,
    getElementById: (id: string) =>
      ({ "share-live-config": config, document: page, docshell: shell, "share-live": bar })[id] ?? null,
    createElement: () => new FakeNode(),
  });
  const arm = (run: () => void, ms: number, every: number | null) => {
    const id = clock.next++;
    timers.set(id, { at: clock.now + ms, run, every });
    return id;
  };
  const context = {
    window,
    document,
    location: { reload: () => calls.push("reload") },
    performance: { now: () => clock.now },
    Element: FakeNode,
    EventSource: class {
      closed = false;
      constructor() {
        streams.push(this);
      }
      close(): void {
        this.closed = true;
      }
    },
    fetch: async (url: string) => {
      const name = url.slice(1) as keyof typeof replies;
      calls.push(name);
      const reply = replies[name];
      if (reply === "offline") throw new TypeError("Failed to fetch");
      return { status: reply.status, ok: reply.status === 200, json: async () => reply.body };
    },
    setTimeout: (run: () => void, ms: number) => arm(run, ms, null),
    setInterval: (run: () => void, ms: number) => arm(run, ms, ms),
    clearTimeout: (id: number | null) => id !== null && timers.delete(id),
    clearInterval: (id: number | null) => id !== null && timers.delete(id),
  };
  vm.createContext(context);
  new vm.Script(kind === "markdown" ? SHARE_LIVE_SCRIPT : SHARE_CANVAS_LIVE_SCRIPT).runInContext(context);
  if (kind === "canvas")
    window.emit("message", {
      source: page.contentWindow,
      data: { channel: "artiflow-share-canvas", version: 1, kind: "ready" },
    });
  await tick();
  return {
    page,
    bar,
    window,
    document,
    replies,
    streams,
    states,
    timers,
    count: (name: string) => calls.filter((call) => call === name).length,
    message: async (snapshot: unknown) => {
      streams.at(-1)?.onmessage?.({ data: JSON.stringify(snapshot) });
      await tick();
    },
    advance: async (ms: number) => {
      const end = clock.now + ms;
      for (;;) {
        const due = [...timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (due === undefined) break;
        const [id, timer] = due;
        clock.now = timer.at;
        if (timer.every === null) timers.delete(id);
        else timer.at += timer.every;
        timer.run();
        await tick();
      }
      clock.now = end;
    },
  };
};

const started = (kind: Kind) =>
  open(kind, {
    snapshot: { status: 200, body: generationOf(1) },
    fragment: fragmentOf(kind, 1),
    meta: { status: 200, body: { revisionNumber: 1, sha256: "x" } },
  });

for (const kind of ["markdown", "canvas"] as const) {
  test(`${kind}: one failed fragment on the closing delivery heals by itself and lands once`, async () => {
    const run = await started(kind);
    assert.equal(run.page.shown, "seq 1");
    const swaps = run.page.swaps;
    run.replies.fragment = { status: 503, body: {} };
    await run.message(generationOf(2, "completed"));
    assert.equal(run.page.shown, "seq 1");
    assert.equal(run.streams.at(-1)?.closed, true, "the session is over, so only the retry can bring the content");
    if (kind === "canvas") {
      assert.equal(run.states.at(-1)?.target, null, "the cursor leaves even while the content is late");
      assert.equal(run.states.at(-1)?.live, false);
    }
    run.replies.fragment = fragmentOf(kind, 2);
    await run.advance(2000);
    assert.equal(run.page.shown, "seq 2");
    assert.equal(run.page.swaps, swaps + 1, "the late content is applied once");
    const asked = run.count("fragment");
    await run.advance(120_000);
    assert.equal(run.count("fragment"), asked, "nothing keeps asking once the page is current");
  });

  test(`${kind}: a long outage spends a bounded burst and the return of the network resumes it`, async () => {
    const run = await started(kind);
    const before = run.count("fragment");
    run.replies.fragment = "offline";
    await run.message(generationOf(2, "completed"));
    await run.advance(600_000);
    assert.equal(run.count("fragment"), before + 1 + RETRY_BURST, "the burst is bounded");
    run.replies.fragment = fragmentOf(kind, 2);
    run.window.emit("online");
    await tick();
    assert.equal(run.page.shown, "seq 2", "no reload is needed");
  });

  test(`${kind}: coming back to a hidden tab also resumes the late content`, async () => {
    const run = await started(kind);
    run.replies.fragment = { status: 502, body: {} };
    await run.message(generationOf(2, "completed"));
    await run.advance(600_000);
    run.replies.fragment = fragmentOf(kind, 2);
    run.document.hidden = true;
    run.document.emit("visibilitychange");
    await tick();
    assert.equal(run.page.shown, "seq 1", "a hidden page does not ask");
    run.document.hidden = false;
    run.document.emit("visibilitychange");
    await tick();
    assert.equal(run.page.shown, "seq 2");
  });

  test(`${kind}: a link revoked during the retries clears the page and stops every timer`, async () => {
    const run = await started(kind);
    run.replies.fragment = { status: 503, body: {} };
    await run.message(generationOf(2));
    run.replies.fragment = { status: 404, body: {} };
    run.replies.meta = { status: 404, body: {} };
    await run.advance(2000);
    assert.equal(run.page.shown, "This link is no longer available.");
    assert.equal(run.timers.size, 0, "no timer outlives a revoked link");
    const asked = run.count("fragment");
    run.window.emit("online");
    run.document.emit("visibilitychange");
    await run.advance(120_000);
    assert.equal(run.count("fragment"), asked);
    assert.equal(run.page.shown, "This link is no longer available.");
  });

  test(`${kind}: a permanent refusal on a link that still works is not repeated`, async () => {
    const run = await started(kind);
    run.replies.fragment = { status: 404, body: {} };
    const before = run.count("fragment");
    await run.message(generationOf(2, "completed"));
    await run.advance(300_000);
    assert.equal(run.count("fragment"), before + 1);
    assert.equal(run.page.shown, "seq 1");
  });

  test(`${kind}: a failed first snapshot is retried and then goes live`, async () => {
    const run = await open(kind, {
      snapshot: { status: 503, body: {} },
      fragment: fragmentOf(kind, 1),
      meta: { status: 200, body: {} },
    });
    assert.equal(run.bar.hidden, true);
    run.replies.snapshot = { status: 200, body: generationOf(1) };
    await run.advance(2000);
    assert.equal(run.page.shown, "seq 1");
    assert.equal(run.bar.hidden, false);
    assert.equal(run.streams.filter((stream) => !stream.closed).length, 1, "a single stream stays open");
  });

  test(`${kind}: a dropped stream reconnects at once when the network returns`, async () => {
    const run = await started(kind);
    run.replies.meta = "offline";
    for (let drop = 0; drop < 6; drop += 1) {
      run.streams.at(-1)?.onerror?.();
      await tick();
      if (drop < 5) await run.advance(15_000);
    }
    const opened = run.streams.length;
    run.window.emit("online");
    await tick();
    assert.equal(run.streams.length, opened + 1);
    assert.equal(run.streams.filter((stream) => !stream.closed).length, 1);
    await run.advance(15_000);
    assert.equal(run.streams.length, opened + 1, "the cancelled retry does not open a second stream");
  });
}

test("markdown: a closed session leaves the server-rendered page alone on boot", async () => {
  const run = await open("markdown", {
    snapshot: { status: 200, body: generationOf(1, "completed") },
    fragment: fragmentOf("markdown", 1),
    meta: { status: 200, body: { revisionNumber: 1, sha256: "x" } },
  });
  assert.equal(run.count("fragment"), 0, "a closed session never asks for a replacement fragment");
  assert.equal(run.page.swaps, 0, "the initial server-rendered document stays untouched");
  assert.equal(run.streams.length, 0, "a closed session opens no live stream");
  assert.equal(run.bar.hidden, true);
});

test("markdown: a divergent fragment pauses live replacement instead of overwriting the page", async () => {
  const run = await started("markdown");
  assert.equal(run.page.shown, "seq 1");
  const before = run.count("fragment");
  run.replies.fragment = { status: 200, body: { shareableSeq: 2, current: false, html: "stale" } };
  await run.message(generationOf(2));
  assert.equal(run.page.shown, "seq 1", "a fragment marked not current never replaces the page");
  run.replies.fragment = fragmentOf("markdown", 3);
  await run.message(generationOf(3));
  assert.equal(run.count("fragment"), before + 1, "the paused page stops asking for fragments");
  assert.equal(run.page.shown, "seq 1");
});
