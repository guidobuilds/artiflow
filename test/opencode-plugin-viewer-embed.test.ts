import assert from "node:assert/strict";
import test from "node:test";
import type { PollerScheduler } from "@artiflow/sdk/poll";
import { embedBaseAllowed } from "../plugins/opencode/src/panel/embed-base.ts";
import { Presence } from "../plugins/opencode/src/panel/presence.ts";
import {
  EMBED_LEFT_ERROR,
  EMBED_LOAD_ERROR,
  EMBED_TIMEOUT_ERROR,
  ViewerEmbed,
  type ViewerEmbedHost,
  type ViewerEmbedOptions,
} from "../plugins/opencode/src/panel/viewer-embed.ts";
import { ViewerEmbeds } from "../plugins/opencode/src/panel/viewer-embeds.ts";

const flush = async () => {
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
};

const settle = async () => {
  for (let index = 0; index < 6; index += 1) await new Promise<void>((resolve) => setImmediate(resolve));
};

function viewerClock() {
  let current = 1_000_000;
  const waits: { seconds: number; resolve: (value: number) => void }[] = [];
  return {
    now: () => current,
    advance(ms: number) {
      current += ms;
    },
    wait(seconds: number) {
      return new Promise<number>((resolve) => waits.push({ seconds, resolve }));
    },
    async finishWait(advanceSeconds: number) {
      const item = waits.shift();
      assert.ok(item, "a wait is pending");
      current += advanceSeconds * 1000;
      item.resolve(advanceSeconds);
      await flush();
    },
    pending: () => waits.length,
  };
}

interface FakeEmbed {
  status: string;
  url: string;
  title: string;
  loading: boolean;
  evalResult?: unknown;
  evalError?: boolean;
}

function fakeHost() {
  const records = new Map<string, FakeEmbed>();
  let nextId = 1;
  const calls = {
    create: [] as string[],
    navigate: [] as { id: string; url: string }[],
    reload: [] as string[],
    close: [] as string[],
    state: [] as string[],
    eval: [] as { id: string; js: string }[],
  };
  const host: ViewerEmbedHost = {
    async create(url) {
      calls.create.push(url);
      const id = `e${nextId++}`;
      records.set(id, { status: "loading", url, title: "", loading: true });
      return id;
    },
    navigate(id, url) {
      calls.navigate.push({ id, url });
      const record = records.get(id);
      if (!record) throw new Error("gone");
      record.url = url;
      record.status = "loading";
      record.loading = true;
    },
    reload(id) {
      calls.reload.push(id);
    },
    close(id) {
      calls.close.push(id);
      records.delete(id);
    },
    state(id) {
      calls.state.push(id);
      const record = records.get(id);
      if (!record) throw new Error("gone");
      return { ...record };
    },
    async eval(id, js) {
      calls.eval.push({ id, js });
      const record = records.get(id);
      if (!record) throw new Error("gone");
      if (record.evalError) throw new Error("eval failed");
      return typeof record.evalResult === "function"
        ? (record.evalResult as (script: string) => unknown)(js)
        : record.evalResult;
    },
  };
  return { host, calls, records };
}

function embedHarness(
  options: {
    artifactId?: string;
    base?: string;
    goal?: ViewerEmbedOptions["embedUrl"];
  } = {},
) {
  const artifactId = options.artifactId ?? "art-1";
  const base = options.base ?? "https://a.example";
  const host = fakeHost();
  const clock = viewerClock();
  let changes = 0;
  const embedUrls: string[] = [];
  let next = 0;
  const answers: Array<{ url: string } | { error: "login" } | { error: "unavailable"; message: string }> = [];
  const embedUrl =
    options.goal ??
    (async () => {
      const answer = answers.shift() ?? { url: `${base}/api/viewer/exchange#code=${++next}` };
      if ("url" in answer) embedUrls.push(answer.url);
      return answer;
    });
  const externals: string[] = [];
  const embed = new ViewerEmbed({
    artifactId,
    base,
    host: host.host,
    embedUrl,
    openExternal: (url) => externals.push(url),
    wait: clock.wait,
    now: clock.now,
    changed: () => {
      changes += 1;
    },
  });
  return { embed, host, clock, externals, embedUrls, answers, changes: () => changes };
}

const marker = (
  state: string | undefined,
  artifact: string | undefined,
  open?: string | null,
  revision?: string | null,
) => ({
  state,
  artifact,
  open,
  revision,
});

const REV_A = "11111111-1111-1111-1111-111111111111";
const REV_B = "22222222-2222-2222-2222-222222222222";
const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);

test("open asks embedUrl once for concurrent calls, creates once and navigates an existing live embed", async () => {
  let resolveUrl!: (result: { url: string }) => void;
  let asks = 0;
  const h = embedHarness({
    goal: () => {
      asks += 1;
      if (asks === 1)
        return new Promise((resolve) => {
          resolveUrl = resolve;
        });
      return Promise.resolve({ url: "https://a.example/api/viewer/exchange#code=2" });
    },
  });
  const first = h.embed.open();
  const second = h.embed.open();
  assert.equal(first, second);
  assert.equal(asks, 1);
  assert.equal(h.embed.snapshot().phase, "opening");
  resolveUrl({ url: "https://a.example/api/viewer/exchange#code=1" });
  await first;
  assert.equal(h.host.calls.create.length, 1);
  assert.deepEqual(h.embed.snapshot(), { phase: "loading", message: "", embed: "e1" });
  await h.embed.open();
  assert.equal(h.host.calls.create.length, 1);
  assert.deepEqual(h.host.calls.navigate, [{ id: "e1", url: "https://a.example/api/viewer/exchange#code=2" }]);
});

