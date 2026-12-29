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
