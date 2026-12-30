import assert from "node:assert/strict";
import { test } from "node:test";

import {
  SCENE_FORMAT_VERSION,
  canonicalScene,
  readScene,
  validateScene,
  type Scene,
  type SceneNode,
} from "@artiflow/domain/scene";
import { applySceneOperations, diffSceneOperations, type SceneOperation } from "@artiflow/domain/scene-operations";
import { FIXTURE_PAGE } from "./scene-fixtures.ts";

const accepted = (input: unknown): Scene => {
  const result = validateScene(input);
  assert.equal(result.ok, true, result.ok ? "" : `${result.reason} at ${result.path}`);
  if (!result.ok) throw new Error("unreachable");
  return result.value;
};

const base = (): Record<string, unknown> => ({
  formatVersion: SCENE_FORMAT_VERSION,
  pages: [FIXTURE_PAGE],
  frames: [
    {
      id: "f1",
      page: FIXTURE_PAGE.id,
      name: "Home",
      x: 100,
      y: 50,
      w: 200,
      h: 100,
      nodes: [
        { id: "n1", type: "rect", x: 10, y: 20, w: 30, h: 40, fill: "#ffffff" },
        { id: "n2", type: "rect", x: 60, y: 10, w: 20, h: 20, fill: "#000000" },
      ],
    },
    {
      id: "f2",
      page: FIXTURE_PAGE.id,
      name: "Settings",
      x: 400,
      y: 20,
      w: 100,
      h: 100,
      nodes: [{ id: "n3", type: "rect", x: 5, y: 6, w: 7, h: 8, fill: "#0af" }],
    },
  ],
});

const refusalOf = (
  scene: Scene,
  operations: SceneOperation[],
): { reason: string; opIndex: number; detail: Record<string, unknown> } => {
  const result = applySceneOperations(scene, operations);
  assert.equal(result.ok, false, "the batch is refused");
  if (result.ok) throw new Error("unreachable");
  return { reason: result.reason, opIndex: result.opIndex, detail: result.detail };
};

const outcomeOf = (scene: Scene, operations: SceneOperation[]) => {
  const result = applySceneOperations(scene, operations);
  assert.equal(result.ok, true, result.ok ? "" : `${result.reason} at ${String(result.detail.path)}`);
  if (!result.ok) throw new Error("unreachable");
  return result.value;
};

const idsOf = (scene: Scene): string[] =>
  scene.frames.flatMap((frame) => [frame.id, ...frame.nodes.map((node) => node.id)]);

const nodeOf = (scene: Scene, id: string) =>
  scene.frames.flatMap((frame) => frame.nodes).find((node) => node.id === id);

const asNode = (value: Record<string, unknown>): SceneNode => value as unknown as SceneNode;

test("add_node appends one node and reports its absolute box", () => {
  const value = outcomeOf(accepted(base()), [
    { op: "add_node", frameId: "f1", node: asNode({ id: "n4", type: "rect", x: 5, y: 6, w: 7, h: 8, fill: "#0af" }) },
  ]);
  assert.equal(value.applied, 1);
  assert.deepEqual(value.boxes, [{ id: "n4", frameId: "f1", x: 105, y: 56, w: 7, h: 8 }]);
  assert.deepEqual(value.violations, [], "a sound batch reports no violation");
  assert.equal(value.scene.frames[0]?.nodes.length, 3);
  assert.equal(value.scene.frames[0]?.nodes[2]?.id, "n4");
});

test("add_frame appends one frame with its nodes and reports their absolute boxes", () => {
  const value = outcomeOf(accepted(base()), [
    {
      op: "add_frame",
      frame: {
        id: "f3",
        name: "New",
        x: 10,
        y: 20,
        w: 100,
        h: 100,
        nodes: [{ id: "n4", type: "rect", x: 1, y: 2, w: 3, h: 4, fill: "#fff" }],
      },
    },
  ]);
  assert.deepEqual(
    value.scene.frames.map((frame) => frame.id),
    ["f1", "f2", "f3"],
  );
  assert.deepEqual(value.boxes, [{ id: "n4", frameId: "f3", x: 11, y: 22, w: 3, h: 4 }]);
  assert.deepEqual(value.violations, []);
});

test("update_node changes only the given properties and keeps the absolute box", () => {
  const value = outcomeOf(accepted(base()), [{ op: "update_node", id: "n1", props: { fill: "#123456", radius: 4 } }]);
  const node = nodeOf(value.scene, "n1");
  assert.equal(node?.type === "rect" && node.fill, "#123456");
  assert.equal(node?.type === "rect" && node.radius, 4);
  assert.deepEqual(value.boxes, [{ id: "n1", frameId: "f1", x: 110, y: 70, w: 30, h: 40 }]);
  assert.equal(nodeOf(value.scene, "n2")?.type, "rect", "an untouched node keeps its shape");
});

test("move_node moves and optionally resizes inside the node's frame", () => {
  const moved = outcomeOf(accepted(base()), [{ op: "move_node", id: "n1", x: 40, y: 30 }]);
  assert.deepEqual(moved.boxes, [{ id: "n1", frameId: "f1", x: 140, y: 80, w: 30, h: 40 }]);
  const resized = outcomeOf(accepted(base()), [{ op: "move_node", id: "n1", x: 0, y: 0, w: 25, h: 35 }]);
  assert.deepEqual(resized.boxes, [{ id: "n1", frameId: "f1", x: 100, y: 50, w: 25, h: 35 }]);
  assert.equal(nodeOf(resized.scene, "n2")?.w, 20, "a sibling keeps its geometry");
});

test("reorder_node moves one node to an index inside its frame", () => {
  const value = outcomeOf(accepted(base()), [{ op: "reorder_node", id: "n1", index: 1 }]);
  assert.deepEqual(
    value.scene.frames[0]?.nodes.map((node) => node.id),
    ["n2", "n1"],
    "index 1 puts the node in front of its sibling",
  );
  assert.equal(value.applied, 1);
  assert.deepEqual(value.boxes, [], "a reordering changes no geometry");
  assert.deepEqual(value.violations, []);
  assert.equal(nodeOf(value.scene, "n1")?.x, 10, "the node keeps its coordinates");
  assert.equal(nodeOf(value.scene, "n2")?.x, 60, "the sibling keeps its coordinates");
  const back = outcomeOf(value.scene, [{ op: "reorder_node", id: "n1", index: 0 }]);
  assert.deepEqual(
    back.scene.frames[0]?.nodes.map((node) => node.id),
    ["n1", "n2"],
    "index 0 is the back of the frame",
  );
});

test("reorder_node refuses an index outside its frame or an unknown node", () => {
  for (const index of [-1, 2, 1.5]) {
    const refusal = refusalOf(accepted(base()), [{ op: "reorder_node", id: "n1", index }] as SceneOperation[]);
    assert.equal(refusal.reason, "invalid_arguments", String(index));
    assert.equal(refusal.detail.property, "index", String(index));
    assert.equal(refusal.opIndex, 0);
  }
  const notANumber = refusalOf(accepted(base()), [
    { op: "reorder_node", id: "n1", index: "1" },
  ] as unknown as SceneOperation[]);
  assert.equal(notANumber.reason, "invalid_arguments");
  assert.equal(notANumber.detail.property, "index");
  const missing = refusalOf(accepted(base()), [{ op: "reorder_node", id: "ghost", index: 0 }]);
  assert.equal(missing.reason, "unknown_node");
  assert.equal(missing.detail.id, "ghost");
});