test("close and dispose void an in-flight open and close a late-created embed at once", async () => {
  let resolveUrl!: (result: { url: string }) => void;
  const h = embedHarness({
    goal: () =>
      new Promise((resolve) => {
        resolveUrl = resolve;
      }),
  });
  const opening = h.embed.open();
  h.embed.close();
  assert.deepEqual(h.embed.snapshot(), { phase: "idle", message: "", embed: undefined });
  resolveUrl({ url: "https://a.example/api/viewer/exchange" });
  await opening;
  assert.equal(h.host.calls.create.length, 0);

  let resolveCreate!: (id: string) => void;
  const late = embedHarness({
    goal: async () => ({ url: "https://a.example/api/viewer/exchange" }),
  });
  late.host.host.create = () =>
    new Promise((resolve) => {
      resolveCreate = resolve;
    });
  const lateOpen = late.embed.open();
  await flush();
  late.embed.dispose();
  resolveCreate("late-embed");
  await lateOpen;
  assert.deepEqual(late.host.calls.close, ["late-embed"]);
  assert.deepEqual(late.embed.snapshot(), { phase: "idle", message: "", embed: undefined });
});

test("a thrown or closed State drops the embed and opens again", async () => {
  const thrown = embedHarness();
  await thrown.embed.open();
  thrown.host.records.delete("e1");
  await thrown.embed.poll();
  assert.equal(thrown.host.calls.create.length, 2);
  assert.equal(thrown.embed.snapshot().embed, "e2");
  assert.equal(thrown.embed.snapshot().phase, "loading");

  const closed = embedHarness();
  await closed.embed.open();
  closed.host.records.get("e1")!.status = "closed";
  await closed.embed.poll();
  assert.equal(closed.host.calls.create.length, 2);
  assert.equal(closed.embed.snapshot().embed, "e2");
});

test("State error and unavailable become the load error without an eval", async () => {
  for (const status of ["error", "unavailable"]) {
    const h = embedHarness();
    await h.embed.open();
    h.host.records.get("e1")!.status = status;
    await h.embed.poll();
    assert.deepEqual(h.embed.snapshot(), {
      phase: "error",
      message: EMBED_LOAD_ERROR,
      embed: "e1",
    });
    assert.equal(h.host.calls.eval.length, 0);
  }
});

test("poll evaluates one script reading state, artifact and open and removes data-embed-open", async () => {
  const h = embedHarness();
  await h.embed.open();
  h.host.records.get("e1")!.url = "https://a.example/artifact/art-1?embed=1";
  h.host.records.get("e1")!.status = "ready";
  h.host.records.get("e1")!.loading = false;
  h.host.records.get("e1")!.evalResult = marker("ready", "art-1", null);
  await h.embed.poll();
  assert.equal(h.host.calls.eval.length, 1);
  const script = h.host.calls.eval[0]!.js;
  assert.match(script, /data-embed-state/);
  assert.match(script, /data-embed-artifact/);
  assert.match(script, /data-embed-open/);
  assert.match(script, /removeAttribute\("data-embed-open"\)/);
  assert.deepEqual(h.embed.snapshot(), { phase: "ready", message: "", embed: "e1" });

  h.host.records.get("e1")!.evalError = true;
  await h.embed.poll();
  assert.deepEqual(h.embed.snapshot(), { phase: "ready", message: "", embed: "e1" });
});

test("marker phases map to themselves and pending or a mismatched artifact stays loading", async () => {
  const h = embedHarness();
  await h.embed.open();
  const record = h.host.records.get("e1")!;
  record.url = "https://a.example/artifact/art-1?embed=1";
  for (const [state, expected] of [
    ["missing", "missing"],
    ["denied", "denied"],
    ["error", "error"],
  ] as const) {
    record.loading = true;
    const before = h.embed.snapshot().phase;
    record.evalResult = marker(state, undefined);
    await h.embed.poll();
    assert.equal(h.embed.snapshot().phase, before);
    record.loading = false;
    await h.embed.poll();
    assert.equal(h.embed.snapshot().phase, expected);
  }
  record.evalResult = marker(undefined, undefined);
  await h.embed.poll();
  assert.equal(h.embed.snapshot().phase, "error");
  await h.embed.open();
  record.url = "https://a.example/artifact/art-1?embed=1";
  record.evalResult = marker("pending", "art-1");
  await h.embed.poll();
  assert.equal(h.embed.snapshot().phase, "loading");
  record.evalResult = marker("ready", "other-artifact");
  await h.embed.poll();
  assert.equal(h.embed.snapshot().phase, "loading");
});

test("loading without a marker errors after twenty seconds", async () => {
  const h = embedHarness();
  await h.embed.open();
  h.host.records.get("e1")!.evalResult = marker(undefined, undefined);
  h.clock.advance(20_000);
  await h.embed.poll();
  assert.deepEqual(h.embed.snapshot(), {
    phase: "error",
    message: EMBED_TIMEOUT_ERROR,
    embed: "e1",
  });

  const viaWait = embedHarness();
  await viaWait.embed.open();
  assert.equal(viaWait.clock.pending(), 1);
  viaWait.host.records.get("e1")!.evalResult = marker("pending", "art-1");
  await viaWait.clock.finishWait(20);
  await settle();
  assert.deepEqual(viaWait.embed.snapshot(), {
    phase: "error",
    message: EMBED_TIMEOUT_ERROR,
    embed: "e1",
  });
});

