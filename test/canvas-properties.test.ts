import assert from "node:assert/strict";
import { test } from "node:test";

import { SCENE_FORMAT_VERSION, type Scene } from "@artiflow/domain/scene";
import type { InteriorNode, InteriorSnapshot } from "@artiflow/domain/interior-protocol";

import { artifactPanelAfterToggle } from "../apps/dashboard/src/components/chrome/use-artifact-panel.ts";
import { selectionWithArtboard, selectionWithNodes } from "../apps/dashboard/src/canvas/canvas-selection.ts";
import { interiorPropertiesLeaveOf, interiorReadNoticeOf } from "../apps/dashboard/src/canvas/interior-properties.ts";
import {
  propertiesAnnouncementOf,
  propertiesTargetExists,
  propertiesTargetOf,
  propertiesVisibilityOf,
  type PropertiesTargetInput,
} from "../apps/dashboard/src/canvas/properties-target.ts";
import { createPropertyEdits } from "../apps/dashboard/src/canvas/property-edits.ts";
import { removeNode } from "../apps/dashboard/src/canvas/scene-api.ts";

const NO_MODE = { playing: false, comparing: false, interacting: false, commenting: false };

const scene = {
  formatVersion: SCENE_FORMAT_VERSION,
  pages: [
    { id: "page-1", name: "Page 1" },
    { id: "page-2", name: "Page 2" },
  ],
  frames: [
    { id: "orders", name: "Orders", page: "page-1", x: 0, y: 0, w: 640, h: 420, html: "<p>a</p>", mode: "fixed" },
    {
      id: "native",
      name: "Native",
      page: "page-1",
      x: 700,
      y: 0,
      w: 300,
      h: 200,
      nodes: [
        { id: "shape", type: "rect", x: 0, y: 0, w: 10, h: 10, fill: "#000000" },
        { id: "label", type: "text", x: 0, y: 20, w: 10, h: 10, text: "Hi" },
      ],
    },
    { id: "later", name: "Later", page: "page-2", x: 0, y: 0, w: 640, h: 420, html: "<p>b</p>", mode: "fixed" },
  ],
  nodes: [],
} as unknown as Scene;

const targetOf = (patch: Partial<PropertiesTargetInput> = {}) =>
  propertiesTargetOf({
    scene,
    frames: scene.frames.filter((frame) => frame.page === "page-1"),
    notes: [],
    selected: [],
    element: null,
    elementRead: "ready",
    artboardSelected: null,
    ...patch,
  });

const element = (frameId: string) => ({
  frameId,
  pageId: "page-1",
  hit: { id: "0/1", ancestors: [], tag: "button", box: { x: 0, y: 0, width: 10, height: 10 } },
});

test("Properties is visible only while it was opened and no temporary mode is on", () => {
  assert.equal(propertiesVisibilityOf(null, NO_MODE).visible, false);
  assert.equal(propertiesVisibilityOf("comments", NO_MODE).visible, false);
  assert.equal(propertiesVisibilityOf("inspector", NO_MODE).visible, true);
  for (const mode of ["playing", "comparing", "interacting", "commenting"] as const) {
    const during = propertiesVisibilityOf("inspector", { ...NO_MODE, [mode]: true });
    assert.equal(during.visible, false, `${mode} hides it`);
    assert.equal(during.open, true, `${mode} keeps the state to restore`);
    assert.notEqual(during.control.kind, "enabled", `${mode} stops the toggle`);
    assert.equal(propertiesVisibilityOf(null, { ...NO_MODE, [mode]: true }).open, false);
  }
  const interacting = propertiesVisibilityOf("inspector", { ...NO_MODE, interacting: true }).control;
  assert.deepEqual(interacting, { kind: "blocked", reason: "Stop interacting first" });
  assert.equal(propertiesVisibilityOf("inspector", { ...NO_MODE, playing: true }).control.kind, "absent");
});

test("Properties, Comments and Version history replace each other and closing one brings nothing back", () => {
  for (const other of ["comments", "history"] as const) {
    assert.equal(artifactPanelAfterToggle("inspector", other), other);
    assert.equal(artifactPanelAfterToggle(other, other), null);
    assert.equal(artifactPanelAfterToggle(other, "inspector"), "inspector");
  }
  assert.equal(artifactPanelAfterToggle("inspector", "inspector"), null);
});

test("the target follows what the canvas shows as selected", () => {
  assert.equal(targetOf().kind, "none");
  const orders = targetOf({ artboardSelected: "orders" });
  assert.deepEqual([orders.kind, orders.name], ["artboard", "Orders"]);
  assert.equal(targetOf({ artboardSelected: "native" }).name, "Native", "a selected node artboard is never empty");
  assert.equal(targetOf({ artboardSelected: "later" }).kind, "none", "an artboard remembered from another page");
  assert.equal(targetOf({ artboardSelected: "deleted" }).kind, "none");
  assert.equal(targetOf({ selected: ["label"], artboardSelected: "orders" }).kind, "text");
  assert.equal(targetOf({ selected: ["label"] }).name, "Text “Hi”");
  const shape = targetOf({ selected: ["shape"] });
  assert.deepEqual([shape.kind, shape.name], ["selection", "Rectangle"]);
  const several = targetOf({ selected: ["shape", "label"] });
  assert.equal(several.kind === "selection" && several.count, 2);
  assert.equal(several.name, "2 objects");
  assert.equal(propertiesAnnouncementOf(several), "2 selected");
  assert.equal(propertiesAnnouncementOf(targetOf()), "Nothing selected");
  assert.deepEqual([orders.title, orders.detail], ["Orders", "Artboard · Page 1"]);
  const label = targetOf({ selected: ["label"] });
  assert.deepEqual([label.title, label.detail], ["Hi", "Text · Native"]);
});

