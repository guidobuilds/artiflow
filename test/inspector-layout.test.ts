import assert from "node:assert/strict";
import { test } from "node:test";

import { INTERIOR_TEXT_LIMIT, type InteriorNode, type InteriorSnapshot } from "@artiflow/domain/interior-protocol";
import type { SceneCanvasNode, SceneFrame } from "@artiflow/domain/scene";

import {
  hasOwnTextOf,
  inspectorActionsOf,
  inspectorLayoutOf,
  type InspectorLayoutInput,
  type InspectorSelection,
} from "../apps/dashboard/src/canvas/inspector/inspector-layout.ts";

const box = { x: 0, y: 0, width: 20, height: 10 };

const node = (id: string, tag: string, patch: Partial<Omit<InteriorNode, "id" | "tag">> = {}): InteriorNode => ({
  id,
  tag,
  role: "column",
  box,
  text: "",
  styles: {},
  inline: "",
  children: [],
  ...patch,
});

const snapshotOf = (root: InteriorNode): InteriorSnapshot => ({
  root,
  digest: "digest",
  nodes: 1,
  depth: 1,
  bytes: 1,
  truncated: false,
  truncation: [],
});

const bodyWith = (child: InteriorNode): InteriorSnapshot =>
  snapshotOf(node("0", "html", { children: [node("0/0", "body", { children: [child] })] }));

const frameOf = (patch: Partial<SceneFrame> = {}): SceneFrame =>
  ({
    id: "frame-1",
    name: "Board",
    x: 0,
    y: 0,
    w: 400,
    h: 300,
    nodes: [],
    ...patch,
  }) as unknown as SceneFrame;

const htmlFrame = (): SceneFrame =>
  frameOf({ html: "<!doctype html><html><body></body></html>", mode: "fixed" } as unknown as Partial<SceneFrame>);

const sceneNode = (patch: Partial<SceneCanvasNode> & { type: SceneCanvasNode["type"] }): SceneCanvasNode =>
  ({
    id: "node-1",
    x: 0,
    y: 0,
    w: 10,
    h: 10,
    ...patch,
  }) as SceneCanvasNode;

const layoutOf = (patch: Partial<InspectorLayoutInput> = {}) =>
  inspectorLayoutOf({
    selection: { kind: "none" },
    access: "edit",
    oldVersion: false,
    locked: false,
    load: { status: "ready" },
    ...patch,
  });

const elementOf = (snapshot: InteriorSnapshot | null, nodeId: string | null): InspectorSelection => ({
  kind: "element",
  snapshot,
  nodeId,
});

test("nothing selected has no layout and the nothing state", () => {
  assert.deepEqual(layoutOf(), { layout: null, state: "nothing", sections: [] });
});

test("A1 is an HTML artboard with size, arrange, export and its actions", () => {
  const result = layoutOf({ selection: { kind: "artboard", frame: htmlFrame() } });
  assert.deepEqual(result, {
    layout: "A1",
    state: "ready",
    sections: ["size", "arrange", "export", "actions"],
  });
  assert.deepEqual(inspectorActionsOf("A1"), ["copy-link", "play"]);
});

test("N1 is a native frame with size and arrange", () => {
  assert.deepEqual(layoutOf({ selection: { kind: "artboard", frame: frameOf() } }), {
    layout: "N1",
    state: "ready",
    sections: ["size", "arrange"],
  });
});

test("N2 is a rectangle with position, appearance and order and delete", () => {
  const result = layoutOf({ selection: { kind: "nodes", nodes: [sceneNode({ type: "rect", fill: "#000" })] } });
  assert.deepEqual(result, {
    layout: "N2",
    state: "ready",
    sections: ["position", "appearance", "actions"],
  });
  assert.deepEqual(inspectorActionsOf("N2"), ["order", "delete"]);
});

test("N3 is a text node with content, typography, position and delete", () => {
  const result = layoutOf({ selection: { kind: "nodes", nodes: [sceneNode({ type: "text", text: "Hi" })] } });
  assert.deepEqual(result, {
    layout: "N3",
    state: "ready",
    sections: ["content", "typography", "position", "actions"],
  });
  assert.deepEqual(inspectorActionsOf("N3"), ["delete"]);
});