test("login with a plugin credential reopens once, shows login after the second login, and ready resets it", async () => {
  let asks = 0;
  const h2 = embedHarness({
    goal: async () => {
      asks += 1;
      return { url: `https://a.example/api/viewer/exchange#code=${asks}` };
    },
  });
  await h2.embed.open();
  const record = h2.host.records.get("e1")!;
  record.url = "https://a.example/artifact/art-1?embed=1";
  record.loading = false;
  record.evalResult = marker("login", "art-1");
  await h2.embed.poll();
  assert.equal(asks, 2);
  assert.equal(h2.host.calls.create.length, 1);
  assert.deepEqual(h2.host.calls.navigate.at(-1), {
    id: "e1",
    url: "https://a.example/api/viewer/exchange#code=2",
  });
  await h2.embed.poll();
  assert.equal(h2.embed.snapshot().phase, "loading");
  record.loading = false;
  await h2.embed.poll();
  assert.equal(h2.embed.snapshot().phase, "login");
  assert.equal(asks, 2);

  record.evalResult = marker("ready", "art-1");
  record.url = "https://a.example/artifact/art-1?embed=1";
  await h2.embed.poll();
  assert.equal(h2.embed.snapshot().phase, "ready");
  record.evalResult = marker("login", "art-1");
  await h2.embed.poll();
  assert.equal(asks, 3);

  const loginOnly = embedHarness({ goal: async () => ({ error: "login" }) });
  await loginOnly.embed.open();
  assert.deepEqual(loginOnly.embed.snapshot(), { phase: "login", message: "", embed: undefined });
  assert.equal(loginOnly.host.calls.create.length, 0);
});

test("containment keeps the artifact and closes after the fourth violation inside sixty seconds", async () => {
  const h = embedHarness();
  await h.embed.open();
  const record = h.host.records.get("e1")!;
  record.evalResult = marker("pending", undefined);
  record.url = "https://evil.example/artifact/art-1";
  const openCallsBefore = h.host.calls.create.length;
  await h.embed.poll();
  assert.equal(h.host.calls.create.length, openCallsBefore);
  assert.equal(h.host.calls.navigate.length, 1);
  assert.equal(h.embed.snapshot().phase, "loading");
  assert.equal(h.externals.length, 0);

  record.url = "https://evil.example/2";
  await h.embed.poll();
  record.url = "https://evil.example/3";
  await h.embed.poll();
  assert.equal(h.host.calls.close.length, 0);
  record.url = "https://evil.example/4";
  await h.embed.poll();
  assert.deepEqual(h.host.calls.close, ["e1"]);
  assert.deepEqual(h.embed.snapshot(), {
    phase: "error",
    message: EMBED_LEFT_ERROR,
    embed: undefined,
  });

  const window = embedHarness();
  await window.embed.open();
  const old = window.host.records.get("e1")!;
  old.evalResult = marker("pending", undefined);
  for (const url of ["https://evil.example/1", "https://evil.example/2", "https://evil.example/3"]) {
    old.url = url;
    await window.embed.poll();
  }
  window.clock.advance(61_000);
  old.url = "https://evil.example/4";
  await window.embed.poll();
  assert.equal(window.host.calls.close.length, 0);
  assert.equal(window.embed.snapshot().phase, "loading");
});

test("allowed URLs are the base origin and artifact or exchange path; blank URLs pass only while loading", async () => {
  const h = embedHarness();
  await h.embed.open();
  const record = h.host.records.get("e1")!;
  record.evalResult = marker("pending", undefined);
  for (const url of ["", "about:blank"]) {
    record.url = url;
    await h.embed.poll();
    assert.equal(h.host.calls.navigate.length, 0, `${url} is allowed while loading`);
    assert.equal(h.embed.snapshot().phase, "loading");
  }
  record.url = "https://a.example/artifact/other";
  await h.embed.poll();
  assert.equal(h.host.calls.navigate.length, 1);
  record.url = "https://other.example/api/viewer/exchange";
  await h.embed.poll();
  assert.equal(h.host.calls.navigate.length, 2);
  record.url = "https://a.example/artifact/art-1?embed=1";
  record.evalResult = marker("ready", "art-1");
  await h.embed.poll();
  assert.equal(h.embed.snapshot().phase, "ready");
});

test("data-embed-open opens only credential-free http or https URLs", async () => {
  const h = embedHarness();
  await h.embed.open();
  const record = h.host.records.get("e1")!;
  record.url = "https://a.example/artifact/art-1?embed=1";
  record.evalResult = marker("ready", "art-1", "https://outside.example/page?q=1");
  await h.embed.poll();
  assert.deepEqual(h.externals, ["https://outside.example/page?q=1"]);

  for (const bad of [
    "javascript:alert(1)",
    "https://user:secret@outside.example/",
    "/relative/path",
    "ftp://outside.example/",
    "",
  ]) {
    record.evalResult = marker("ready", "art-1", bad);
    await h.embed.poll();
  }
  record.evalResult = marker("ready", "art-1", "http://outside.example/ok");
  await h.embed.poll();
  record.evalResult = marker("ready", "art-1", "mailto:person@outside.example");
  await h.embed.poll();
  assert.deepEqual(h.externals, [
    "https://outside.example/page?q=1",
    "http://outside.example/ok",
    "mailto:person@outside.example",
  ]);
});

test("reload reloads a ready embed and opens otherwise; close closes and goes idle", async () => {
  const h = embedHarness();
  await h.embed.open();
  const record = h.host.records.get("e1")!;
  record.url = "https://a.example/artifact/art-1?embed=1";
  record.evalResult = marker("ready", "art-1");
  await h.embed.poll();
  await h.embed.reload();
  assert.deepEqual(h.host.calls.reload, ["e1"]);
  assert.equal(h.host.calls.create.length, 1);

  record.loading = false;
  record.evalResult = marker("missing", undefined);
  await h.embed.poll();
  await h.embed.reload();
  assert.equal(h.host.calls.navigate.length, 1);
  h.embed.close();
  assert.deepEqual(h.host.calls.close, ["e1"]);
  assert.deepEqual(h.embed.snapshot(), { phase: "idle", message: "", embed: undefined });
});