test("remove_node drops the node and reports no box for it", () => {
  const value = outcomeOf(accepted(base()), [{ op: "remove_node", id: "n2" }]);
  assert.deepEqual(
    value.scene.frames[0]?.nodes.map((node) => node.id),
    ["n1"],
  );
  assert.deepEqual(value.boxes, []);
  assert.deepEqual(value.violations, []);
});

test("update_frame renames or moves a frame and reports its nodes' absolute boxes", () => {
  const renamed = outcomeOf(accepted(base()), [{ op: "update_frame", id: "f2", props: { name: "Second" } }]);
  assert.equal(renamed.scene.frames[1]?.name, "Second");
  assert.deepEqual(renamed.boxes, [{ id: "n3", frameId: "f2", x: 405, y: 26, w: 7, h: 8 }]);
  const moved = outcomeOf(accepted(base()), [{ op: "update_frame", id: "f2", props: { x: 0, y: 0 } }]);
  assert.deepEqual(moved.boxes, [{ id: "n3", frameId: "f2", x: 5, y: 6, w: 7, h: 8 }]);
});

test("remove_frame drops the frame and its nodes", () => {
  const value = outcomeOf(accepted(base()), [{ op: "remove_frame", id: "f2" }]);
  assert.deepEqual(
    value.scene.frames.map((frame) => frame.id),
    ["f1"],
  );
  assert.deepEqual(value.boxes, []);
  assert.equal(nodeOf(value.scene, "n3"), undefined);
});

test("replace_scene is the escape hatch and reports the boxes of the whole new scene", () => {
  const replacement = accepted({
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [FIXTURE_PAGE],
    frames: [
      {
        id: "z",
        name: "Only",
        x: 0,
        y: 0,
        w: 50,
        h: 50,
        nodes: [{ id: "z1", type: "rect", x: 1, y: 1, w: 2, h: 2, fill: "#fff" }],
      },
    ],
  });
  const value = outcomeOf(accepted(base()), [{ op: "replace_scene", scene: replacement }]);
  assert.deepEqual(
    value.scene.frames.map((frame) => frame.id),
    ["z"],
  );
  assert.deepEqual(value.boxes, [{ id: "z1", frameId: "z", x: 1, y: 1, w: 2, h: 2 }]);
  assert.equal(canonicalScene(value.scene), canonicalScene(replacement), "the bytes are the replacement's");
});

test("an added id that already exists refuses instead of replacing", () => {
  for (const operations of [
    [
      {
        op: "add_node",
        frameId: "f2",
        node: asNode({ id: "n1", type: "rect", x: 0, y: 0, w: 5, h: 5, fill: "#fff" }),
      },
    ],
    [
      {
        op: "add_frame",
        frame: { id: "f1", name: "Copy", x: 0, y: 0, w: 10, h: 10, nodes: [] },
      },
    ],
    [{ op: "add_node", frameId: "f1", node: asNode({ id: "f2", type: "rect", x: 0, y: 0, w: 5, h: 5, fill: "#fff" }) }],
  ] as SceneOperation[][]) {
    const refusal = refusalOf(accepted(base()), operations);
    assert.equal(refusal.reason, "duplicate_id");
    assert.equal(refusal.opIndex, 0);
  }
});

test("adding a node of a type the renderer cannot draw refuses by name", () => {
  const refusal = refusalOf(accepted(base()), [
    { op: "add_node", frameId: "f1", node: asNode({ id: "n4", type: "video", x: 0, y: 0, w: 5, h: 5 }) },
  ]);
  assert.equal(refusal.reason, "unknown_node_type");
  assert.equal(refusal.opIndex, 0);
  assert.equal(refusal.detail.type, "video");
});

test("adding a node outside its frame keeps the position the caller asked for", () => {
  const outcome = outcomeOf(accepted(base()), [
    {
      op: "add_node",
      frameId: "f1",
      node: asNode({ id: "n4", type: "rect", x: 180, y: -20, w: 30, h: 10, fill: "#fff" }),
    },
  ]);
  assert.deepEqual(
    outcome.scene.frames[0]?.nodes.find((node) => node.id === "n4"),
    { id: "n4", type: "rect", x: 180, y: -20, w: 30, h: 10, fill: "#fff" },
    "the node is added where the caller put it",
  );
});

test("moving a node outside its frame places it there instead of refusing", () => {
  const beyond = outcomeOf(accepted(base()), [{ op: "move_node", id: "n1", x: 190, y: 0 }]);
  assert.deepEqual(
    beyond.scene.frames[0]?.nodes.find((node) => node.id === "n1"),
    {
      id: "n1",
      type: "rect",
      x: 190,
      y: 0,
      w: 30,
      h: 40,
      fill: "#ffffff",
    },
  );
  const negative = outcomeOf(accepted(base()), [{ op: "move_node", id: "n1", x: -1, y: -50 }]);
  assert.deepEqual(
    negative.scene.frames[0]?.nodes.find((node) => node.id === "n1"),
    {
      id: "n1",
      type: "rect",
      x: -1,
      y: -50,
      w: 30,
      h: 40,
      fill: "#ffffff",
    },
  );
});

test("resizing to zero refuses, whichever operation asks for it", () => {
  const cases: SceneOperation[][] = [
    [{ op: "move_node", id: "n1", x: 0, y: 0, w: 0 }],
    [{ op: "move_node", id: "n1", x: 0, y: 0, h: 0 }],
    [{ op: "update_node", id: "n1", props: { w: 0 } }],
    [{ op: "add_node", frameId: "f1", node: asNode({ id: "n4", type: "rect", x: 0, y: 0, w: 0, h: 5, fill: "#fff" }) }],
    [{ op: "update_frame", id: "f1", props: { h: 0 } }],
  ];
  for (const operations of cases) {
    const refusal = refusalOf(accepted(base()), operations);
    assert.equal(refusal.reason, "non_positive_size", JSON.stringify(operations));
    assert.equal(refusal.opIndex, 0);
  }
});

test("a coordinate that is not a finite number refuses", () => {
  for (const operations of [
    [{ op: "move_node", id: "n1", x: Number.NaN, y: 0 }],
    [{ op: "update_node", id: "n1", props: { y: Number.POSITIVE_INFINITY } }],
    [{ op: "add_frame", frame: { id: "f3", name: "Bad", x: 0, y: 0, w: Number.NaN, h: 10, nodes: [] } }],
  ] as SceneOperation[][]) {
    const refusal = refusalOf(accepted(base()), operations);
    assert.equal(refusal.reason, "non_finite_number");
    assert.equal(refusal.opIndex, 0);
  }
});

test("a property the renderer cannot honour refuses instead of landing in the scene", () => {
  for (const property of ["layout", "constraints", "componentId"]) {
    const refusal = refusalOf(accepted(base()), [
      { op: "update_node", id: "n1", props: { [property]: { mode: "auto" } } },
    ]);
    assert.equal(refusal.reason, "unsupported_property", property);
    assert.equal(refusal.detail.property, property);
    const onFrame = refusalOf(accepted(base()), [{ op: "update_frame", id: "f1", props: { [property]: "auto" } }]);
    assert.equal(onFrame.reason, "unsupported_property", property);
  }
});

