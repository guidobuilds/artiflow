import assert from "node:assert/strict";
import test from "node:test";
import { ConsentFlow, type ConsentSnapshot } from "../plugins/opencode/src/gui-auth.ts";

test("sign-in publishes a consent-waiting state that Cancel aborts and clears", async () => {
  const snapshots: ConsentSnapshot[] = [];
  const attempt: { signal?: AbortSignal; reject?: (error: Error) => void } = {};
  const flow = new ConsentFlow(
    (options) =>
      new Promise((_resolve, reject) => {
        attempt.signal = options.signal;
        attempt.reject = reject;
      }),
    () => assert.fail("a cancelled sign-in must not reload the artifact"),
    (snapshot) => snapshots.push(snapshot),
  );
  assert.deepEqual(flow.snapshot(), { status: "idle", message: "" });
  const signing = flow.signIn();
  assert.deepEqual(flow.snapshot(), { status: "pending", message: "" });
  assert.equal(attempt.signal?.aborted, false);
  flow.cancel();
  assert.deepEqual(flow.snapshot(), { status: "idle", message: "" });
  assert.equal(attempt.signal?.aborted, true);
  attempt.reject?.(new Error("aborted"));
  await signing;
  assert.deepEqual(flow.snapshot(), { status: "idle", message: "" });
  assert.deepEqual(
    snapshots.map((snapshot) => snapshot.status),
    ["pending", "idle"],
  );
});

test("a consent success authenticates the panel once and reloads the artifact", async () => {
  const snapshots: ConsentSnapshot[] = [];
  const reloads: string[] = [];
  const flow = new ConsentFlow(
    async () => ({ ok: true }),
    () => {
      reloads.push("reload");
    },
    (snapshot) => snapshots.push(snapshot),
  );
  await flow.signIn();
  assert.deepEqual(flow.snapshot(), { status: "authenticated", message: "" });
  assert.deepEqual(reloads, ["reload"]);
  assert.deepEqual(
    snapshots.map((snapshot) => snapshot.status),
    ["pending", "authenticated"],
  );
});

test("a success that arrives after Cancel is ignored: idle state and no reload", async () => {
  let resolveConsent!: (result: { ok: true }) => void;
  const reloads: string[] = [];
  const flow = new ConsentFlow(
    () =>
      new Promise((resolve) => {
        resolveConsent = resolve;
      }),
    () => {
      reloads.push("reload");
    },
  );
  const signing = flow.signIn();
  flow.cancel();
  resolveConsent({ ok: true });
  await signing;
  assert.deepEqual(flow.snapshot(), { status: "idle", message: "" });
  assert.deepEqual(reloads, []);
});

test("a second sign-in click while consent is pending keeps one attempt", async () => {
  let attempts = 0;
  let resolveConsent!: (result: { ok: true }) => void;
  const flow = new ConsentFlow(
    () => {
      attempts += 1;
      return new Promise((resolve) => {
        resolveConsent = resolve;
      });
    },
    () => {},
  );
  const first = flow.signIn();
  await flow.signIn();
  assert.equal(attempts, 1);
  resolveConsent({ ok: true });
  await first;
  assert.equal(flow.snapshot().status, "authenticated");
});

test("consent failures publish an error state and never reload", async () => {
  const reloads: string[] = [];
  const reload = () => {
    reloads.push("reload");
  };
  const denied = new ConsentFlow(async () => ({ error: "denied" }), reload);
  await denied.signIn();
  assert.deepEqual(denied.snapshot(), { status: "error", message: "Artiflow sign-in failed: denied" });
  const offline = new ConsentFlow(async () => {
    throw new Error("offline");
  }, reload);
  await offline.signIn();
  assert.deepEqual(offline.snapshot(), { status: "error", message: "Unable to open Artiflow sign-in." });
  assert.deepEqual(reloads, []);
});

test("a failed artifact reload keeps the authenticated state", async () => {
  const flow = new ConsentFlow(
    async () => ({ ok: true }),
    async () => {
      throw new Error("viewer unavailable");
    },
  );
  await flow.signIn();
  assert.deepEqual(flow.snapshot(), { status: "authenticated", message: "" });
});
