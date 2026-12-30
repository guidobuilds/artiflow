import assert from "node:assert/strict";
import { test } from "node:test";

import type { Scene } from "@artiflow/domain/scene";

import { createSceneSaver, sceneWithServerHtml } from "../apps/dashboard/src/canvas/scene-html-sync.ts";

const sceneOf = (html: Record<string, string>, x = 0): Scene =>
  ({
    formatVersion: 2,
    pages: [],
    nodes: [],
    frames: Object.entries(html).map(([id, value]) => ({ id, name: id, x, y: 0, w: 10, h: 10, html: value })),
  }) as unknown as Scene;
const htmlOf = (scene: Scene) => scene.frames.map((frame) => frame.html);
const saved = { ok: true, value: {} } as never;

test("a canvas change carries the server's artboard content, and its own when it changed it", () => {
  const next = sceneWithServerHtml(
    sceneOf({ a: "old", b: "mine", c: "new" }, 5),
    sceneOf({ a: "old", b: "old" }),
    sceneOf({ a: "server", b: "server" }),
  );
  assert.deepEqual(htmlOf(next), ["server", "mine", "new"]);
  assert.equal(next.frames[0]?.x, 5);
});

test("the server is read only after an element edit, and a repeated request sends the same content", async () => {
  let behind = false;
  let reads = 0;
  let server = "server";
  const sent: unknown[] = [];
  const save = createSceneSaver({
    htmlBehind: () => behind,
    savedBase: () => sceneOf({ a: "old" }),
    read: async () => {
      reads += 1;
      return { ok: true, value: { seq: 4, scene: sceneOf({ a: server }) } } as never;
    },
    save: async (scene) => {
      sent.push(htmlOf(scene)[0]);
      return saved;
    },
  });
  await save(sceneOf({ a: "old" }), 4, "one");
  assert.equal(reads, 0);
  behind = true;
  await save(sceneOf({ a: "old" }), 4, "two");
  server = "later";
  await save(sceneOf({ a: "old" }), 4, "two");
  await save(sceneOf({ a: "old" }), 3, "three");
  assert.deepEqual(sent, ["old", "server", "server", "old"]);
});

test("a server that cannot be read sends nothing", async () => {
  const failed = { ok: false, code: "network", error: "", signInRequired: false } as const;
  const save = createSceneSaver({
    htmlBehind: () => true,
    savedBase: () => sceneOf({ a: "old" }),
    read: async () => failed,
    save: async () => assert.fail("nothing is sent"),
  });
  assert.equal(await save(sceneOf({ a: "old" }), 1, "one"), failed);
});

const sceneWithNotes = (html: Record<string, string>, noteIds: readonly string[]): Scene =>
  ({
    ...sceneOf(html),
    nodes: noteIds.map((id) => ({ id, type: "text", text: id, x: 0, y: 0, w: 10, h: 10 })),
  }) as unknown as Scene;

test("a scene save with a gap keeps the server html when nothing else changed", async () => {
  const sent: Scene[] = [];
  const save = createSceneSaver({
    htmlBehind: () => true,
    seenSeq: () => 3,
    savedBase: () => sceneOf({ orders: "old", checkout: "old" }),
    read: async () => ({ ok: true, value: { seq: 5, scene: sceneOf({ orders: "old", checkout: "server" }) } }) as never,
    save: async (next) => {
      sent.push(next);
      return saved;
    },
  });
  const result = await save(sceneOf({ orders: "old", checkout: "old" }), 5, "one");
  assert.equal(result.ok, true, "a gap with only artboard html changed still saves");
  assert.deepEqual(htmlOf(sent[0]!), ["old", "server"], "the save carries the server html");
});

test("a scene save with a gap refuses when the server scene added a note", async () => {
  let saves = 0;
  const save = createSceneSaver({
    htmlBehind: () => true,
    seenSeq: () => 3,
    savedBase: () => sceneWithNotes({ orders: "old" }, ["note-1"]),
    read: async () =>
      ({ ok: true, value: { seq: 5, scene: sceneWithNotes({ orders: "server" }, ["note-1", "note-2"]) } }) as never,
    save: async () => {
      saves += 1;
      return saved;
    },
  });
  const result = await save(sceneWithNotes({ orders: "old" }, ["note-1"]), 5, "one");
  assert.equal(result.ok, false);
  assert.equal(result.ok ? "" : result.code, "concurrent_edit", "a note added by another writer is a conflict");
  assert.equal(saves, 0, "the conflicting scene save is not sent");
});