test("selection names come through the one name adapter", () => {
  const buttonSnapshot: InteriorSnapshot = {
    root: {
      id: "0",
      tag: "html",
      role: "column",
      box: { x: 0, y: 0, width: 100, height: 100 },
      text: "Pay",
      styles: {},
      inline: "",
      children: [
        {
          id: "0/0",
          tag: "body",
          role: "column",
          box: { x: 0, y: 0, width: 100, height: 100 },
          text: "Pay",
          styles: {},
          inline: "",
          children: [
            {
              id: "0/1",
              tag: "button",
              role: "button",
              box: { x: 0, y: 0, width: 100, height: 40 },
              text: "Pay",
              styles: {},
              inline: "",
              children: [],
            },
          ],
        },
      ],
    },
    digest: "digest",
    nodes: 3,
    depth: 3,
    bytes: 1,
    truncated: false,
    truncation: [],
  };
  const named = targetOf({
    element: element("orders"),
    snapshot: buttonSnapshot,
    artboardName: "Orders",
  });
  assert.equal(named.kind, "element");
  assert.equal(named.name, "Button “Pay”");
  assert.deepEqual([named.title, named.detail], ["Pay", "Button · Orders"]);
  const waiting = targetOf({ element: element("orders"), artboardSelected: "orders" });
  assert.equal(waiting.name, "Button");
  const stale = targetOf({
    element: {
      ...element("orders"),
      hit: { id: "0/9", ancestors: [], tag: "p", box: { x: 0, y: 0, width: 10, height: 10 } },
    },
    snapshot: buttonSnapshot,
    artboardName: "Orders",
  });
  assert.equal(stale.name, "Paragraph");
  const heading = targetOf({
    element: {
      ...element("orders"),
      hit: { id: "0/1", ancestors: [], tag: "h1", box: { x: 0, y: 0, width: 10, height: 10 } },
    },
    artboardName: "Orders",
  });
  assert.equal(heading.name, "Heading");
});

test("a failed read never claims that a change was lost", () => {
  assert.match(interiorReadNoticeOf(null), /no longer/);
  for (const reason of ["timeout", "stale"] as const) {
    assert.match(interiorReadNoticeOf(reason), /could not be read/);
    assert.doesNotMatch(interiorReadNoticeOf(reason), /not saved|change/);
  }
});

test("an element still being read is its own target, never its artboard", () => {
  const reading = targetOf({ element: element("orders"), elementRead: "reading", artboardSelected: "orders" });
  assert.equal(reading.kind === "element" && reading.state, "reading");
  assert.equal(reading.name, "Button");
  assert.equal(reading.title, "Button");
  const ready = targetOf({ element: element("orders"), artboardSelected: "orders" });
  assert.equal(ready.key, reading.key, "finishing the read keeps the same target");
  assert.equal(targetOf({ element: element("later") }).kind, "none");
});

test("selecting an item forgets the artboard selected before it, so deleting the item leaves nothing selected", () => {
  const artboard = selectionWithArtboard({ selected: ["label"], artboardSelected: null }, "orders");
  assert.deepEqual(artboard, { selected: [], artboardSelected: "orders" });
  const item = selectionWithNodes(artboard, ["shape"]);
  assert.deepEqual(item, { selected: ["shape"], artboardSelected: null });
  const deleted = selectionWithNodes(item, []);
  assert.equal(targetOf(deleted).kind, "none");
  assert.equal(selectionWithNodes(artboard, []).artboardSelected, "orders", "clearing items keeps the artboard");
  assert.equal(selectionWithArtboard(item, null).selected.length, 1);
});

test("a deleted target is known to be gone", () => {
  const label = targetOf({ selected: ["label"] });
  assert.equal(propertiesTargetExists(scene, label), true);
  assert.equal(propertiesTargetExists(removeNode(scene, "label"), label), false);
  assert.equal(propertiesTargetExists(scene, targetOf()), true);
});

test("a held edit is saved once, or never when it is discarded", () => {
  const edits = createPropertyEdits();
  const saved: string[] = [];
  edits.hold("width", () => saved.push("old"));
  edits.hold("width", () => saved.push("width"));
  edits.hold("colour", () => saved.push("colour"));
  edits.flush();
  edits.flush();
  assert.deepEqual(saved, ["width", "colour"]);
  edits.hold("width", () => saved.push("released"));
  edits.release("width");
  edits.flush();
  edits.hold("width", () => saved.push("discarded"));
  edits.discard();
  edits.flush();
  assert.deepEqual(saved, ["width", "colour"]);
});

test("leaving an element saves its valid fields and drops only the invalid ones", () => {
  const node = {
    id: "0/1",
    tag: "button",
    role: "text",
    text: "Pay",
    box: { x: 0, y: 0, width: 100, height: 40 },
    styles: {},
    children: [],
  } as unknown as InteriorNode;
  assert.deepEqual(interiorPropertiesLeaveOf(node, { width: "240" }), [
    { kind: "inline-style", name: "width", value: "240px" },
  ]);
  assert.deepEqual(interiorPropertiesLeaveOf(node, { width: "-4" }), []);
  assert.deepEqual(interiorPropertiesLeaveOf(node, { width: "wide", height: "60" }), [
    { kind: "inline-style", name: "height", value: "60px" },
  ]);
  assert.deepEqual(interiorPropertiesLeaveOf(node, { width: "100" }), [], "an unchanged value sends nothing");
});