function fakeScheduler() {
  let pending: { handle: number; handler: () => void; delay: number } | null = null;
  let sequence = 0;
  const scheduler: PollerScheduler = {
    schedule(handler, delayMs) {
      const handle = ++sequence;
      pending = { handle, handler, delay: delayMs };
      return handle;
    },
    cancel(handle) {
      if (pending?.handle === handle) pending = null;
    },
  };
  return {
    scheduler,
    hasPending: () => pending !== null,
    pendingDelay: () => pending?.delay ?? null,
    run: () => {
      const current = pending;
      pending = null;
      current?.handler();
    },
  };
}

function registryHarness() {
  const host = fakeHost();
  const clock = viewerClock();
  const scheduler = fakeScheduler();
  let changes = 0;
  const metadataReads: string[] = [];
  const metadataAnswers: Array<
    | {
        metadata: {
          artifactId: string;
          revisionId: string;
          revisionNumber: number;
          kind: string;
          sha256: string;
          sizeBytes: number;
        };
      }
    | { error: "login" | "missing" | "denied" | "unavailable" }
  > = [];
  const embedUrlAnswers: Array<{ url: string } | { error: "login" } | { error: "unavailable"; message: string }> = [];
  const errors: unknown[] = [];
  let asks = 0;
  const embeds = new ViewerEmbeds({
    host: host.host,
    directory: (sessionId) => `/work/${sessionId}`,
    embedUrl: async () => {
      asks += 1;
      return embedUrlAnswers.shift() ?? { url: `https://a.example/api/viewer/exchange#code=${asks}` };
    },
    metadata: async (directory, artifactId) => {
      metadataReads.push(`${directory}:${artifactId}`);
      return metadataAnswers.shift() ?? { metadata: metadataFor(artifactId, "bytes-A") };
    },
    openExternal: () => {},
    wait: clock.wait,
    now: clock.now,
    changed: () => {
      changes += 1;
    },
    scheduler: scheduler.scheduler,
    onError: (error) => errors.push(error),
  });
  return {
    embeds,
    host,
    clock,
    scheduler,
    metadataReads,
    metadataAnswers,
    embedUrlAnswers,
    errors,
    changes: () => changes,
  };
}

const metadataFor = (artifactId: string, sha256: string, revisionNumber = 1, revisionId = `rev-${revisionNumber}`) => ({
  artifactId,
  revisionId,
  revisionNumber,
  kind: "doc",
  sha256,
  sizeBytes: 12,
});

test("the registry creates lazily, replaces on base change, closes one and closes all", async () => {
  const h = registryHarness();
  const first = h.embeds.get("s", "artifact:art-1", "https://a.example");
  assert.equal(h.embeds.get("s", "artifact:art-1", "https://a.example"), first);
  await first.open();
  assert.deepEqual(h.host.calls.create, ["https://a.example/api/viewer/exchange#code=1"]);

  const replaced = h.embeds.get("s", "artifact:art-1", "https://b.example");
  assert.notEqual(replaced, first);
  assert.deepEqual(h.host.calls.close, ["e1"]);
  await replaced.open();
  assert.equal(h.host.calls.create.length, 2);
  assert.equal(h.host.calls.create[1], "https://a.example/api/viewer/exchange#code=2");

  const second = h.embeds.get("s", "artifact:art-2", "https://b.example");
  await second.open();
  h.embeds.close("s", "artifact:art-1");
  assert.equal(h.embeds.peek("s", "artifact:art-1"), undefined);
  assert.deepEqual(h.host.calls.close, ["e1", "e2"]);
  h.embeds.closeAll();
  assert.deepEqual(h.host.calls.close, ["e1", "e2", "e3"]);
  assert.equal(h.embeds.peek("s", "artifact:art-2"), undefined);
});

test("a watcher runs only while the tab shows and the phase is ready, reloading on new bytes", async () => {
  const h = registryHarness();
  const embed = h.embeds.get("s", "artifact:art-1", "https://a.example");
  await embed.open();
  const record = h.host.records.get("e1")!;
  record.url = "https://a.example/artifact/art-1?embed=1";
  record.evalResult = marker("ready", "art-1");
  await embed.poll();
  assert.equal(embed.snapshot().phase, "ready");
  await settle();
  assert.deepEqual(h.metadataReads, []);

  h.embeds.setVisible("s", "artifact:art-1", true);
  await settle();
  assert.deepEqual(h.metadataReads, ["/work/s:art-1"]);
  assert.equal(h.scheduler.hasPending(), true);

  h.metadataAnswers.push({ metadata: metadataFor("art-1", "bytes-B", 2) });
  h.scheduler.run();
  await settle();
  assert.deepEqual(h.host.calls.reload, ["e1"]);

  h.embeds.setVisible("s", "artifact:art-1", false);
  await settle();
  assert.equal(h.scheduler.hasPending(), false);
});

test("a metadata error is reported without changing the phase and stopping visibility stops watching", async () => {
  const h = registryHarness();
  h.metadataAnswers.push({ error: "login" });
  const embed = h.embeds.get("s", "artifact:art-1", "https://a.example");
  await embed.open();
  const record = h.host.records.get("e1")!;
  record.url = "https://a.example/artifact/art-1?embed=1";
  record.evalResult = marker("ready", "art-1");
  await embed.poll();
  h.embeds.setVisible("s", "artifact:art-1", true);
  await settle();
  assert.equal(h.errors.length, 1);
  assert.match(String(h.errors[0]), /login/);
  assert.equal(embed.snapshot().phase, "ready");

  record.loading = false;
  record.evalResult = marker("missing", "art-1");
  await embed.poll();
  await settle();
  assert.equal(embed.snapshot().phase, "missing");
  assert.equal(h.scheduler.hasPending(), false);
});