test("N3a is a text annotation with an annotation section before position", () => {
  for (const kind of ["note", "title"] as const) {
    const result = layoutOf({
      selection: {
        kind: "nodes",
        nodes: [sceneNode({ type: "text", text: "Hi", annotation: { kind } })],
      },
    });
    assert.deepEqual(result, {
      layout: "N3a",
      state: "ready",
      sections: ["content", "typography", "annotation", "position", "actions"],
    });
    assert.deepEqual(inspectorActionsOf("N3a"), ["delete"]);
  }
});

test("N4 is an image with image, position, order and delete", () => {
  const result = layoutOf({
    selection: { kind: "nodes", nodes: [sceneNode({ type: "image", assetId: "asset-1" })] },
  });
  assert.deepEqual(result, {
    layout: "N4",
    state: "ready",
    sections: ["image", "position", "actions"],
  });
  assert.deepEqual(inspectorActionsOf("N4"), ["order", "delete"]);
});

test("N5 is a path with stroke then position and delete", () => {
  const result = layoutOf({
    selection: { kind: "nodes", nodes: [sceneNode({ type: "path", d: "M0 0L1 1" })] },
  });
  assert.deepEqual(result, {
    layout: "N5",
    state: "ready",
    sections: ["stroke", "position", "actions"],
  });
  assert.deepEqual(inspectorActionsOf("N5"), ["delete"]);
});

test("N6 is several nodes of one type with that type's editable sections and no content or position", () => {
  const rects = layoutOf({
    selection: {
      kind: "nodes",
      nodes: [sceneNode({ id: "a", type: "rect", fill: "#000" }), sceneNode({ id: "b", type: "rect", fill: "#fff" })],
    },
  });
  assert.deepEqual(rects, { layout: "N6", state: "ready", sections: ["appearance", "actions"] });
  const texts = layoutOf({
    selection: {
      kind: "nodes",
      nodes: [sceneNode({ id: "a", type: "text", text: "One" }), sceneNode({ id: "b", type: "text", text: "Two" })],
    },
  });
  assert.deepEqual(texts, { layout: "N6", state: "ready", sections: ["typography", "actions"] });
  const images = layoutOf({
    selection: {
      kind: "nodes",
      nodes: [
        sceneNode({ id: "a", type: "image", assetId: "one" }),
        sceneNode({ id: "b", type: "image", assetId: "two" }),
      ],
    },
  });
  assert.deepEqual(images, { layout: "N6", state: "ready", sections: ["image", "actions"] });
  const paths = layoutOf({
    selection: {
      kind: "nodes",
      nodes: [sceneNode({ id: "a", type: "path", d: "M0 0" }), sceneNode({ id: "b", type: "path", d: "M1 1" })],
    },
  });
  assert.deepEqual(paths, { layout: "N6", state: "ready", sections: ["stroke", "actions"] });
  assert.deepEqual(inspectorActionsOf("N6"), ["order", "delete"]);
});

test("N7 is several nodes of different types with summary, order and delete", () => {
  const result = layoutOf({
    selection: {
      kind: "nodes",
      nodes: [sceneNode({ id: "a", type: "rect", fill: "#000" }), sceneNode({ id: "b", type: "text", text: "Hi" })],
    },
  });
  assert.deepEqual(result, { layout: "N7", state: "ready", sections: ["summary", "actions"] });
  assert.deepEqual(inspectorActionsOf("N7"), ["order", "delete"]);
});

test("HTML maps html, head, body and anything inside head to A1", () => {
  const html = snapshotOf(node("0", "html"));
  assert.equal(layoutOf({ selection: elementOf(html, "0") }).layout, "A1");
  const body = snapshotOf(node("0", "html", { children: [node("0/0", "body")] }));
  assert.equal(layoutOf({ selection: elementOf(body, "0/0") }).layout, "A1");
  const head = snapshotOf(node("0", "html", { children: [node("0/0", "head")] }));
  assert.equal(layoutOf({ selection: elementOf(head, "0/0") }).layout, "A1");
  const inner = snapshotOf(
    node("0", "html", { children: [node("0/0", "head", { children: [node("0/0/0", "meta")] })] }),
  );
  const result = layoutOf({ selection: elementOf(inner, "0/0/0") });
  assert.equal(result.layout, "A1");
  assert.deepEqual(result.sections, ["size", "arrange", "export", "actions"]);
});