test("an unknown address refuses by name", () => {
  const cases: [SceneOperation[], string, Record<string, unknown>][] = [
    [[{ op: "update_node", id: "ghost", props: { fill: "#fff" } }], "unknown_node", { id: "ghost" }],
    [[{ op: "remove_node", id: "ghost" }], "unknown_node", { id: "ghost" }],
    [[{ op: "move_node", id: "ghost", x: 0, y: 0 }], "unknown_node", { id: "ghost" }],
    [[{ op: "update_frame", id: "ghost", props: { name: "x" } }], "unknown_frame", { id: "ghost" }],
    [[{ op: "remove_frame", id: "ghost" }], "unknown_frame", { id: "ghost" }],
    [
      [
        {
          op: "add_node",
          frameId: "ghost",
          node: asNode({ id: "n4", type: "rect", x: 0, y: 0, w: 5, h: 5, fill: "#fff" }),
        },
      ],
      "unknown_frame",
      { frameId: "ghost" },
    ],
  ];
  for (const [operations, reason, detail] of cases) {
    const refusal = refusalOf(accepted(base()), operations);
    assert.equal(refusal.reason, reason, JSON.stringify(operations));
    assert.equal(refusal.opIndex, 0);
    for (const key of Object.keys(detail)) assert.equal(refusal.detail[key], detail[key], key);
  }
});

test("a node id cannot be renamed, an empty batch and an unknown operation refuse", () => {
  const renamed = refusalOf(accepted(base()), [{ op: "update_node", id: "n1", props: { id: "renamed" } }]);
  assert.equal(renamed.reason, "invalid_arguments");
  assert.equal(renamed.detail.property, "id");
  const empty = refusalOf(accepted(base()), []);
  assert.equal(empty.reason, "empty_operations");
  assert.equal(empty.opIndex, -1);
  const unknown = refusalOf(accepted(base()), [{ op: "scale_scene", factor: 2 }] as unknown as SceneOperation[]);
  assert.equal(unknown.reason, "unknown_operation");
  assert.equal(unknown.opIndex, 0);
});

test("a batch whose second operation fails leaves the input byte-identical", () => {
  const input = accepted(base());
  const before = canonicalScene(input);
  const snapshot = JSON.stringify(input);
  const result = applySceneOperations(input, [
    { op: "add_node", frameId: "f1", node: asNode({ id: "n4", type: "rect", x: 0, y: 0, w: 5, h: 5, fill: "#fff" }) },
    { op: "update_node", id: "n4", props: { w: 0 } },
  ]);
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.reason, "non_positive_size");
  assert.equal(result.opIndex, 1, "the refusal names the operation that failed");
  assert.equal(canonicalScene(input), before, "the input keeps its bytes");
  assert.equal(JSON.stringify(input), snapshot, "no operation touched the input object");
});

test("the same batch on the same scene serialises to the same bytes", () => {
  const operations: SceneOperation[] = [
    { op: "add_node", frameId: "f1", node: asNode({ id: "n4", type: "rect", x: 5, y: 5, w: 5, h: 5, fill: "#fff" }) },
    { op: "move_node", id: "n1", x: 40, y: 30 },
    { op: "update_node", id: "n2", props: { fill: "#abcdef" } },
  ];
  const first = outcomeOf(accepted(base()), operations);
  const second = outcomeOf(accepted(base()), operations);
  assert.equal(canonicalScene(first.scene), canonicalScene(second.scene));
  assert.deepEqual(idsOf(first.scene), ["f1", "n1", "n2", "n4", "f2", "n3"]);
  const reread = readScene(canonicalScene(first.scene));
  assert.equal(reread.ok, true);
  if (reread.ok) assert.equal(canonicalScene(reread.value), canonicalScene(first.scene));
  assert.deepEqual(
    first.boxes.map((box) => box.id),
    ["n1", "n2", "n4"],
    "boxes arrive in scene order whatever order the operations arrived in",
  );
});

test("a pure reordering diffs to one reorder operation, not a whole scene", () => {
  const before = accepted(base());
  const frame = before.frames[0]!;
  const after = accepted({
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [FIXTURE_PAGE],
    frames: [{ ...frame, nodes: [frame.nodes[1], frame.nodes[0]] }, before.frames[1]],
  });
  const operations = diffSceneOperations(before, after);
  assert.deepEqual(
    operations,
    [{ op: "reorder_node", id: "n2", index: 0 }],
    "a reordering is expressible, so it is not replaced whole",
  );
  const replay = applySceneOperations(before, operations);
  assert.equal(replay.ok, true);
  if (replay.ok) assert.equal(canonicalScene(replay.value.scene), canonicalScene(after));
});

test("a pure frame reordering diffs to reorder_frame and replays exactly", () => {
  const before = accepted(base());
  const after = accepted({
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [FIXTURE_PAGE],
    frames: [before.frames[1], before.frames[0]],
  });
  const operations = diffSceneOperations(before, after);
  assert.deepEqual(operations, [{ op: "reorder_frame", id: "f2", index: 0 }]);
  const replay = applySceneOperations(before, operations);
  assert.equal(replay.ok, true);
  if (replay.ok) assert.equal(canonicalScene(replay.value.scene), canonicalScene(after));
});

test("every ordering of frames diffs to reorder_frame operations that replay exactly", () => {
  const frame = (id: string, x: number): Record<string, unknown> => ({
    id,
    name: id.toUpperCase(),
    x,
    y: 0,
    w: 100,
    h: 100,
    nodes: [],
  });
  const frames = [frame("a", 0), frame("b", 200), frame("c", 400)];
  const before = accepted({ formatVersion: SCENE_FORMAT_VERSION, pages: [FIXTURE_PAGE], frames });
  const orders = [
    ["a", "b", "c"],
    ["a", "c", "b"],
    ["b", "a", "c"],
    ["b", "c", "a"],
    ["c", "a", "b"],
    ["c", "b", "a"],
  ];
  for (const order of orders) {
    const after = accepted({
      formatVersion: SCENE_FORMAT_VERSION,
      pages: [FIXTURE_PAGE],
      frames: order.map((id) => frames.find((entry) => entry.id === id)),
    });
    const operations = diffSceneOperations(before, after);
    const label = order.join();
    if (label === "a,b,c") {
      assert.deepEqual(operations, [], "the identity order needs no operation");
      continue;
    }
    assert.equal(
      operations.every((operation) => operation.op === "reorder_frame"),
      true,
      `${label}: only reorders, never a whole replacement`,
    );
    const replay = applySceneOperations(before, operations);
    assert.equal(replay.ok, true, label);
    if (replay.ok) assert.equal(canonicalScene(replay.value.scene), canonicalScene(after), label);
  }
});

test("a frame reorder mixed with an addition, a removal and an update replays without replace_scene", () => {
  const before = accepted({
    ...base(),
    frames: [
      ...(base().frames as Record<string, unknown>[]),
      {
        id: "f3",
        page: FIXTURE_PAGE.id,
        name: "Third",
        x: 700,
        y: 0,
        w: 100,
        h: 100,
        nodes: [{ id: "n4", type: "rect", x: 1, y: 2, w: 3, h: 4, fill: "#fff" }],
      },
    ],
  });
  const after = accepted({
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [FIXTURE_PAGE],
    frames: [
      before.frames[2],
      {
        id: "f4",
        page: FIXTURE_PAGE.id,
        name: "Fourth",
        x: 900,
        y: 0,
        w: 100,
        h: 100,
        nodes: [{ id: "n5", type: "rect", x: 2, y: 3, w: 4, h: 5, fill: "#fff" }],
      },
      { ...before.frames[0], name: "Home v2" },
    ],
  });
  const operations = diffSceneOperations(before, after);
  assert.equal(
    operations.some((operation) => operation.op === "replace_scene"),
    false,
    "a frame reorder mixed with structural changes is still expressible",
  );
  for (const expected of ["remove_frame", "add_frame", "update_frame", "reorder_frame"])
    assert.ok(
      operations.some((operation) => operation.op === expected),
      `the diff emits ${expected}`,
    );
  const replay = applySceneOperations(before, operations);
  assert.equal(replay.ok, true);
  if (replay.ok) assert.equal(canonicalScene(replay.value.scene), canonicalScene(after));
});