test("a ready watcher reloads its viewer and reopenLogin opens login-phase viewers", async () => {
  const h = registryHarness();
  const embed = h.embeds.get("s", "artifact:art-1", "https://a.example");
  await embed.open();
  const record = h.host.records.get("e1")!;
  record.url = "https://a.example/artifact/art-1?embed=1";
  record.evalResult = marker("ready", "art-1");
  await embed.poll();
  h.embeds.reload("s", "artifact:art-1");
  assert.deepEqual(h.host.calls.reload, ["e1"]);

  h.embedUrlAnswers.push({ error: "login" });
  const login = h.embeds.get("s", "artifact:art-2", "https://a.example");
  await login.open();
  assert.equal(login.snapshot().phase, "login");
  assert.equal(h.host.calls.create.length, 1);
  await h.embeds.reopenLogin();
  assert.equal(login.snapshot().phase, "loading");
  assert.equal(h.host.calls.create.length, 2);
  assert.equal(login.snapshot().embed, "e2");
});

const readyWithRevision = async (h: ReturnType<typeof registryHarness>, revision?: string) => {
  const embed = h.embeds.get("s", "artifact:art-1", "https://a.example");
  await embed.open();
  const record = h.host.records.get("e1")!;
  record.url = "https://a.example/artifact/art-1?embed=1";
  record.status = "ready";
  record.loading = false;
  record.evalResult = marker("ready", "art-1", null, revision);
  await embed.poll();
  assert.equal(embed.snapshot().phase, "ready");
  return { embed, record };
};

test("a revision saved while hidden reloads once on show and further polls do not reload again", async () => {
  const h = registryHarness();
  const { embed } = await readyWithRevision(h, `${REV_A} 1 ${SHA_A}`);
  assert.deepEqual(embed.displayedRevision(), { revisionId: REV_A, revisionNumber: 1, sha256: SHA_A });
  h.metadataAnswers.push(
    { metadata: metadataFor("art-1", SHA_A, 1, REV_A) },
    { metadata: metadataFor("art-1", SHA_B, 2, REV_B) },
    { metadata: metadataFor("art-1", SHA_B, 2, REV_B) },
  );

  h.embeds.show("s", "artifact:art-1");
  await settle();
  assert.deepEqual(h.host.calls.reload, []);

  h.embeds.hide("s", "artifact:art-1");
  await settle();
  h.embeds.show("s", "artifact:art-1");
  await settle();
  assert.deepEqual(h.host.calls.reload, ["e1"]);
  assert.deepEqual(h.metadataReads, ["/work/s:art-1", "/work/s:art-1"]);

  h.scheduler.run();
  await settle();
  assert.deepEqual(h.host.calls.reload, ["e1"]);
});

test("a displayed revision reloads once when the server is already ahead before the first read", async () => {
  const h = registryHarness();
  h.metadataAnswers.push({ metadata: metadataFor("art-1", SHA_B, 2, REV_B) });
  await readyWithRevision(h, `${REV_A} 1 ${SHA_A}`);

  h.embeds.show("s", "artifact:art-1");
  await settle();
  assert.deepEqual(h.host.calls.reload, ["e1"]);
  assert.deepEqual(h.metadataReads, ["/work/s:art-1"]);
});

test("hide and show with no new revision never reloads", async () => {
  const h = registryHarness();
  await readyWithRevision(h, `${REV_A} 1 ${SHA_A}`);
  h.metadataAnswers.push(
    { metadata: metadataFor("art-1", SHA_A, 1, REV_A) },
    { metadata: metadataFor("art-1", SHA_A, 1, REV_A) },
  );

  h.embeds.show("s", "artifact:art-1");
  await settle();
  h.embeds.hide("s", "artifact:art-1");
  await settle();
  h.embeds.show("s", "artifact:art-1");
  await settle();
  assert.deepEqual(h.host.calls.reload, []);
  assert.deepEqual(h.metadataReads, ["/work/s:art-1", "/work/s:art-1"]);
});

test("a reload that still shows the old revision does not loop", async () => {
  const h = registryHarness();
  const { embed } = await readyWithRevision(h, `${REV_A} 1 ${SHA_A}`);
  h.metadataAnswers.push(
    { metadata: metadataFor("art-1", SHA_B, 2, REV_B) },
    { metadata: metadataFor("art-1", SHA_B, 2, REV_B) },
    { metadata: metadataFor("art-1", SHA_B, 2, REV_B) },
  );

  h.embeds.show("s", "artifact:art-1");
  await settle();
  assert.deepEqual(h.host.calls.reload, ["e1"]);

  await embed.poll();
  assert.deepEqual(embed.displayedRevision(), { revisionId: REV_A, revisionNumber: 1, sha256: SHA_A });
  h.scheduler.run();
  await settle();
  assert.deepEqual(h.host.calls.reload, ["e1"]);

  h.embeds.hide("s", "artifact:art-1");
  await settle();
  h.embeds.show("s", "artifact:art-1");
  await settle();
  assert.deepEqual(h.host.calls.reload, ["e1"]);
});

test("a metadata error on resume keeps the reference and the next poll reloads once", async () => {
  const h = registryHarness();
  await readyWithRevision(h, `${REV_A} 1 ${SHA_A}`);
  h.metadataAnswers.push({ error: "login" }, { metadata: metadataFor("art-1", SHA_B, 2, REV_B) });

  h.embeds.show("s", "artifact:art-1");
  await settle();
  assert.equal(h.errors.length, 1);
  assert.deepEqual(h.host.calls.reload, []);

  h.scheduler.run();
  await settle();
  assert.deepEqual(h.host.calls.reload, ["e1"]);
});