test("a descendant of svg maps to H7 shape inside a vector", () => {
  const snapshot = bodyWith(
    node("0/0/0", "svg", { children: [node("0/0/0/0", "g", { children: [node("0/0/0/0/0", "path")] })] }),
  );
  const result = layoutOf({ selection: elementOf(snapshot, "0/0/0/0/0") });
  assert.deepEqual(result, { layout: "H7", state: "ready", sections: ["size", "explanation", "technical"] });
});

test("H6 is every graphic element", () => {
  for (const tag of ["img", "picture", "svg", "canvas", "video", "iframe", "object", "embed"]) {
    const snapshot = bodyWith(node("0/0/0", tag));
    const result = layoutOf({ selection: elementOf(snapshot, "0/0/0") });
    assert.deepEqual(
      result,
      { layout: "H6", state: "ready", sections: ["size", "appearance", "export", "technical"] },
      tag,
    );
  }
});

test("H8 is every form control and shares the H1 sections", () => {
  for (const tag of ["input", "select", "textarea", "progress", "meter"]) {
    const snapshot = bodyWith(node("0/0/0", tag));
    const result = layoutOf({ selection: elementOf(snapshot, "0/0/0") });
    assert.deepEqual(
      result,
      { layout: "H8", state: "ready", sections: ["size", "padding", "appearance", "export", "technical"] },
      tag,
    );
  }
});

test("H5 is an element with its own text and only inline children", () => {
  const snapshot = bodyWith(
    node("0/0/0", "p", {
      text: "Hello bold world",
      children: [node("0/0/0/0", "b", { text: "bold" }), node("0/0/0/1", "span", { text: "world" })],
    }),
  );
  assert.deepEqual(layoutOf({ selection: elementOf(snapshot, "0/0/0") }), {
    layout: "H5",
    state: "ready",
    sections: ["content", "typography", "size", "padding", "appearance", "export", "technical"],
  });
});

test("H4 is text without child elements", () => {
  const snapshot = bodyWith(node("0/0/0", "p", { text: "Hello" }));
  assert.deepEqual(layoutOf({ selection: elementOf(snapshot, "0/0/0") }), {
    layout: "H4",
    state: "ready",
    sections: ["content", "typography", "size", "padding", "appearance", "export", "technical"],
  });
});

test("H4 and H5 add the layout section when their display is flex or inline-flex", () => {
  for (const display of ["flex", "inline-flex"] as const) {
    const h4 = bodyWith(node("0/0/0", "p", { text: "Hello", styles: { display } }));
    assert.deepEqual(layoutOf({ selection: elementOf(h4, "0/0/0") }).sections, [
      "content",
      "typography",
      "size",
      "layout",
      "padding",
      "appearance",
      "export",
      "technical",
    ]);
    const h5 = bodyWith(
      node("0/0/0", "p", {
        text: "Hello bold",
        styles: { display },
        children: [node("0/0/0/0", "b", { text: "bold" })],
      }),
    );
    assert.deepEqual(layoutOf({ selection: elementOf(h5, "0/0/0") }).sections, [
      "content",
      "typography",
      "size",
      "layout",
      "padding",
      "appearance",
      "export",
      "technical",
    ]);
  }
});

test("H2 is flex and adds the layout section", () => {
  for (const display of ["flex", "inline-flex"] as const) {
    const snapshot = bodyWith(node("0/0/0", "div", { styles: { display } }));
    assert.deepEqual(layoutOf({ selection: elementOf(snapshot, "0/0/0") }), {
      layout: "H2",
      state: "ready",
      sections: ["size", "layout", "padding", "appearance", "export", "technical"],
    });
  }
});

test("H3 is grid and adds the layout section", () => {
  for (const display of ["grid", "inline-grid"] as const) {
    const snapshot = bodyWith(node("0/0/0", "div", { styles: { display } }));
    assert.deepEqual(layoutOf({ selection: elementOf(snapshot, "0/0/0") }), {
      layout: "H3",
      state: "ready",
      sections: ["size", "layout", "padding", "appearance", "export", "technical"],
    });
  }
});

test("H1 is everything else including empty elements", () => {
  const snapshot = bodyWith(node("0/0/0", "div"));
  assert.deepEqual(layoutOf({ selection: elementOf(snapshot, "0/0/0") }), {
    layout: "H1",
    state: "ready",
    sections: ["size", "padding", "appearance", "export", "technical"],
  });
});