test("a reorder mixed with a removal, an add and a move replays exactly", () => {
  const before = accepted(base());
  const frame = before.frames[0]!;
  const after = accepted({
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [FIXTURE_PAGE],
    frames: [
      {
        ...frame,
        nodes: [
          { id: "n9", type: "rect", x: 5, y: 50, w: 10, h: 10, fill: "#0af" },
          { ...frame.nodes[1]!, x: 70 },
        ],
      },
      before.frames[1],
    ],
  });
  const operations = diffSceneOperations(before, after);
  assert.deepEqual(
    operations.map((operation) => operation.op),
    ["remove_node", "add_node", "move_node", "reorder_node"],
    "a batch that mixes a reorder keeps its deterministic order",
  );
  const replay = applySceneOperations(before, operations);
  assert.equal(replay.ok, true);
  if (replay.ok) assert.equal(canonicalScene(replay.value.scene), canonicalScene(after));
});

test("every ordering of a frame's nodes diffs to reorders that replay exactly", () => {
  const frame = {
    id: "f1",
    name: "Home",
    x: 100,
    y: 50,
    w: 200,
    h: 100,
    nodes: [
      { id: "a", type: "rect", x: 10, y: 10, w: 20, h: 20, fill: "#ffffff" },
      { id: "b", type: "rect", x: 40, y: 10, w: 20, h: 20, fill: "#000000" },
      { id: "c", type: "rect", x: 70, y: 10, w: 20, h: 20, fill: "#0af" },
    ],
  };
  const before = accepted({ formatVersion: SCENE_FORMAT_VERSION, pages: [FIXTURE_PAGE], frames: [frame] });
  const orders = [
    ["a", "b", "c"],
    ["a", "c", "b"],
    ["b", "a", "c"],
    ["b", "c", "a"],
    ["c", "a", "b"],
    ["c", "b", "a"],
  ];
  for (const order of orders) {
    const nodes = order.map((id) => frame.nodes.find((node) => node.id === id)!);
    const after = accepted({
      formatVersion: SCENE_FORMAT_VERSION,
      pages: [FIXTURE_PAGE],
      frames: [{ ...frame, nodes }],
    });
    const operations = diffSceneOperations(before, after);
    const label = order.join();
    if (label === "a,b,c") {
      assert.deepEqual(operations, [], "the identity order needs no operation");
      continue;
    }
    assert.equal(
      operations.every((operation) => operation.op === "reorder_node"),
      true,
      `${label}: only reorders, never a whole replacement`,
    );
    const replay = applySceneOperations(before, operations);
    assert.equal(replay.ok, true, label);
    if (replay.ok) assert.equal(canonicalScene(replay.value.scene), canonicalScene(after), label);
  }
});

test("reorder_frame moves one frame to a final global index and reports no box", () => {
  const before = accepted(base());
  const snapshot = canonicalScene(before);
  const value = outcomeOf(before, [{ op: "reorder_frame", id: "f1", index: 1 }]);
  assert.equal(value.applied, 1);
  assert.deepEqual(
    value.scene.frames.map((frame) => frame.id),
    ["f2", "f1"],
  );
  assert.deepEqual(value.boxes, [], "a frame reordering has no touched nodes");
  assert.deepEqual(value.violations, []);
  assert.equal(value.scene.frames[1]?.name, "Home");
  assert.deepEqual(
    value.scene.frames[1]?.nodes.map((node) => node.id),
    ["n1", "n2"],
    "the moved frame keeps its nodes and their order",
  );
  assert.equal(canonicalScene(before), snapshot, "the input keeps its bytes");
  const same = outcomeOf(value.scene, [{ op: "reorder_frame", id: "f1", index: 1 }]);
  assert.deepEqual(
    same.scene.frames.map((frame) => frame.id),
    ["f2", "f1"],
    "the same index is a valid no-op",
  );
  const back = outcomeOf(value.scene, [{ op: "reorder_frame", id: "f1", index: 0 }]);
  assert.deepEqual(
    back.scene.frames.map((frame) => frame.id),
    ["f1", "f2"],
  );
  const sequential = outcomeOf(value.scene, [
    { op: "reorder_frame", id: "f1", index: 0 },
    { op: "reorder_frame", id: "f1", index: 1 },
  ]);
  assert.deepEqual(
    sequential.scene.frames.map((frame) => frame.id),
    ["f2", "f1"],
    "each index applies to the frame state at that step",
  );
});

test("reorder_frame works on deck-style HTML artboards across pages and keeps lock protection", () => {
  const html = (label: string): string =>
    `<!doctype html><html><head><meta charset="utf-8"></head><body>${label}</body></html>`;
  const deck = accepted({
    formatVersion: 2,
    pages: [
      { id: "p1", name: "One" },
      { id: "p2", name: "Two" },
    ],
    frames: [
      { id: "a", name: "A", x: 0, y: 0, w: 390, h: 640, page: "p1", locked: true, html: html("A"), mode: "fixed" },
      {
        id: "b",
        name: "B",
        x: 500,
        y: 0,
        w: 390,
        h: 640,
        page: "p2",
        nodes: [{ id: "b1", type: "rect", x: 1, y: 2, w: 3, h: 4, fill: "#fff" }],
      },
      { id: "c", name: "C", x: 1000, y: 0, w: 390, h: 640, page: "p1", html: html("C"), mode: "fluid" },
    ],
  });
  const value = outcomeOf(deck, [{ op: "reorder_frame", id: "c", index: 0 }]);
  assert.deepEqual(
    value.scene.frames.map((frame) => frame.id),
    ["c", "a", "b"],
    "the final index is global across every page",
  );
  assert.deepEqual(value.boxes, []);
  const movedC = value.scene.frames[0] as Record<string, unknown>;
  assert.equal(movedC.html, html("C"));
  assert.equal(movedC.mode, "fluid");
  assert.equal(movedC.page, "p1");
  const movedA = value.scene.frames[1] as Record<string, unknown>;
  assert.equal(movedA.locked, true, "a locked artboard can be reordered without unlocking it");
  assert.equal(movedA.html, html("A"));
  const movedB = value.scene.frames[2];
  assert.equal(movedB?.name, "B");
  assert.equal(movedB?.nodes[0]?.id, "b1");
  assert.equal(movedB?.page, "p2");
  const lockedMove = refusalOf(value.scene, [{ op: "update_frame", id: "a", props: { x: 50 } }]);
  assert.equal(lockedMove.reason, "frame_locked");
  const lockedRemove = refusalOf(value.scene, [{ op: "remove_frame", id: "a" }]);
  assert.equal(lockedRemove.reason, "frame_locked");
  const lockedReorder = outcomeOf(value.scene, [{ op: "reorder_frame", id: "a", index: 2 }]);
  assert.equal(lockedReorder.scene.frames[2]?.id, "a");
  assert.equal(lockedReorder.scene.frames[2]?.locked, true);
});