test("without a displayed revision the first baseline survives hide and show and a newer revision reloads once", async () => {
  const h = registryHarness();
  const { embed } = await readyWithRevision(h);
  assert.equal(embed.displayedRevision(), undefined);
  h.metadataAnswers.push(
    { metadata: metadataFor("art-1", SHA_A, 1, REV_A) },
    { metadata: metadataFor("art-1", SHA_B, 2, REV_B) },
  );

  h.embeds.show("s", "artifact:art-1");
  await settle();
  assert.deepEqual(h.metadataReads, ["/work/s:art-1"]);
  assert.deepEqual(h.host.calls.reload, []);

  h.embeds.hide("s", "artifact:art-1");
  await settle();
  h.embeds.show("s", "artifact:art-1");
  await settle();
  assert.deepEqual(h.metadataReads, ["/work/s:art-1", "/work/s:art-1"]);
  assert.deepEqual(h.host.calls.reload, ["e1"]);
});

test("a Changed event brings a hidden embed that left the artifact back and ignores unknown ids", async () => {
  const h = registryHarness();
  const { embed, record } = await readyWithRevision(h);
  record.url = "https://evil.example/artifact/art-1";
  record.evalResult = marker("pending", undefined);
  const stateCalls = h.host.calls.state.length;
  h.embeds.changed("missing");
  await settle();
  assert.equal(h.host.calls.state.length, stateCalls);

  h.embeds.changed("e1");
  await settle();
  assert.equal(h.host.calls.navigate.length, 1);
  assert.deepEqual(h.host.calls.navigate[0], {
    id: "e1",
    url: "https://a.example/api/viewer/exchange#code=2",
  });
  assert.equal(embed.snapshot().phase, "loading");
});

test("a Changed event during a running poll causes exactly one more poll", async () => {
  const h = registryHarness();
  const { record } = await readyWithRevision(h);
  let releaseEval!: (value: unknown) => void;
  let evals = 0;
  record.evalResult = () => {
    evals += 1;
    if (evals === 1)
      return new Promise((resolve) => {
        releaseEval = resolve;
      });
    return marker("ready", "art-1");
  };
  const before = h.host.calls.eval.length;
  h.embeds.changed("e1");
  await flush();
  h.embeds.changed("e1");
  h.embeds.changed("e1");
  releaseEval(marker("ready", "art-1"));
  await settle();
  assert.equal(h.host.calls.eval.length - before, 2);
});

test("nothing polls after dispose and a Changed event after closeAll does nothing", async () => {
  const gone = embedHarness();
  await gone.embed.open();
  const record = gone.host.records.get("e1")!;
  let releaseEval!: (value: unknown) => void;
  let evals = 0;
  record.evalResult = () => {
    evals += 1;
    if (evals === 1)
      return new Promise((resolve) => {
        releaseEval = resolve;
      });
    return marker("ready", "art-1");
  };
  const running = gone.embed.poll();
  await flush();
  await gone.embed.poll();
  gone.embed.dispose();
  releaseEval(marker("ready", "art-1"));
  await running;
  await settle();
  assert.equal(evals, 1);
  await gone.embed.poll();
  await settle();
  assert.equal(evals, 1);

  const h = registryHarness();
  await readyWithRevision(h);
  h.embeds.closeAll();
  const stateCalls = h.host.calls.state.length;
  h.embeds.changed("e1");
  await settle();
  assert.equal(h.host.calls.state.length, stateCalls);
});

function presenceHarness() {
  let current = 1_000_000;
  const waits: { seconds: number; resolve: (value: number) => void }[] = [];
  let embeddable = true;
  const calls: { directory: string; attached: boolean }[] = [];
  let fail = false;
  const presence = new Presence({
    attached: (directory, attached) => {
      calls.push({ directory, attached });
      if (fail) throw new Error("offline");
      return Promise.resolve();
    },
    wait: (seconds) =>
      new Promise<number>((resolve) => {
        waits.push({ seconds, resolve });
      }),
    now: () => current,
    canEmbed: () => embeddable,
  });
  return {
    presence,
    calls,
    setEmbeddable(value: boolean) {
      embeddable = value;
    },
    setFail(value: boolean) {
      fail = value;
    },
    advance(ms: number) {
      current += ms;
    },
    async beat(seconds = 15) {
      const item = waits.shift();
      assert.ok(item, "a presence wait is pending");
      assert.equal(item.seconds, 15);
      current += seconds * 1000;
      item.resolve(seconds);
      await flush();
    },
    pending: () => waits.length,
  };
}

test("presence attaches at once and every fifteen seconds for directories used in the last day", async () => {
  const h = presenceHarness();
  h.presence.use("/work/a");
  assert.deepEqual(h.calls, [{ directory: "/work/a", attached: true }]);
  await h.beat();
  assert.deepEqual(h.calls, [
    { directory: "/work/a", attached: true },
    { directory: "/work/a", attached: true },
  ]);
  h.advance(25 * 60 * 60 * 1000);
  await h.beat();
  assert.equal(h.calls.length, 2);
  assert.equal(h.pending(), 0);

  const other = presenceHarness();
  other.setEmbeddable(false);
  other.presence.use("/work/a");
  assert.deepEqual(other.calls, []);
  other.presence.use("/work/b");
  other.setEmbeddable(true);
  await other.beat();
  assert.deepEqual(other.calls, [
    { directory: "/work/a", attached: true },
    { directory: "/work/b", attached: true },
  ]);
});