test("a scene save with a gap refuses when the local scene removes an artboard whose server html was not seen", async () => {
  let saves = 0;
  const save = createSceneSaver({
    htmlBehind: () => true,
    seenSeq: () => 3,
    savedBase: () => sceneOf({ orders: "old", checkout: "old" }),
    read: async () => ({ ok: true, value: { seq: 5, scene: sceneOf({ orders: "old", checkout: "server" }) } }) as never,
    save: async () => {
      saves += 1;
      return saved;
    },
  });
  const result = await save(sceneOf({ orders: "old" }), 5, "one");
  assert.equal(result.ok, false);
  assert.equal(
    result.ok ? "" : result.code,
    "concurrent_edit",
    "removing an artboard with unseen server html is a conflict",
  );
  assert.equal(saves, 0, "the conflicting scene save is not sent");
});

test("a scene save with a gap and no own artboard write keeps the server html", async () => {
  const sent: Scene[] = [];
  const save = createSceneSaver({
    htmlBehind: () => false,
    seenSeq: () => 3,
    savedBase: () => sceneWithNotes({ orders: "old", checkout: "old" }, ["note-1"]),
    read: async () =>
      ({
        ok: true,
        value: { seq: 5, scene: sceneWithNotes({ orders: "old", checkout: "server" }, ["note-1"]) },
      }) as never,
    save: async (next) => {
      sent.push(next);
      return saved;
    },
  });
  const result = await save(sceneWithNotes({ orders: "old", checkout: "old" }, []), 5, "one");
  assert.equal(result.ok, true, "a gap with only artboard html changed still saves");
  assert.deepEqual(htmlOf(sent[0]!), ["old", "server"], "the save carries the server html");
  assert.equal(sent[0]?.nodes?.length, 0, "the local note removal is sent");
});

test("a scene save with a gap refuses when the scene and the server changed the same html", async () => {
  let saves = 0;
  const save = createSceneSaver({
    htmlBehind: () => false,
    seenSeq: () => 3,
    savedBase: () => sceneOf({ orders: "old", checkout: "old" }),
    read: async () => ({ ok: true, value: { seq: 5, scene: sceneOf({ orders: "server", checkout: "old" }) } }) as never,
    save: async () => {
      saves += 1;
      return saved;
    },
  });
  const result = await save(sceneOf({ orders: "mine", checkout: "old" }), 5, "one");
  assert.equal(result.ok, false);
  assert.equal(result.ok ? "" : result.code, "concurrent_edit", "changing the same html on both sides is a conflict");
  assert.equal(saves, 0, "the conflicting scene save is not sent");
});

test("a scene save without a gap does not read the server", async () => {
  const sent: Scene[] = [];
  let reads = 0;
  const save = createSceneSaver({
    htmlBehind: () => false,
    seenSeq: () => 5,
    savedBase: () => sceneOf({ orders: "old" }),
    read: async () => {
      reads += 1;
      return { ok: true, value: { seq: 5, scene: sceneOf({ orders: "server" }) } } as never;
    },
    save: async (next) => {
      sent.push(next);
      return saved;
    },
  });
  const result = await save(sceneOf({ orders: "mine" }), 5, "one");
  assert.equal(result.ok, true);
  assert.equal(reads, 0, "without a gap or a written artboard nothing is read");
  assert.deepEqual(htmlOf(sent[0]!), ["mine"], "the local html is sent");
});

test("an own artboard write is not taken as a local change of the scene", async () => {
  const sent: Scene[] = [];
  const save = createSceneSaver({
    htmlBehind: () => false,
    seenSeq: () => 3,
    ownWritten: () => new Set(["orders"]),
    savedBase: () => sceneOf({ orders: "old", checkout: "old" }),
    read: async () => ({ ok: true, value: { seq: 5, scene: sceneOf({ orders: "server", checkout: "old" }) } }) as never,
    save: async (next) => {
      sent.push(next);
      return saved;
    },
  });
  const result = await save(sceneOf({ orders: "mine", checkout: "old" }), 5, "one");
  assert.equal(result.ok, true);
  assert.deepEqual(htmlOf(sent[0]!), ["server", "old"], "the server html wins over an own artboard write");
});