test("reorder_frame refuses an unknown frame and an invalid index without touching the input", () => {
  const input = accepted(base());
  const snapshot = canonicalScene(input);
  const unknown = refusalOf(input, [{ op: "reorder_frame", id: "ghost", index: 0 }]);
  assert.equal(unknown.reason, "unknown_frame");
  assert.equal(unknown.detail.id, "ghost");
  assert.equal(unknown.opIndex, 0);
  const unknownWins = refusalOf(input, [{ op: "reorder_frame", id: "ghost", index: 99 }]);
  assert.equal(unknownWins.reason, "unknown_frame", "the id is checked before the index");
  for (const index of [-1, 2, 3, 1.5, 0.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    const refused = refusalOf(input, [{ op: "reorder_frame", id: "f1", index }]);
    assert.equal(refused.reason, "invalid_arguments", String(index));
    assert.equal(refused.detail.property, "index", String(index));
    assert.equal(refused.detail.id, "f1");
    assert.equal(refused.opIndex, 0);
  }
  for (const operation of [
    { op: "reorder_frame", id: "f1", index: "1" },
    { op: "reorder_frame", id: "f1" },
    { op: "reorder_frame", id: 7, index: 0 },
    { op: "reorder_frame", id: "", index: 0 },
  ])
    assert.ok(!applySceneOperations(input, [operation as unknown as SceneOperation]).ok, JSON.stringify(operation));
  const tail = applySceneOperations(input, [
    { op: "reorder_frame", id: "f1", index: 1 },
    { op: "reorder_frame", id: "f2", index: -1 },
  ]);
  assert.equal(tail.ok, false);
  if (!tail.ok) assert.equal(tail.opIndex, 1);
  assert.equal(canonicalScene(input), snapshot);
});

test("a scene that does not validate refuses the batch before any operation runs", () => {
  const broken = {
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [FIXTURE_PAGE],
    frames: base().frames,
  } as unknown as Scene;
  (broken.frames[0] as unknown as { nodes: unknown[] }).nodes.push({
    id: "n1",
    type: "rect",
    x: 0,
    y: 0,
    w: 5,
    h: 10,
    fill: "#fff",
  });
  const result = applySceneOperations(broken, [{ op: "remove_node", id: "n1" }]);
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.reason, "duplicate_id");
  assert.equal(result.opIndex, -1, "no operation is blamed for a scene that was already unsound");
});

const withCanvas = (): Record<string, unknown> => ({
  ...base(),
  nodes: [
    { id: "c1", type: "rect", x: 0, y: 0, w: 10, h: 10, fill: "#ffffff" },
    { id: "c2", type: "rect", x: 20, y: 0, w: 10, h: 10, fill: "#000000" },
  ],
});

const canvasNode = (scene: Scene, id: string) => (scene.nodes ?? []).find((node) => node.id === id);

const canvasIds = (scene: Scene): (string | undefined)[] => (scene.nodes ?? []).map((node) => node.id);

const replayMatches = (from: Scene, to: Scene): SceneOperation[] => {
  const operations = diffSceneOperations(from, to);
  assert.equal(
    operations.some((operation) => operation.op === "replace_scene"),
    false,
    "a loose-node change is expressible, so it is never replaced whole",
  );
  const replay = applySceneOperations(from, operations);
  assert.equal(replay.ok, true, replay.ok ? "" : `${replay.reason} at ${String(replay.detail.path)}`);
  if (replay.ok) assert.equal(canonicalScene(replay.value.scene), canonicalScene(to));
  return operations;
};

test("add_canvas_node appends one loose node and reports no box", () => {
  const value = outcomeOf(accepted(base()), [
    { op: "add_canvas_node", node: asNode({ id: "c1", type: "rect", x: -30, y: 900, w: 10, h: 10, fill: "#0af" }) },
  ]);
  assert.equal(value.applied, 1);
  assert.deepEqual(canvasIds(value.scene), ["c1"]);
  assert.equal(canvasNode(value.scene, "c1")?.x, -30, "a loose node keeps coordinates no frame could hold");
  assert.deepEqual(value.boxes, [], "a loose node has no frame, so it reports no box");
  assert.deepEqual(value.violations, []);
  const appended = outcomeOf(accepted(withCanvas()), [
    { op: "add_canvas_node", node: asNode({ id: "c3", type: "rect", x: 0, y: 0, w: 5, h: 5, fill: "#fff" }) },
  ]);
  assert.deepEqual(canvasIds(appended.scene), ["c1", "c2", "c3"], "a new loose node goes to the front of the canvas");
  assert.deepEqual(
    appended.scene.frames.map((frame) => frame.nodes.length),
    [2, 1],
    "creating a loose node never touches a frame",
  );
});

test("add_canvas_node refuses a duplicate id, an unknown type and bad geometry", () => {
  const duplicateFrameNode = refusalOf(accepted(base()), [
    { op: "add_canvas_node", node: asNode({ id: "n1", type: "rect", x: 0, y: 0, w: 5, h: 5, fill: "#fff" }) },
  ]);
  assert.equal(duplicateFrameNode.reason, "duplicate_id");
  assert.equal(duplicateFrameNode.detail.id, "n1");
  assert.equal(duplicateFrameNode.opIndex, 0);
  const duplicateLooseNode = refusalOf(accepted(withCanvas()), [
    { op: "add_canvas_node", node: asNode({ id: "c1", type: "rect", x: 0, y: 0, w: 5, h: 5, fill: "#fff" }) },
  ]);
  assert.equal(duplicateLooseNode.reason, "duplicate_id");
  assert.equal(duplicateLooseNode.detail.id, "c1");
  const unknownType = refusalOf(accepted(base()), [
    { op: "add_canvas_node", node: asNode({ id: "c1", type: "video", x: 0, y: 0, w: 5, h: 5 }) },
  ]);
  assert.equal(unknownType.reason, "unknown_node_type");
  assert.equal(unknownType.detail.type, "video");
  const zeroWidth = refusalOf(accepted(base()), [
    { op: "add_canvas_node", node: asNode({ id: "c1", type: "rect", x: 0, y: 0, w: 0, h: 5, fill: "#fff" }) },
  ]);
  assert.equal(zeroWidth.reason, "non_positive_size");
  assert.equal(zeroWidth.detail.property, "w");
  const notFinite = refusalOf(accepted(base()), [
    { op: "add_canvas_node", node: asNode({ id: "c1", type: "rect", x: Number.NaN, y: 0, w: 5, h: 5, fill: "#fff" }) },
  ]);
  assert.equal(notFinite.reason, "non_finite_number");
  assert.equal(notFinite.detail.property, "x");
  const withoutId = refusalOf(accepted(base()), [
    { op: "add_canvas_node", node: asNode({ type: "rect", x: 0, y: 0, w: 5, h: 5, fill: "#fff" }) },
  ]);
  assert.equal(withoutId.reason, "invalid_arguments");
  assert.equal(withoutId.detail.property, "id");
});

test("update_canvas_node changes only the given properties of a loose node", () => {
  const value = outcomeOf(accepted(withCanvas()), [
    { op: "update_canvas_node", id: "c1", props: { fill: "#123456", radius: 3 } },
  ]);
  const painted = canvasNode(value.scene, "c1");
  assert.equal(painted?.type === "rect" && painted.fill, "#123456");
  assert.equal(painted?.type === "rect" && painted.radius, 3);
  const sibling = canvasNode(value.scene, "c2");
  assert.equal(sibling?.type === "rect" && sibling.fill, "#000000", "a sibling keeps its paint");
  assert.equal(value.scene.frames[0]?.nodes[0]?.id, "n1", "a frame node is untouched");
  assert.deepEqual(value.boxes, [], "a loose node reports no box");
  assert.deepEqual(value.violations, []);
});