test("presence ignores errors and retries on the next beat, and dispose detaches each directory once", async () => {
  const h = presenceHarness();
  h.setFail(true);
  h.presence.use("/work/a");
  assert.deepEqual(h.calls, [{ directory: "/work/a", attached: true }]);
  h.setFail(false);
  await h.beat();
  assert.deepEqual(h.calls, [
    { directory: "/work/a", attached: true },
    { directory: "/work/a", attached: true },
  ]);
  h.presence.dispose();
  assert.deepEqual(h.calls.at(-1), { directory: "/work/a", attached: false });
  const count = h.calls.length;
  h.presence.dispose();
  assert.equal(h.calls.length, count);
  h.presence.use("/work/b");
  assert.equal(h.calls.length, count);
});

test("embed bases allow https and http only on loopback hosts", () => {
  assert.equal(embedBaseAllowed("https://artiflow.example"), true);
  assert.equal(embedBaseAllowed("https://artiflow.example/base"), true);
  assert.equal(embedBaseAllowed("http://localhost:3000"), true);
  assert.equal(embedBaseAllowed("http://127.0.0.1:8080"), true);
  assert.equal(embedBaseAllowed("http://[::1]:8080"), true);
  assert.equal(embedBaseAllowed("http://artiflow.example"), false);
  assert.equal(embedBaseAllowed("http://10.0.0.2"), false);
  assert.equal(embedBaseAllowed("ftp://artiflow.example"), false);
  assert.equal(embedBaseAllowed("not a url"), false);
  assert.equal(embedBaseAllowed(null), false);
  assert.equal(embedBaseAllowed(undefined), false);
});

test("an embed the host keeps closing stops reopening, and a lost embed behind a banner stays closed", async () => {
  const h = embedHarness();
  await h.embed.open();
  for (let round = 0; round < 6; round += 1) {
    h.host.records.clear();
    await h.embed.poll();
  }
  assert.equal(h.host.calls.create.length, 4);
  assert.deepEqual(h.embed.snapshot(), { phase: "error", message: EMBED_LOAD_ERROR, embed: undefined });

  const missing = embedHarness();
  await missing.embed.open();
  const record = missing.host.records.get("e1")!;
  record.loading = false;
  record.evalResult = marker("missing", undefined);
  await missing.embed.poll();
  missing.host.records.clear();
  await missing.embed.poll();
  assert.equal(missing.host.calls.create.length, 1);
  assert.deepEqual(missing.embed.snapshot(), { phase: "missing", message: "", embed: undefined });
});

test("a failed load of another site returns to the artifact instead of ending in an error", async () => {
  const h = embedHarness();
  await h.embed.open();
  const record = h.host.records.get("e1")!;
  record.status = "error";
  record.url = "https://outside.example/";
  await h.embed.poll();
  assert.equal(h.host.calls.navigate.length, 1);
  assert.equal(h.embed.snapshot().phase, "loading");
  assert.deepEqual(h.externals, []);
});

test("the displayed revision is parsed strictly and cleared when a new page starts to load", async () => {
  const good = embedHarness();
  await good.embed.open();
  const record = good.host.records.get("e1")!;
  record.url = "https://a.example/artifact/art-1?embed=1";
  record.loading = false;
  record.evalResult = marker("ready", "art-1", null, `${REV_A} 12 ${SHA_A}`);
  await good.embed.poll();
  assert.deepEqual(good.embed.displayedRevision(), { revisionId: REV_A, revisionNumber: 12, sha256: SHA_A });
  assert.match(good.host.calls.eval.at(-1)!.js, /data-embed-revision/);
  await good.embed.reload();
  assert.equal(good.embed.displayedRevision(), undefined);

  for (const bad of [
    `${REV_A} 0 ${SHA_A}`,
    `${REV_A} -1 ${SHA_A}`,
    `${REV_A} 1.5 ${SHA_A}`,
    `rev-1 1 ${SHA_A}`,
    `${REV_A} 01 ${SHA_A}`,
    `${REV_A} 1 ${"a".repeat(63)}`,
    `${REV_A} 1 ${"g".repeat(64)}`,
    `${REV_A} 1 ${SHA_A} extra`,
    "",
  ]) {
    const h = embedHarness();
    await h.embed.open();
    const page = h.host.records.get("e1")!;
    page.url = "https://a.example/artifact/art-1?embed=1";
    page.loading = false;
    page.evalResult = marker("ready", "art-1", null, bad);
    await h.embed.poll();
    assert.equal(h.embed.snapshot().phase, "ready");
    assert.equal(h.embed.displayedRevision(), undefined, `${bad} is rejected`);
  }
});

