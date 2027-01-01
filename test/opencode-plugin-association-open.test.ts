import assert from "node:assert/strict";
import test from "node:test";
import { Associations, type AssociationEvent } from "@artiflow/plugin-core/associations";
import { createAssociationOpener } from "../plugins/opencode/src/association-open.ts";

const event = (overrides: Partial<AssociationEvent> = {}): AssociationEvent => ({
  sessionID: "s",
  artifactId: "artifact-1",
  title: "Informe",
  kind: "doc",
  action: "created",
  ...overrides,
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

function harness(
  options: {
    attached?: string[];
    maxAttempts?: number;
    openExternal?: (url: string) => Promise<void>;
    emitEvent?: (value: AssociationEvent, requestId?: string) => Promise<void>;
  } = {},
) {
  const timer = scheduler();
  const emitted: (AssociationEvent & { requestId?: string })[] = [];
  const opened: string[] = [];
  const opener = createAssociationOpener({
    emitEvent: async (value, requestId) => {
      if (options.emitEvent) return options.emitEvent(value, requestId);
      emitted.push(requestId ? { ...value, requestId } : value);
    },
    openExternal: async (url) => {
      if (options.openExternal) return options.openExternal(url);
      opened.push(url);
    },
    viewerUrl: (artifactId) => `https://artifacts.example/artifact/${encodeURIComponent(artifactId)}`,
    now: timer.now,
    schedule: timer.schedule,
    confirmationTimeoutMs: 100,
    panelTimeoutMs: 200,
    presenceTtlMs: 300,
    maxAttempts: options.maxAttempts,
  });
  for (const clientId of options.attached ?? []) opener.attached({ attached: true, clientId });
  return { opener, emitted, opened, timer };
}

const requestIdOf = (value: AssociationEvent & { requestId?: string }) => {
  assert.ok(value.requestId, "expected an open request id");
  return value.requestId;
};

test("write-created HTML, decks and imports open the browser without a GUI", async () => {
  for (const kind of ["html", "deck", undefined]) {
    const h = harness();
    const created = event({ kind, artifactId: "id/?#" });
    assert.equal(await h.opener(created, "write"), "browser");
    assert.deepEqual(h.opened, ["https://artifacts.example/artifact/id%2F%3F%23"]);
    assert.deepEqual(h.emitted, [created]);
  }
});

test("legacy writes keep the GUI event path, emission fallback and update behavior", async () => {
  const attached = harness({ attached: ["gui-1"] });
  const created = event({ kind: "html" });
  assert.equal(await attached.opener(created, "write"), "gui");
  assert.deepEqual(attached.opened, []);
  assert.deepEqual(attached.emitted, [created]);
  const updated = event({ kind: "html", action: "updated" });
  assert.equal(await attached.opener(updated, "write"), "gui");
  assert.deepEqual(attached.opened, []);
  assert.deepEqual(attached.emitted, [created, updated]);

  const plain = harness();
  assert.equal(await plain.opener(updated, "write"), "none");
  assert.deepEqual(plain.opened, []);
  assert.deepEqual(plain.emitted, [updated]);

  const failing = harness({
    attached: ["gui-1"],
    emitEvent: async () => {
      throw new Error("gui unavailable");
    },
  });
  assert.equal(await failing.opener(created, "write"), "browser");
  assert.deepEqual(failing.opened, ["https://artifacts.example/artifact/artifact-1"]);

  const noBrowser = harness({
    openExternal: async () => {
      throw new Error("no browser");
    },
  });
  assert.equal(await noBrowser.opener(created, "write"), "browser");
});

test("generation_start doc and canvas open the browser directly without a GUI", async () => {
  for (const kind of ["doc", "canvas"]) {
    const h = harness();
    assert.equal(await h.opener(event({ kind, artifactId: "id/?#" }), "generation_start"), "browser");
    assert.deepEqual(h.opened, ["https://artifacts.example/artifact/id%2F%3F%23"]);
    assert.equal(h.emitted.length, 1);
    assert.equal(h.emitted[0]?.kind, kind);
    requestIdOf(h.emitted[0]!);
  }
});

test("generation_start updates and other methods never open an external browser", async () => {
  const attached = harness({ attached: ["gui-1"] });
  const updated = event({ action: "updated", kind: "doc", artifactId: "updated-1" });
  assert.equal(await attached.opener(updated, "generation_start"), "gui");
  assert.deepEqual(attached.opened, []);
  assert.equal("requestId" in attached.emitted[0]!, false);

  const h = harness({ attached: ["gui-1"] });
  const written = event({ kind: "doc", artifactId: "written-doc" });
  assert.equal(await h.opener(written, "write"), "gui");
  assert.deepEqual(h.opened, []);
});

test("a single GUI client claims opening and wrong or duplicate acknowledgements are refused", async () => {
  const h = harness({ attached: ["gui-1", "gui-2"] });
  const pending = h.opener(event(), "generation_start");
  const requestId = requestIdOf(h.emitted[0]!);
  const base = { requestId, sessionID: "s", artifactId: "artifact-1" };
  assert.deepEqual(h.opener.confirm({ ...base, clientId: "gui-1", sessionID: "other", phase: "opening" }), {
    accepted: false,
  });
  assert.deepEqual(h.opener.confirm({ ...base, clientId: "gui-1", artifactId: "other", phase: "opening" }), {
    accepted: false,
  });
  assert.deepEqual(h.opener.confirm({ ...base, clientId: "unattached", phase: "opening" }), { accepted: false });
  assert.deepEqual(h.opener.confirm({ ...base, clientId: "gui-1", phase: "panel", panel: "visible" }), {
    accepted: false,
  });
  assert.deepEqual(h.opener.confirm({ ...base, clientId: "gui-2", phase: "opening" }), { accepted: true });
  assert.deepEqual(h.opener.confirm({ ...base, clientId: "gui-1", phase: "opening" }), { accepted: false });
  assert.deepEqual(h.opener.confirm({ ...base, clientId: "gui-2", phase: "opening" }), { accepted: false });
  assert.deepEqual(h.opener.confirm({ ...base, clientId: "gui-2", phase: "panel" }), { accepted: false });
  assert.deepEqual(h.opener.confirm({ ...base, clientId: "gui-2", phase: "panel", panel: "active" }), {
    accepted: false,
  });
  assert.deepEqual(h.opener.confirm({ ...base, clientId: "gui-2", phase: "panel", panel: "open" }), {
    accepted: false,
  });
  assert.deepEqual(h.opener.confirm({ ...base, clientId: "gui-1", phase: "panel", panel: "visible" }), {
    accepted: false,
  });
  assert.deepEqual(h.opener.confirm({ ...base, clientId: "gui-2", phase: "panel", panel: "visible" }), {
    accepted: true,
  });
  assert.equal(await pending, "gui");
  assert.deepEqual(h.opened, []);
  assert.deepEqual(h.opener.confirm({ ...base, clientId: "gui-2", phase: "panel", panel: "visible" }), {
    accepted: false,
  });
});

test("unclaimed stale GUI attachment falls back to one browser open and late confirmation is refused", async () => {
  const h = harness({ attached: ["gui-1"] });
  const pending = h.opener(event(), "generation_start");
  const requestId = requestIdOf(h.emitted[0]!);
  h.timer.advance(100);
  assert.equal(await pending, "browser");
  assert.deepEqual(h.opened, ["https://artifacts.example/artifact/artifact-1"]);
  assert.deepEqual(
    h.opener.confirm({
      requestId,
      clientId: "gui-1",
      sessionID: "s",
      artifactId: "artifact-1",
      phase: "opening",
    }),
    { accepted: false },
  );
  assert.equal(h.opened.length, 1);
});

test("an accepted GUI claim is not revoked by a later emission rejection", async () => {
  const timer = scheduler();
  const opened: string[] = [];
  let requestId: string | undefined;
  let rejectEmit!: (error: Error) => void;
  const opener = createAssociationOpener({
    emitEvent: (_value, id) => {
      requestId = id;
      return new Promise<void>((_resolve, reject) => {
        rejectEmit = reject;
      });
    },
    openExternal: async (url) => {
      opened.push(url);
    },
    viewerUrl: (artifactId) => `https://artifacts.example/artifact/${encodeURIComponent(artifactId)}`,
    now: timer.now,
    schedule: timer.schedule,
    confirmationTimeoutMs: 100,
    panelTimeoutMs: 200,
    presenceTtlMs: 300,
  });
  opener.attached({ attached: true, clientId: "gui-1" });
  const pending = opener(event(), "generation_start");
  assert.ok(requestId);
  const base = { requestId, sessionID: "s", artifactId: "artifact-1" };
  assert.deepEqual(opener.confirm({ ...base, clientId: "gui-1", phase: "opening" }), { accepted: true });
  rejectEmit(new Error("emit failed after claim"));
  await Promise.resolve();
  await Promise.resolve();
  timer.advance(5);
  assert.deepEqual(opened, []);
  assert.deepEqual(opener.confirm({ ...base, clientId: "gui-1", phase: "panel", panel: "visible" }), {
    accepted: true,
  });
  assert.equal(await pending, "gui");
  assert.deepEqual(opened, []);
});

test("a claimed slow or failed GUI is bounded and falls back to the browser", async () => {
  const slow = harness({ attached: ["gui-1"] });
  const pending = slow.opener(event(), "generation_start");
  const requestId = requestIdOf(slow.emitted[0]!);
  assert.deepEqual(
    slow.opener.confirm({ requestId, clientId: "gui-1", sessionID: "s", artifactId: "artifact-1", phase: "opening" }),
    { accepted: true },
  );
  slow.timer.advance(90);
  assert.deepEqual(slow.opened, []);
  slow.timer.advance(110);
  assert.equal(await pending, "browser");
  assert.deepEqual(slow.opened, ["https://artifacts.example/artifact/artifact-1"]);
  slow.timer.advance(1_000);
  assert.equal(slow.opened.length, 1);
  assert.deepEqual(
    slow.opener.confirm({
      requestId,
      clientId: "gui-1",
      sessionID: "s",
      artifactId: "artifact-1",
      phase: "panel",
      panel: "visible",
    }),
    { accepted: false },
  );

  const failed = harness({ attached: ["gui-1"] });
  const failedPending = failed.opener(event(), "generation_start");
  const failedId = requestIdOf(failed.emitted[0]!);
  failed.opener.confirm({
    requestId: failedId,
    clientId: "gui-1",
    sessionID: "s",
    artifactId: "artifact-1",
    phase: "opening",
  });
  assert.deepEqual(
    failed.opener.confirm({
      requestId: failedId,
      clientId: "gui-1",
      sessionID: "s",
      artifactId: "artifact-1",
      phase: "failed",
    }),
    { accepted: true },
  );
  assert.equal(await failedPending, "browser");
  assert.deepEqual(failed.opened, ["https://artifacts.example/artifact/artifact-1"]);
});

test("detach falls back to the browser for both unclaimed and claimed requests", async () => {
  const h = harness({ attached: ["gui-a", "gui-b"] });
  const pending = h.opener(event(), "generation_start");
  const requestId = requestIdOf(h.emitted[0]!);
  assert.deepEqual(h.opener.attached({ attached: false, clientId: "gui-a" }), { attached: true });
  assert.deepEqual(h.opened, []);
  assert.deepEqual(
    h.opener.confirm({ requestId, clientId: "gui-b", sessionID: "s", artifactId: "artifact-1", phase: "opening" }),
    { accepted: true },
  );
  assert.deepEqual(h.opener.attached({ attached: false, clientId: "gui-b" }), { attached: false });
  assert.equal(await pending, "browser");
  assert.equal(h.opened.length, 1);
  h.timer.advance(200);
  assert.equal(h.opened.length, 1);

  const unclaimed = harness({ attached: ["gui-a"] });
  const pendingUnclaimed = unclaimed.opener(event(), "generation_start");
  assert.deepEqual(unclaimed.opener.attached({ attached: false, clientId: "gui-a" }), { attached: false });
  assert.equal(await pendingUnclaimed, "browser");
  assert.equal(unclaimed.opened.length, 1);
});

test("failed confirmation after a claim opens the browser once", async () => {
  const h = harness({ attached: ["gui-1"] });
  const pending = h.opener(event(), "generation_start");
  const requestId = requestIdOf(h.emitted[0]!);
  const base = { requestId, clientId: "gui-1", sessionID: "s", artifactId: "artifact-1" };
  assert.deepEqual(h.opener.confirm({ ...base, phase: "opening" }), { accepted: true });
  assert.deepEqual(h.opener.confirm({ ...base, phase: "failed" }), { accepted: true });
  assert.equal(await pending, "browser");
  assert.deepEqual(h.opened, ["https://artifacts.example/artifact/artifact-1"]);
  assert.deepEqual(h.opener.confirm({ ...base, phase: "failed" }), { accepted: false });
  h.timer.advance(1_000);
  assert.equal(h.opened.length, 1);
});

test("claim timeout opens the browser once", async () => {
  const h = harness({ attached: ["gui-1"] });
  const pending = h.opener(event(), "generation_start");
  const requestId = requestIdOf(h.emitted[0]!);
  const base = { requestId, clientId: "gui-1", sessionID: "s", artifactId: "artifact-1" };
  assert.deepEqual(h.opener.confirm({ ...base, phase: "opening" }), { accepted: true });
  h.timer.advance(199);
  assert.deepEqual(h.opened, []);
  h.timer.advance(1);
  assert.equal(await pending, "browser");
  assert.deepEqual(h.opened, ["https://artifacts.example/artifact/artifact-1"]);
  h.timer.advance(1_000);
  assert.equal(h.opened.length, 1);
});

test("detach after a claim opens the browser once", async () => {
  const h = harness({ attached: ["gui-1"] });
  const pending = h.opener(event(), "generation_start");
  const requestId = requestIdOf(h.emitted[0]!);
  assert.deepEqual(
    h.opener.confirm({ requestId, clientId: "gui-1", sessionID: "s", artifactId: "artifact-1", phase: "opening" }),
    { accepted: true },
  );
  assert.deepEqual(h.opener.attached({ attached: false, clientId: "gui-1" }), { attached: false });
  assert.equal(await pending, "browser");
  assert.deepEqual(h.opened, ["https://artifacts.example/artifact/artifact-1"]);
  h.timer.advance(1_000);
  assert.equal(h.opened.length, 1);
});

test("emit rejection after a claim is ignored and the panel can still confirm", async () => {
  const timer = scheduler();
  const opened: string[] = [];
  let requestId: string | undefined;
  let rejectEmit!: (error: Error) => void;
  const opener = createAssociationOpener({
    emitEvent: (_value, id) => {
      requestId = id;
      return new Promise<void>((_resolve, reject) => {
        rejectEmit = reject;
      });
    },
    openExternal: async (url) => {
      opened.push(url);
    },
    viewerUrl: (artifactId) => `https://artifacts.example/artifact/${encodeURIComponent(artifactId)}`,
    now: timer.now,
    schedule: timer.schedule,
    confirmationTimeoutMs: 100,
    panelTimeoutMs: 200,
    presenceTtlMs: 300,
  });
  opener.attached({ attached: true, clientId: "gui-1" });
  const pending = opener(event(), "generation_start");
  assert.ok(requestId);
  const base = { requestId, sessionID: "s", artifactId: "artifact-1" };
  assert.deepEqual(opener.confirm({ ...base, clientId: "gui-1", phase: "opening" }), { accepted: true });
  rejectEmit(new Error("emit failed after claim"));
  await Promise.resolve();
  await Promise.resolve();
  timer.advance(5);
  assert.deepEqual(opened, []);
  assert.deepEqual(opener.confirm({ ...base, clientId: "gui-1", phase: "panel", panel: "visible" }), {
    accepted: true,
  });
  assert.equal(await pending, "gui");
  assert.deepEqual(opened, []);
  timer.advance(1_000);
  assert.deepEqual(opened, []);
});

test("expired presence is treated as absent instead of waiting for confirmation", async () => {
  const h = harness({ attached: ["gui-1"] });
  h.timer.advance(301);
  assert.equal(h.opener.isGuiAttached(), false);
  assert.equal(await h.opener(event(), "generation_start"), "browser");
  assert.equal(h.opened.length, 1);
});

test("replays and concurrent duplicates share one attempt, attempts stay bounded and dispose cleans up", async () => {
  const direct = harness();
  assert.equal(await direct.opener(event(), "generation_start"), "browser");
  assert.equal(await direct.opener(event(), "generation_start"), "browser");
  assert.equal(direct.emitted.length, 1);
  assert.equal(direct.opened.length, 1);

  const h = harness({ attached: ["gui-1"] });
  const first = h.opener(event(), "generation_start");
  const second = h.opener(event(), "generation_start");
  assert.equal(h.emitted.length, 1);
  const requestId = requestIdOf(h.emitted[0]!);
  h.opener.confirm({ requestId, clientId: "gui-1", sessionID: "s", artifactId: "artifact-1", phase: "opening" });
  h.opener.confirm({
    requestId,
    clientId: "gui-1",
    sessionID: "s",
    artifactId: "artifact-1",
    phase: "panel",
    panel: "visible",
  });
  assert.deepEqual(await Promise.all([first, second]), ["gui", "gui"]);
  assert.equal(await h.opener(event(), "generation_start"), "gui");
  assert.equal(h.emitted.length, 1);
  assert.equal(h.opened.length, 0);

  const bounded = harness({ maxAttempts: 2 });
  await bounded.opener(event({ artifactId: "a" }), "generation_start");
  await bounded.opener(event({ artifactId: "b" }), "generation_start");
  await bounded.opener(event({ artifactId: "a" }), "generation_start");
  assert.equal(bounded.opened.length, 2);
  await bounded.opener(event({ artifactId: "c" }), "generation_start");
  await bounded.opener(event({ artifactId: "a" }), "generation_start");
  assert.equal(bounded.opened.length, 4);

  const disposed = harness({ attached: ["gui-1"] });
  const pending = disposed.opener(event(), "generation_start");
  disposed.opener.dispose();
  assert.equal(await pending, "none");
  disposed.timer.advance(1_000);
  assert.deepEqual(disposed.opened, []);
});

test("emit and browser failures resolve without rejecting", async () => {
  const failingEmit = createAssociationOpener({
    emitEvent: async () => {
      throw new Error("emit failed");
    },
    openExternal: async () => {
      throw new Error("no browser");
    },
    viewerUrl: (artifactId) => `https://artifacts.example/artifact/${artifactId}`,
  });
  failingEmit.attached({ attached: true, clientId: "gui" });
  assert.equal(await failingEmit(event(), "generation_start"), "browser");

  const failingBrowser = createAssociationOpener({
    emitEvent: async () => {},
    openExternal: async () => {
      throw new Error("no browser");
    },
    viewerUrl: (artifactId) => `https://artifacts.example/artifact/${artifactId}`,
  });
  assert.equal(await failingBrowser(event(), "generation_start"), "browser");
});

test("recording an association does not wait for panel confirmation or page load failure", async () => {
  const h = harness({ attached: ["gui-1"] });
  const stored = new Map<string, unknown>();
  const associations = new Associations(
    {
      get: async (key) => stored.get(key),
      set: async (key, value) => {
        stored.set(key, value);
      },
    },
    (value, method) => {
      void h.opener(value, method).catch(() => undefined);
      return Promise.resolve();
    },
  );
  await associations.record("generation_start", "s", { kind: "doc" }, { artifactId: "artifact-1" });
  assert.equal(h.emitted.length, 1);
  assert.equal((await associations.list("s"))[0]?.artifactId, "artifact-1");
  assert.equal(h.opened.length, 0);
  h.timer.advance(100);
  assert.equal(h.opened.length, 1);
});