test("own text requires non-empty text, only inline children and more text outside the children", () => {
  assert.equal(hasOwnTextOf(node("0", "p")), false);
  assert.equal(hasOwnTextOf(node("0", "p", { text: "Hi" })), false, "a leaf belongs to H4");
  assert.equal(
    hasOwnTextOf(node("0", "p", { text: "Hi", children: [node("0/0", "span", { text: "Hi" })] })),
    false,
    "children carrying all the text means no own text",
  );
  assert.equal(
    hasOwnTextOf(node("0", "p", { text: "Hi there", children: [node("0/0", "span", { text: "there" })] })),
    true,
  );
  assert.equal(
    hasOwnTextOf(node("0", "p", { text: "Hi", children: [node("0/0", "div", { text: "x" })] })),
    false,
    "a block child is not inline",
  );
  const truncated = "x".repeat(INTERIOR_TEXT_LIMIT);
  assert.equal(
    hasOwnTextOf(node("0", "p", { text: truncated, children: [node("0/0", "span", { text: truncated })] })),
    true,
    "text that reached the snapshot limit with only inline children still counts as own text",
  );
  const longParagraph = bodyWith(
    node("0/0/0", "p", { text: truncated, children: [node("0/0/0/0", "span", { text: truncated })] }),
  );
  assert.equal(layoutOf({ selection: elementOf(longParagraph, "0/0/0") }).layout, "H5");
});

test("states use the first matching rule", () => {
  const artboard = { kind: "artboard", frame: htmlFrame() } as const;
  assert.equal(layoutOf({ selection: artboard, oldVersion: true, access: "view", locked: true }).state, "old-version");
  assert.equal(layoutOf({ selection: artboard, access: "view", locked: true }).state, "read-only");
  assert.equal(layoutOf({ selection: artboard, access: "comment", locked: true }).state, "read-only");
  assert.equal(layoutOf({ selection: artboard, access: "edit", locked: true }).state, "locked");
  for (const reason of ["timeout", "limit", "deleted"] as const) {
    assert.equal(
      layoutOf({ selection: artboard, load: { status: "unavailable", reason } }).state,
      "unavailable",
      reason,
    );
  }
  assert.equal(layoutOf({ selection: artboard, load: { status: "loading" } }).state, "loading");
  assert.equal(layoutOf({ selection: artboard }).state, "ready");
});

test("a loading or unavailable HTML element never resolves to A1", () => {
  const body = snapshotOf(node("0", "html", { children: [node("0/0", "body")] }));
  for (const load of [
    { status: "loading" },
    { status: "unavailable", reason: "timeout" },
    { status: "unavailable", reason: "limit" },
    { status: "unavailable", reason: "deleted" },
  ] as const) {
    const result = layoutOf({ selection: elementOf(body, "0/0"), load });
    assert.notEqual(result.layout, "A1");
    assert.equal(result.layout, null);
    assert.deepEqual(result.sections, []);
  }
});

test("read-only drops arrange, order and delete while keeping copy link, play and export", () => {
  const artboard = layoutOf({ selection: { kind: "artboard", frame: htmlFrame() }, access: "view" });
  assert.deepEqual(artboard.sections, ["size", "export", "actions"]);
  assert.deepEqual(inspectorActionsOf("A1", "read-only"), ["copy-link", "play"]);
  const nativeFrame = layoutOf({ selection: { kind: "artboard", frame: frameOf() }, access: "comment" });
  assert.deepEqual(nativeFrame.sections, ["size"]);
  const rect = layoutOf({
    selection: { kind: "nodes", nodes: [sceneNode({ type: "rect", fill: "#000" })] },
    access: "view",
  });
  assert.deepEqual(rect.sections, ["position", "appearance"]);
  const text = layoutOf({
    selection: { kind: "nodes", nodes: [sceneNode({ type: "text", text: "Hi" })] },
    access: "view",
  });
  assert.deepEqual(text.sections, ["content", "typography", "position"]);
  assert.deepEqual(inspectorActionsOf("N2", "read-only"), []);
});

test("old-version keeps arrange as values while replacing read-only sections", () => {
  const artboard = layoutOf({
    selection: { kind: "artboard", frame: htmlFrame() },
    oldVersion: true,
    access: "view",
  });
  assert.deepEqual(artboard, {
    layout: "A1",
    state: "old-version",
    sections: ["size", "arrange", "export", "actions"],
  });
  const nativeFrame = layoutOf({ selection: { kind: "artboard", frame: frameOf() }, oldVersion: true });
  assert.deepEqual(nativeFrame.sections, ["size", "arrange"]);
});