test("a failed eval falls back to the page title for ready, login, denied, missing and error", async () => {
  const ready = embedHarness();
  await ready.embed.open();
  const readyRecord = ready.host.records.get("e1")!;
  readyRecord.url = "https://a.example/artifact/art-1?embed=1";
  readyRecord.loading = false;
  readyRecord.title = "Artiflow viewer: ready";
  readyRecord.evalError = true;
  await ready.embed.poll();
  assert.equal(ready.embed.snapshot().phase, "ready");
  assert.equal(ready.embed.displayedRevision(), undefined);
  assert.deepEqual(ready.externals, []);

  for (const [title, expected] of [
    ["missing", "missing"],
    ["denied", "denied"],
    ["error", "error"],
  ] as const) {
    const h = embedHarness();
    await h.embed.open();
    const record = h.host.records.get("e1")!;
    record.url = "https://a.example/artifact/art-1?embed=1";
    record.loading = false;
    record.title = `Artiflow viewer: ${title}`;
    record.evalError = true;
    await h.embed.poll();
    assert.equal(h.embed.snapshot().phase, expected);
  }

  const login = embedHarness();
  await login.embed.open();
  const loginRecord = login.host.records.get("e1")!;
  loginRecord.url = "https://a.example/artifact/art-1?embed=1";
  loginRecord.loading = false;
  loginRecord.title = "Artiflow viewer: login";
  loginRecord.evalError = true;
  await login.embed.poll();
  assert.equal(login.embed.snapshot().phase, "loading");
  assert.deepEqual(login.host.calls.navigate.at(-1), {
    id: "e1",
    url: "https://a.example/api/viewer/exchange#code=2",
  });
  loginRecord.url = "https://a.example/artifact/art-1?embed=1";
  loginRecord.loading = false;
  await login.embed.poll();
  assert.equal(login.embed.snapshot().phase, "login");
  assert.equal(login.host.calls.navigate.length, 1);

  const nonObject = embedHarness();
  await nonObject.embed.open();
  const nonObjectRecord = nonObject.host.records.get("e1")!;
  nonObjectRecord.url = "https://a.example/artifact/art-1?embed=1";
  nonObjectRecord.loading = false;
  nonObjectRecord.title = "Artiflow viewer: denied";
  nonObjectRecord.evalResult = "not-an-object";
  await nonObject.embed.poll();
  assert.equal(nonObject.embed.snapshot().phase, "denied");
});

test("the title fallback waits while loading and rejects unknown titles and the exchange path", async () => {
  const loading = embedHarness();
  await loading.embed.open();
  const loadingRecord = loading.host.records.get("e1")!;
  loadingRecord.url = "https://a.example/artifact/art-1?embed=1";
  loadingRecord.loading = true;
  loadingRecord.title = "Artiflow viewer: ready";
  loadingRecord.evalError = true;
  await loading.embed.poll();
  assert.equal(loading.embed.snapshot().phase, "loading");
  loadingRecord.loading = false;
  await loading.embed.poll();
  assert.equal(loading.embed.snapshot().phase, "ready");

  const unknown = embedHarness();
  await unknown.embed.open();
  const unknownRecord = unknown.host.records.get("e1")!;
  unknownRecord.url = "https://a.example/artifact/art-1?embed=1";
  unknownRecord.loading = false;
  unknownRecord.title = "Artiflow viewer: pending";
  unknownRecord.evalError = true;
  await unknown.embed.poll();
  assert.equal(unknown.embed.snapshot().phase, "loading");
  unknown.clock.advance(20_000);
  await unknown.embed.poll();
  assert.deepEqual(unknown.embed.snapshot(), {
    phase: "error",
    message: EMBED_TIMEOUT_ERROR,
    embed: "e1",
  });

  const exchange = embedHarness();
  await exchange.embed.open();
  const exchangeRecord = exchange.host.records.get("e1")!;
  exchangeRecord.url = "https://a.example/api/viewer/exchange";
  exchangeRecord.loading = false;
  exchangeRecord.title = "Artiflow viewer: ready";
  exchangeRecord.evalError = true;
  await exchange.embed.poll();
  assert.equal(exchange.embed.snapshot().phase, "loading");
});

test("the DOM marker wins over the page title when evaluation works", async () => {
  const h = embedHarness();
  await h.embed.open();
  const record = h.host.records.get("e1")!;
  record.url = "https://a.example/artifact/art-1?embed=1";
  record.loading = false;
  record.title = "Artiflow viewer: ready";
  record.evalResult = marker("denied", undefined);
  await h.embed.poll();
  assert.equal(h.embed.snapshot().phase, "denied");

  record.title = "Artiflow viewer: denied";
  record.evalResult = marker("ready", "art-1", null, `${REV_A} 1 ${SHA_A}`);
  await h.embed.poll();
  assert.equal(h.embed.snapshot().phase, "ready");
  assert.deepEqual(h.embed.displayedRevision(), { revisionId: REV_A, revisionNumber: 1, sha256: SHA_A });
});

test("a poll requested while open() runs after it", async () => {
  let resolveUrl!: (result: { url: string }) => void;
  const h = embedHarness({
    goal: () =>
      new Promise((resolve) => {
        resolveUrl = resolve;
      }),
  });
  const opening = h.embed.open();
  await flush();
  await h.embed.poll();
  assert.equal(h.host.calls.state.length, 0);
  resolveUrl({ url: "https://a.example/api/viewer/exchange#code=1" });
  await opening;
  await settle();
  assert.equal(h.host.calls.state.length, 1);
  assert.equal(h.embed.snapshot().embed, "e1");
});

test("the old address reported right after returning to the artifact counts as leaving once", async () => {
  const h = embedHarness();
  await h.embed.open();
  const record = h.host.records.get("e1")!;
  const leave = () => {
    record.url = "https://evil.example/";
    record.status = "error";
    record.loading = false;
  };
  leave();
  await h.embed.poll();
  assert.equal(h.host.calls.navigate.length, 1);
  for (let index = 0; index < 6; index += 1) {
    leave();
    await h.embed.poll();
  }
  assert.equal(h.host.calls.navigate.length, 1);
  assert.equal(h.embed.snapshot().phase, "loading");

  record.url = "https://a.example/artifact/art-1?embed=1";
  record.status = "ready";
  record.evalResult = marker("ready", "art-1");
  await h.embed.poll();
  assert.equal(h.embed.snapshot().phase, "ready");
  leave();
  await h.embed.poll();
  assert.equal(h.host.calls.navigate.length, 2, "leaving again after a return is handled again");

  h.clock.advance(20_000);
  leave();
  await h.embed.poll();
  assert.equal(h.embed.snapshot().message, EMBED_TIMEOUT_ERROR, "an address that never changes ends in an error");
});