test("update_canvas_node refuses an unknown id, a rename and bad geometry", () => {
  const unknown = refusalOf(accepted(withCanvas()), [
    { op: "update_canvas_node", id: "ghost", props: { fill: "#fff" } },
  ]);
  assert.equal(unknown.reason, "unknown_node");
  assert.equal(unknown.detail.id, "ghost");
  assert.equal(unknown.opIndex, 0);
  const frameNode = refusalOf(accepted(base()), [{ op: "update_canvas_node", id: "n1", props: { fill: "#fff" } }]);
  assert.equal(frameNode.reason, "unknown_node", "a frame node is not a loose node");
  const renamed = refusalOf(accepted(withCanvas()), [{ op: "update_canvas_node", id: "c1", props: { id: "c9" } }]);
  assert.equal(renamed.reason, "invalid_arguments");
  assert.equal(renamed.detail.property, "id");
  const zero = refusalOf(accepted(withCanvas()), [{ op: "update_canvas_node", id: "c1", props: { w: 0 } }]);
  assert.equal(zero.reason, "non_positive_size");
  assert.equal(zero.detail.property, "w");
  const property = refusalOf(accepted(withCanvas()), [
    { op: "update_canvas_node", id: "c1", props: { layout: "auto" } },
  ]);
  assert.equal(property.reason, "unsupported_property");
  assert.equal(property.detail.property, "layout");
});

test("move_canvas_node moves and resizes a loose node without any frame bounds", () => {
  const value = outcomeOf(accepted(withCanvas()), [{ op: "move_canvas_node", id: "c1", x: -500, y: 900 }]);
  assert.equal(canvasNode(value.scene, "c1")?.x, -500);
  assert.equal(canvasNode(value.scene, "c1")?.y, 900);
  assert.deepEqual(value.boxes, [], "a loose node reports no box");
  assert.deepEqual(value.violations, []);
  const resized = outcomeOf(accepted(withCanvas()), [{ op: "move_canvas_node", id: "c2", x: 20, y: 0, w: 25, h: 35 }]);
  assert.equal(canvasNode(resized.scene, "c2")?.w, 25);
  assert.equal(canvasNode(resized.scene, "c2")?.h, 35);
  assert.equal(canvasNode(resized.scene, "c1")?.w, 10, "a sibling keeps its geometry");
  assert.equal(resized.scene.frames[0]?.nodes[0]?.x, 10, "no frame node moves with it");
});

test("move_canvas_node refuses an unknown node, a missing coordinate and a zero size", () => {
  const unknown = refusalOf(accepted(base()), [{ op: "move_canvas_node", id: "ghost", x: 0, y: 0 }]);
  assert.equal(unknown.reason, "unknown_node");
  assert.equal(unknown.detail.id, "ghost");
  for (const operations of [
    [{ op: "move_canvas_node", id: "c1", x: 0, y: 0, w: 0 }],
    [{ op: "move_canvas_node", id: "c1", x: 0, y: 0, h: 0 }],
  ] as SceneOperation[][]) {
    const refusal = refusalOf(accepted(withCanvas()), operations);
    assert.equal(refusal.reason, "non_positive_size", JSON.stringify(operations));
    assert.equal(refusal.opIndex, 0);
  }
  const notFinite = refusalOf(accepted(withCanvas()), [{ op: "move_canvas_node", id: "c1", x: Number.NaN, y: 0 }]);
  assert.equal(notFinite.reason, "non_finite_number");
  assert.equal(notFinite.detail.property, "x");
  const noY = refusalOf(accepted(withCanvas()), [
    { op: "move_canvas_node", id: "c1", x: 0 } as unknown as SceneOperation,
  ]);
  assert.equal(noY.reason, "invalid_arguments");
  assert.equal(noY.detail.property, "y");
});

test("remove_canvas_node drops one loose node and nothing else", () => {
  const value = outcomeOf(accepted(withCanvas()), [{ op: "remove_canvas_node", id: "c1" }]);
  assert.deepEqual(canvasIds(value.scene), ["c2"]);
  assert.deepEqual(
    value.scene.frames.map((frame) => frame.nodes.length),
    [2, 1],
    "the frames keep their nodes",
  );
  assert.deepEqual(value.boxes, [], "a removal reports no box");
  assert.deepEqual(value.violations, []);
  const unknown = refusalOf(accepted(withCanvas()), [{ op: "remove_canvas_node", id: "ghost" }]);
  assert.equal(unknown.reason, "unknown_node");
  assert.equal(unknown.detail.id, "ghost");
  const frameNode = refusalOf(accepted(base()), [{ op: "remove_canvas_node", id: "n1" }]);
  assert.equal(frameNode.reason, "unknown_node", "a frame node is removed with remove_node only");
});

test("reorder_canvas_node moves one loose node to an index inside the canvas", () => {
  const value = outcomeOf(accepted(withCanvas()), [{ op: "reorder_canvas_node", id: "c1", index: 1 }]);
  assert.deepEqual(canvasIds(value.scene), ["c2", "c1"], "index 1 puts the node in front of its sibling");
  assert.equal(value.applied, 1);
  assert.deepEqual(value.boxes, [], "a reordering changes no geometry");
  assert.deepEqual(value.violations, []);
  assert.equal(canvasNode(value.scene, "c1")?.x, 0, "the node keeps its coordinates");
  const back = outcomeOf(value.scene, [{ op: "reorder_canvas_node", id: "c1", index: 0 }]);
  assert.deepEqual(canvasIds(back.scene), ["c1", "c2"], "index 0 is the back of the canvas");
});

test("reorder_canvas_node refuses a non-integer or negative index and an unknown node", () => {
  for (const index of [-1, 1.5, 0.5, 99]) {
    const refusal = refusalOf(accepted(withCanvas()), [
      { op: "reorder_canvas_node", id: "c1", index },
    ] as SceneOperation[]);
    assert.equal(refusal.reason, "invalid_arguments", String(index));
    assert.equal(refusal.detail.property, "index", String(index));
    assert.equal(refusal.opIndex, 0);
  }
  const notANumber = refusalOf(accepted(withCanvas()), [
    { op: "reorder_canvas_node", id: "c1", index: "1" },
  ] as unknown as SceneOperation[]);
  assert.equal(notANumber.reason, "invalid_arguments");
  assert.equal(notANumber.detail.property, "index");
  const missing = refusalOf(accepted(withCanvas()), [{ op: "reorder_canvas_node", id: "ghost", index: 0 }]);
  assert.equal(missing.reason, "unknown_node");
  assert.equal(missing.detail.id, "ghost");
});

test("a pure loose-node change diffs to loose-node operations, never a whole replacement", () => {
  const empty = accepted(base());
  const rect = { id: "c1", type: "rect", x: 0, y: 0, w: 10, h: 10, fill: "#ffffff" };
  const added = accepted({ ...base(), nodes: [rect] });
  assert.deepEqual(diffSceneOperations(empty, added), [{ op: "add_canvas_node", node: added.nodes?.[0] }]);
  assert.deepEqual(diffSceneOperations(added, empty), [{ op: "remove_canvas_node", id: "c1" }]);
  const moved = accepted({ ...base(), nodes: [{ ...rect, x: 40, y: 60 }] });
  assert.deepEqual(diffSceneOperations(added, moved), [{ op: "move_canvas_node", id: "c1", x: 40, y: 60 }]);
  const painted = accepted({ ...base(), nodes: [{ ...rect, fill: "#123456" }] });
  assert.deepEqual(diffSceneOperations(added, painted), [
    { op: "update_canvas_node", id: "c1", props: { fill: "#123456" } },
  ]);
  const two = accepted(withCanvas());
  const swapped = accepted({ ...base(), nodes: [...(withCanvas().nodes as Record<string, unknown>[])].reverse() });
  assert.deepEqual(diffSceneOperations(two, swapped), [{ op: "reorder_canvas_node", id: "c2", index: 0 }]);
  replayMatches(added, moved);
  replayMatches(added, painted);
  replayMatches(two, swapped);
  replayMatches(empty, added);
  replayMatches(added, empty);
});

test("a loose-node change replays even when the canvas array is created from nothing", () => {
  const before = accepted(base());
  const after = accepted(withCanvas());
  const operations = replayMatches(before, after);
  assert.deepEqual(
    operations.map((operation) => operation.op),
    ["add_canvas_node", "add_canvas_node"],
    "the whole canvas array is added node by node",
  );
  const removed = replayMatches(after, before);
  assert.deepEqual(
    removed.map((operation) => operation.op),
    ["remove_canvas_node", "remove_canvas_node"],
    "the whole canvas array is dropped node by node",
  );
});

test("a mixed frame and loose-node batch replays exactly", () => {
  const before = accepted(withCanvas());
  const after = accepted({
    ...base(),
    frames: [
      {
        ...(withCanvas().frames as Record<string, unknown>[])[0]!,
        nodes: [
          { id: "n1", type: "rect", x: 40, y: 30, w: 30, h: 40, fill: "#ffffff" },
          { id: "n2", type: "rect", x: 60, y: 10, w: 20, h: 20, fill: "#000000" },
        ],
      },
      (withCanvas().frames as Record<string, unknown>[])[1]!,
    ],
    nodes: [
      { id: "c1", type: "rect", x: 0, y: 0, w: 10, h: 10, fill: "#00ff00" },
      { id: "c3", type: "rect", x: 90, y: 90, w: 5, h: 5, fill: "#fff" },
    ],
  });
  const operations = replayMatches(before, after);
  assert.deepEqual(
    operations.map((operation) => operation.op),
    ["remove_canvas_node", "add_canvas_node", "move_node", "update_canvas_node"],
    "frame and loose-node edits share one deterministic list",
  );
});

test("a scene with only frame changes still diffs exactly as before loose nodes", () => {
  const before = accepted(base());
  const moved = accepted({
    ...base(),
    frames: [
      {
        ...(base().frames as Record<string, unknown>[])[0]!,
        nodes: [
          { id: "n1", type: "rect", x: 40, y: 30, w: 30, h: 40, fill: "#ffffff" },
          { id: "n2", type: "rect", x: 60, y: 10, w: 20, h: 20, fill: "#000000" },
        ],
      },
      (base().frames as Record<string, unknown>[])[1]!,
    ],
  });
  assert.deepEqual(diffSceneOperations(before, moved), [{ op: "move_node", id: "n1", x: 40, y: 30 }]);
  const mixed = accepted({
    ...base(),
    frames: [
      {
        id: "f1",
        page: FIXTURE_PAGE.id,
        name: "Renamed",
        x: 100,
        y: 50,
        w: 200,
        h: 120,
        nodes: [
          { id: "n2", type: "rect", x: 60, y: 10, w: 20, h: 20, fill: "#111111" },
          { id: "n9", type: "rect", x: 5, y: 50, w: 10, h: 10, fill: "#0af" },
          { id: "n1", type: "rect", x: 10, y: 20, w: 30, h: 40, fill: "#ffffff" },
        ],
      },
      (base().frames as Record<string, unknown>[])[1]!,
    ],
  });
  assert.deepEqual(
    diffSceneOperations(before, mixed),
    [
      { op: "update_frame", id: "f1", props: { name: "Renamed", h: 120 } },
      { op: "add_node", frameId: "f1", node: mixed.frames[0]!.nodes[1]! },
      { op: "update_node", id: "n2", props: { fill: "#111111" } },
      { op: "reorder_node", id: "n2", index: 0 },
      { op: "reorder_node", id: "n9", index: 1 },
    ],
    "the frame diff keeps the order it always had",
  );
});

test("an unchanged canvas node adds no operation to a frame-only change", () => {
  const before = accepted(withCanvas());
  const after = accepted({
    ...withCanvas(),
    frames: [
      {
        ...(withCanvas().frames as Record<string, unknown>[])[0]!,
        nodes: [
          { id: "n1", type: "rect", x: 40, y: 30, w: 30, h: 40, fill: "#ffffff" },
          { id: "n2", type: "rect", x: 60, y: 10, w: 20, h: 20, fill: "#000000" },
        ],
      },
      (withCanvas().frames as Record<string, unknown>[])[1]!,
    ],
  });
  assert.deepEqual(diffSceneOperations(before, after), [{ op: "move_node", id: "n1", x: 40, y: 30 }]);
});

test("a batch that mixes frame and loose-node operation kinds replays exactly", () => {
  const before = accepted(withCanvas());
  const operations: SceneOperation[] = [
    { op: "add_canvas_node", node: asNode({ id: "c9", type: "rect", x: 0, y: 0, w: 5, h: 5, fill: "#fff" }) },
    { op: "move_canvas_node", id: "c1", x: 300, y: 400 },
    { op: "update_canvas_node", id: "c2", props: { fill: "#abcdef" } },
    { op: "reorder_canvas_node", id: "c9", index: 0 },
    { op: "move_node", id: "n1", x: 40, y: 30 },
  ];
  const value = outcomeOf(before, operations);
  assert.deepEqual(canvasIds(value.scene), ["c9", "c1", "c2"]);
  assert.deepEqual(value.boxes, [{ id: "n1", frameId: "f1", x: 140, y: 80, w: 30, h: 40 }]);
  const reread = readScene(canonicalScene(value.scene));
  assert.equal(reread.ok, true);
  if (reread.ok) assert.equal(canonicalScene(reread.value), canonicalScene(value.scene));
});

test("a failing loose-node operation leaves the input byte-identical", () => {
  const input = accepted(withCanvas());
  const before = canonicalScene(input);
  const result = applySceneOperations(input, [
    { op: "move_canvas_node", id: "c1", x: 500, y: 500 },
    { op: "remove_canvas_node", id: "ghost" },
  ]);
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.reason, "unknown_node");
  assert.equal(result.opIndex, 1, "the refusal names the operation that failed");
  assert.equal(canonicalScene(input), before, "the input keeps its bytes");
});

const lockedContentScene = (): Scene => {
  const html = '<!doctype html><html><head><meta charset="utf-8"></head><body><p>Home</p></body></html>';
  return accepted({
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [FIXTURE_PAGE, { id: "page-2", name: "Page 2" }],
    frames: [
      {
        id: "native",
        page: FIXTURE_PAGE.id,
        name: "Native",
        x: 0,
        y: 0,
        w: 400,
        h: 300,
        locked: true,
        nodes: [
          { id: "r", type: "rect", x: 10, y: 10, w: 20, h: 20, fill: "#ffffff" },
          { id: "t", type: "text", x: 40, y: 10, w: 100, h: 20, text: "Hello", style: { fontSize: 16 } },
          { id: "im", type: "image", x: 10, y: 60, w: 20, h: 20, assetId: "asset-1" },
          {
            id: "p",
            type: "path",
            x: 40,
            y: 60,
            w: 20,
            h: 20,
            d: "M0 0 L10 10",
            stroke: "#000000",
            strokeWidth: 2,
          },
        ],
      },
      {
        id: "board",
        page: FIXTURE_PAGE.id,
        name: "Board",
        x: 500,
        y: 0,
        w: 300,
        h: 200,
        locked: true,
        html,
        mode: "fixed",
        overrides: { htmlDigest: "a".repeat(64), entries: [] },
      },
      { id: "free", page: "page-2", name: "Free", x: 900, y: 0, w: 100, h: 100, nodes: [] },
    ],
  });
};

const SOURCE = {
  artifactId: "0d5b0f6a-3f2b-4b4a-9a44-6a2f4a1f7c11",
  revisionId: "8f0d9c2e-51a4-4cbb-9a0e-2f3c4d5e6f70",
  mode: "fixed",
} as const;

test("a locked frame refuses any name, geometry, page, content, node or override change", () => {
  const scene = lockedContentScene();
  const otherHtml = '<!doctype html><html><head><meta charset="utf-8"></head><body><p>Changed</p></body></html>';
  const refused: [string, SceneOperation][] = [
    ["rename", { op: "update_frame", id: "native", props: { name: "Renamed" } }],
    ["x", { op: "update_frame", id: "native", props: { x: 40 } }],
    ["y", { op: "update_frame", id: "native", props: { y: 40 } }],
    ["w", { op: "update_frame", id: "native", props: { w: 410 } }],
    ["h", { op: "update_frame", id: "native", props: { h: 310 } }],
    ["source", { op: "update_frame", id: "native", props: { source: SOURCE } }],
    ["page", { op: "update_frame", id: "native", props: { page: "page-2" } }],
    [
      "overrides",
      { op: "update_frame", id: "board", props: { overrides: { htmlDigest: "b".repeat(64), entries: [] } } },
    ],
    ["html", { op: "update_frame", id: "board", props: { html: otherHtml } }],
    ["mode", { op: "update_frame", id: "board", props: { mode: "fluid" } }],
    ["node text", { op: "update_node", id: "t", props: { text: "Changed" } }],
    ["node fill", { op: "update_node", id: "r", props: { fill: "#123456" } }],
    ["node radius", { op: "update_node", id: "r", props: { radius: 4 } }],
    ["node style", { op: "update_node", id: "t", props: { style: { fontSize: 18 } } }],
    ["node stroke", { op: "update_node", id: "p", props: { stroke: "#111111" } }],
    ["node strokeWidth", { op: "update_node", id: "p", props: { strokeWidth: 3 } }],
    ["node d", { op: "update_node", id: "p", props: { d: "M0 0 L20 20" } }],
    ["node assetId", { op: "update_node", id: "im", props: { assetId: "asset-2" } }],
    ["node type", { op: "update_node", id: "t", props: { type: "rect", fill: "#ffffff" } }],
    ["node geometry", { op: "update_node", id: "r", props: { x: 15 } }],
    ["node move", { op: "move_node", id: "r", x: 30, y: 30 }],
    ["node resize", { op: "move_node", id: "r", x: 10, y: 10, w: 30 }],
    ["node remove", { op: "remove_node", id: "r" }],
    [
      "node add",
      {
        op: "add_node",
        frameId: "native",
        node: asNode({ id: "added", type: "rect", x: 0, y: 0, w: 5, h: 5, fill: "#ffffff" }),
      },
    ],
    ["node reorder", { op: "reorder_node", id: "r", index: 1 }],
  ];
  for (const [label, operation] of refused) {
    const refusal = refusalOf(scene, [operation]);
    assert.equal(refusal.reason, "frame_locked", label);
    assert.equal(refusal.opIndex, 0, label);
  }
});

test("a locked frame keeps delivery, interactivity, unlocking and frame reorder free", () => {
  const scene = lockedContentScene();
  const delivered = outcomeOf(scene, [{ op: "update_frame", id: "board", props: { delivery: "approved" } }]);
  assert.equal(delivered.scene.frames[1]?.delivery, "approved");
  const interactive = outcomeOf(scene, [{ op: "update_frame", id: "board", props: { isInteractive: true } }]);
  assert.equal((interactive.scene.frames[1] as { isInteractive?: boolean }).isInteractive, true);
  const relocked = outcomeOf(scene, [{ op: "update_frame", id: "native", props: { locked: true } }]);
  assert.equal(relocked.scene.frames[0]?.locked, true);
  const unlocked = outcomeOf(scene, [{ op: "update_frame", id: "native", props: { locked: false } }]);
  assert.equal(unlocked.scene.frames[0]?.locked, false);
  const reordered = outcomeOf(scene, [{ op: "reorder_frame", id: "board", index: 0 }]);
  assert.equal(reordered.scene.frames[0]?.id, "board");
  assert.equal(reordered.scene.frames[0]?.locked, true);
});

test("a locked frame compares its page by effective page, not by raw page order", () => {
  const page = (id: string, name: string) => ({ id, name });
  const scene = accepted({
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [page("p1", "One"), page("p2", "Two")],
    frames: [
      { id: "implicit", name: "Implicit", x: 0, y: 0, w: 100, h: 100, locked: true, nodes: [] },
      { id: "first", page: "p1", name: "First", x: 200, y: 0, w: 100, h: 100, locked: true, nodes: [] },
      { id: "second", page: "p2", name: "Second", x: 400, y: 0, w: 100, h: 100, nodes: [] },
    ],
  });
  const reorderedPages = outcomeOf(scene, [{ op: "reorder_page", id: "p1", index: 1 }]);
  assert.deepEqual(
    reorderedPages.scene.pages?.map((entry) => entry.id),
    ["p2", "p1"],
    "reordering pages never refuses a locked frame whose page is raw-equal",
  );
  const addedPage = outcomeOf(scene, [{ op: "add_page", page: { id: "p0", name: "Zero" } }]);
  assert.equal(addedPage.scene.pages?.length, 3);
  const stamped = outcomeOf(scene, [{ op: "update_frame", id: "implicit", props: { page: "p1" } }]);
  assert.equal(stamped.scene.frames[0]?.page, "p1", "stamping the first page explicitly is not a change");
  const moved = refusalOf(scene, [{ op: "update_frame", id: "implicit", props: { page: "p2" } }]);
  assert.equal(moved.reason, "frame_locked");
  const replaced = accepted({
    ...scene,
    pages: [page("p0", "Zero"), page("p1", "One"), page("p2", "Two")],
  });
  const addedFirst = outcomeOf(scene, [{ op: "replace_scene", scene: replaced }]);
  assert.equal(addedFirst.scene.pages?.[0]?.id, "p0", "adding a first page leaves the implicit frame equal");
  const stampedReplace = accepted({
    ...scene,
    frames: scene.frames.map((frame) => (frame.id === "implicit" ? { ...frame, page: "p1" } : frame)),
  });
  const stamping = outcomeOf(scene, [{ op: "replace_scene", scene: stampedReplace }]);
  assert.equal(stamping.scene.frames[0]?.page, "p1");
});

test("a locked frame keeps an identical replace_scene while it refuses an unlock with an edit", () => {
  const scene = lockedContentScene();
  const changedOther = accepted({
    ...scene,
    pages: [...(scene.pages ?? [])].reverse(),
    frames: scene.frames.map((frame) => (frame.id === "free" ? { ...frame, name: "Renamed free" } : frame)),
  });
  const replaced = outcomeOf(scene, [{ op: "replace_scene", scene: changedOther }]);
  assert.equal(replaced.scene.frames.find((frame) => frame.id === "free")?.name, "Renamed free");

  const unlockAndEdit = refusalOf(scene, [
    { op: "update_frame", id: "native", props: { locked: false } },
    { op: "update_node", id: "t", props: { text: "Changed" } },
  ]);
  assert.equal(unlockAndEdit.reason, "frame_locked");
  assert.equal(unlockAndEdit.opIndex, 0);
});
