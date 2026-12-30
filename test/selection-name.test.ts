import assert from "node:assert/strict";
import { test } from "node:test";

import type { InteriorNode, InteriorSnapshot } from "@artiflow/domain/interior-protocol";
import { SCENE_FORMAT_VERSION, type Scene, type SceneFrame, type SceneNode } from "@artiflow/domain/scene";

import { interiorLayerLabelOf } from "../apps/dashboard/src/canvas/interior-layer-name.ts";
import {
  elementTargetNameOf,
  selectionNameOf,
  type SelectionNameInput,
} from "../apps/dashboard/src/canvas/inspector/selection-name.ts";
import type { InteriorSelection } from "../apps/dashboard/src/canvas/interior-selection.ts";

const box = { x: 0, y: 0, width: 20, height: 10 };

type InputNode = InteriorNode & { readonly inputType?: string };

const node = (id: string, tag: string, patch: Partial<Omit<InputNode, "id" | "tag">> = {}): InputNode => ({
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

const bodyWith = (child: InputNode): InteriorSnapshot =>
  snapshotOf(node("0", "html", { children: [node("0/0", "body", { children: [child] })] }));

const frame = (id: string, name: string, patch: Partial<SceneFrame> = {}): SceneFrame =>
  ({
    id,
    name,
    x: 0,
    y: 0,
    w: 400,
    h: 300,
    page: "page-1",
    ...patch,
  }) as unknown as SceneFrame;

const sceneOf = (): Scene =>
  ({
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [
      { id: "page-1", name: "Page 1" },
      { id: "page-2", name: "Page 2" },
    ],
    frames: [
      frame("home", "Home", {
        html: "<!doctype html><html><body><p>Welcome</p></body></html>",
        mode: "fixed",
        nodes: [
          { id: "rect-1", type: "rect", x: 0, y: 0, w: 10, h: 10, fill: "#000" } as SceneNode,
          { id: "rect-2", type: "rect", x: 20, y: 0, w: 10, h: 10, fill: "#fff" } as SceneNode,
          {
            id: "named",
            type: "rect",
            name: "Hero card",
            x: 40,
            y: 0,
            w: 10,
            h: 10,
            fill: "#eee",
          } as unknown as SceneNode,
          { id: "text-1", type: "text", x: 0, y: 20, w: 40, h: 20, text: "Welcome home" } as SceneNode,
          { id: "text-2", type: "text", x: 0, y: 40, w: 40, h: 20, text: "Second line" } as SceneNode,
          { id: "text-3", type: "text", x: 0, y: 60, w: 40, h: 20, text: "Third line" } as SceneNode,
          {
            id: "note-1",
            type: "text",
            x: 0,
            y: 80,
            w: 40,
            h: 20,
            text: "Remember",
            annotation: { kind: "note" },
          } as SceneNode,
          {
            id: "note-2",
            type: "text",
            x: 0,
            y: 100,
            w: 40,
            h: 20,
            text: "Again",
            annotation: { kind: "note" },
          } as SceneNode,
          {
            id: "title-1",
            type: "text",
            x: 0,
            y: 120,
            w: 40,
            h: 20,
            text: "Intro",
            annotation: { kind: "title" },
          } as SceneNode,
          {
            id: "title-2",
            type: "text",
            x: 0,
            y: 140,
            w: 40,
            h: 20,
            text: "Outro",
            annotation: { kind: "title" },
          } as SceneNode,
          { id: "image-1", type: "image", x: 0, y: 160, w: 40, h: 20, assetId: "a1" } as SceneNode,
          { id: "image-2", type: "image", x: 0, y: 180, w: 40, h: 20, assetId: "a2" } as SceneNode,
          {
            id: "named-image",
            type: "image",
            name: "Cover",
            x: 0,
            y: 200,
            w: 40,
            h: 20,
            assetId: "a3",
          } as unknown as SceneNode,
          { id: "path-1", type: "path", x: 0, y: 220, w: 40, h: 20, d: "M0 0L1 1" } as SceneNode,
          { id: "path-2", type: "path", x: 0, y: 240, w: 40, h: 20, d: "M0 0L2 2" } as SceneNode,
          {
            id: "named-path",
            type: "path",
            name: "Line",
            x: 0,
            y: 260,
            w: 40,
            h: 20,
            d: "M0 0L3 3",
          } as unknown as SceneNode,
        ],
      }),
      frame("other", "Other", {
        page: "page-2",
        nodes: [{ id: "other-rect", type: "rect", x: 0, y: 0, w: 10, h: 10, fill: "#000" } as SceneNode],
      }),
    ],
    nodes: [{ id: "loose", type: "rect", x: 0, y: 0, w: 10, h: 10, fill: "#000" } as SceneNode],
  }) as unknown as Scene;

const elementOf = (frameId: string, tag = "button", id = "0/0/0/0"): InteriorSelection => ({
  frameId,
  pageId: "page-1",
  hit: { id, ancestors: ["0", "0/0", "0/0/0"], tag, box },
});

const nameOf = (patch: Partial<SelectionNameInput> = {}) =>
  selectionNameOf({
    scene: sceneOf(),
    frames: sceneOf().frames,
    notes: sceneOf().nodes ?? [],
    selected: [],
    element: null,
    artboardSelected: null,
    snapshot: null,
    artboardName: null,
    pageName: "Page 1",
    ...patch,
  });

const elementSnapshot = (): InteriorSnapshot =>
  snapshotOf(
    node("0", "html", {
      children: [
        node("0/0", "body", {
          children: [
            node("0/0/0", "button", { role: "button", naming: { text: "Book a ride", hasText: true } }),
            node("0/0/1", "a", { role: "button", naming: { text: "Read more", hasText: true } }),
            node("0/0/2", "h1", { role: "text", naming: { text: "Ride the ridge", hasText: true } }),
            node("0/0/3", "p", { role: "text", naming: { text: "Ride the ridge", hasText: true } }),
            node("0/0/4", "div", {
              role: "row",
              styles: { display: "flex", "flex-direction": "row" },
              children: [
                node("0/0/4/0", "h2", { role: "text", naming: { text: "Cards", hasText: true } }),
                node("0/0/4/1", "p", { role: "text", naming: { text: "More", hasText: true } }),
              ],
            }),
            node("0/0/5", "div", {
              role: "row",
              styles: { display: "grid" },
              children: [
                node("0/0/5/0", "h2", { role: "text", naming: { text: "Tiles", hasText: true } }),
                node("0/0/5/1", "p", { role: "text", naming: { text: "More", hasText: true } }),
              ],
            }),
            node("0/0/6", "input", { role: "text", naming: { label: "Email" } }),
            node("0/0/7", "input", { role: "text", naming: { label: "Password", inputType: "password" } }),
            node("0/0/8", "svg", {
              role: "graphic",
              naming: { label: "Logo" },
              children: [node("0/0/8/0", "path", { role: "text" })],
            }),
            node("0/0/9", "p", {
              role: "text",
              naming: { hidden: true, hasText: true },
              styles: { display: "none" },
            }),
            node("0/0/10", "div", { role: "column" }),
          ],
        }),
      ],
    }),
  );

test("HTML elements take their header from the layer label and never a tag", () => {
  const snapshot = elementSnapshot();
  const cases: readonly [string, string, string, string, string][] = [
    ["0/0/0", "Book a ride", "Button", "Button “Book a ride”", "Trail landing"],
    ["0/0/1", "Read more", "Link", "Link “Read more”", "Trail landing"],
    ["0/0/2", "Ride the ridge", "Heading", "Heading “Ride the ridge”", "Trail landing"],
    ["0/0/3", "Ride the ridge", "Text", "Text “Ride the ridge”", "Trail landing"],
    ["0/0/4", "Cards", "Row", "Row “Cards”", "Trail landing"],
    ["0/0/5", "Tiles", "Grid", "Grid “Tiles”", "Trail landing"],
    ["0/0/6", "Email", "Text field", "Text field “Email”", "Trail landing"],
    ["0/0/7", "Password", "Password field", "Password field “Password”", "Trail landing"],
    ["0/0/8", "Logo", "Icon", "Icon “Logo”", "Trail landing"],
    ["0/0/9", "Hidden text", "Hidden text", "Hidden text", "Trail landing"],
    ["0/0/10", "Group", "Group", "Group", "Trail landing"],
    ["0/0/8/0", "Vector part", "Vector part", "Vector part", "Part of Icon “Logo”"],
  ];
  for (const [id, title, type, spoken, container] of cases) {
    const name = nameOf({
      element: elementOf("home", "div", id),
      snapshot,
      artboardName: "Trail landing",
    });
    assert.equal(name.title, title, id);
    assert.equal(name.type, type, id);
    assert.equal(name.label, spoken, id);
    assert.equal(name.container, container, id);
  }
});

test("the header text equals the layer row label for every kind of element", () => {
  const snapshot = elementSnapshot();
  const ids = [
    "0/0/0",
    "0/0/1",
    "0/0/2",
    "0/0/3",
    "0/0/4",
    "0/0/5",
    "0/0/6",
    "0/0/7",
    "0/0/8",
    "0/0/8/0",
    "0/0/9",
    "0/0/10",
  ];
  for (const id of ids) {
    const header = nameOf({ element: elementOf("home", "div", id), snapshot, artboardName: "Home" });
    const label = interiorLayerLabelOf(snapshot, id, "Home");
    if (label === null) {
      const word = id === "0/0/8/0" ? "Vector part" : "Element";
      assert.equal(header.title, word, id);
      assert.equal(header.type, word, id);
      assert.equal(header.label, word, id);
      continue;
    }
    assert.equal(header.title, label.name ?? label.word, id);
    assert.equal(header.type, label.word, id);
    assert.equal(header.label, label.text, id);
  }
});

test("a descendant of svg is a part of the vector graphic and the svg keeps its layer label", () => {
  const snapshot = elementSnapshot();
  const part = nameOf({ element: elementOf("home", "path", "0/0/8/0"), snapshot, artboardName: "Home" });
  assert.deepEqual(part, {
    title: "Vector part",
    type: "Vector part",
    container: "Part of Icon “Logo”",
    label: "Vector part",
  });
  assert.equal(elementTargetNameOf(snapshot, "0/0/8/0", "Home"), "Vector part in Home");
  const unnamed = snapshotOf(
    node("0", "html", {
      children: [
        node("0/0", "body", {
          children: [
            node("0/0/0", "svg", {
              role: "graphic",
              children: [node("0/0/0/0", "g", { children: [node("0/0/0/0/0", "path")] })],
            }),
          ],
        }),
      ],
    }),
  );
  const name = nameOf({ element: elementOf("home", "path", "0/0/0/0/0"), snapshot: unnamed, artboardName: "Home" });
  assert.deepEqual(name, {
    title: "Vector part",
    type: "Vector part",
    container: "Part of Icon",
    label: "Vector part",
  });
  assert.equal(elementTargetNameOf(unnamed, "0/0/0/0/0", "Home"), "Vector part in Home");
});

test("an input uses the snapshot's input type for its layer word", () => {
  const withoutType = bodyWith(node("0/0/0", "input", { role: "text", naming: { label: "Name" } }));
  const plain = nameOf({ element: elementOf("home", "input", "0/0/0"), snapshot: withoutType, artboardName: "Home" });
  assert.deepEqual([plain.title, plain.type, plain.label], ["Name", "Text field", "Text field “Name”"]);
  for (const [inputType, word] of [
    ["checkbox", "Checkbox"],
    ["radio", "Radio button"],
    ["submit", "Button"],
  ] as const) {
    const typed = bodyWith(node("0/0/0", "input", { role: "text", naming: { label: "Field", inputType } }));
    const name = nameOf({ element: elementOf("home", "input", "0/0/0"), snapshot: typed, artboardName: "Home" });
    assert.equal(name.type, word, inputType);
    assert.equal(name.title, "Field", inputType);
    assert.equal(name.label, `${word} “Field”`, inputType);
  }
});

test("elements with text use the layer word and the label name", () => {
  const cases: readonly [string, string, string, string][] = [
    ["p", "Text", "Ride the ridge", "Text “Ride the ridge”"],
    ["h1", "Heading", "Ride the ridge", "Heading “Ride the ridge”"],
    ["h4", "Heading", "Ride the ridge", "Heading “Ride the ridge”"],
    ["button", "Button", "Ride the ridge", "Button “Ride the ridge”"],
    ["a", "Link", "Ride the ridge", "Link “Ride the ridge”"],
    ["li", "List item", "Ride the ridge", "List item “Ride the ridge”"],
    ["td", "Text", "Ride the ridge", "Text “Ride the ridge”"],
    ["th", "Text", "Ride the ridge", "Text “Ride the ridge”"],
    ["span", "Text", "Ride the ridge", "Text “Ride the ridge”"],
  ];
  for (const [tag, word, title, label] of cases) {
    const snapshot = bodyWith(
      node("0/0/0", tag, {
        role: tag === "a" ? "button" : "text",
        naming: { text: "Ride the ridge", hasText: true },
      }),
    );
    const name = nameOf({
      element: elementOf("home", tag, "0/0/0"),
      snapshot,
      artboardName: "Home",
    });
    assert.equal(name.type, word, tag);
    assert.equal(name.title, title, tag);
    assert.equal(name.label, label, tag);
  }
});

test("a button or link that is a flex box keeps its own word", () => {
  for (const [tag, word] of [
    ["button", "Button"],
    ["a", "Link"],
  ] as const) {
    const snapshot = bodyWith(
      node("0/0/0", tag, {
        role: "button",
        naming: { text: "Go", hasText: true },
        styles: { display: "flex" },
        children: [node("0/0/0/0", "span", { role: "text", naming: { text: "Go", hasText: true } })],
      }),
    );
    const name = nameOf({
      element: elementOf("home", tag, "0/0/0"),
      snapshot,
      artboardName: "Home",
    });
    assert.equal(name.type, word);
    assert.equal(name.title, "Go");
    assert.equal(name.label, `${word} “Go”`);
  }
});

test("layout containers use the layer words for rows, columns, grids, tables and lists", () => {
  const cases: readonly [string, string][] = [
    ["table", "Table"],
    ["ul", "List"],
    ["ol", "List"],
  ];
  for (const [tag, word] of cases) {
    const snapshot = bodyWith(node("0/0/0", tag));
    assert.equal(nameOf({ element: elementOf("home", tag, "0/0/0"), snapshot, artboardName: "Home" }).type, word, tag);
  }
  const empty = bodyWith(node("0/0/0", "div", { role: "column" }));
  assert.equal(
    nameOf({ element: elementOf("home", "div", "0/0/0"), snapshot: empty, artboardName: "Home" }).type,
    "Group",
  );
  const column = bodyWith(
    node("0/0/0", "div", {
      role: "column",
      children: [node("0/0/0/0", "p", { role: "text", naming: { text: "Card", hasText: true } })],
    }),
  );
  assert.equal(
    nameOf({ element: elementOf("home", "div", "0/0/0"), snapshot: column, artboardName: "Home" }).type,
    "Column",
  );
  const flex = bodyWith(
    node("0/0/0", "div", {
      role: "row",
      styles: { display: "flex", "flex-direction": "row" },
      children: [node("0/0/0/0", "p", { role: "text", naming: { text: "Card", hasText: true } })],
    }),
  );
  assert.equal(
    nameOf({ element: elementOf("home", "div", "0/0/0"), snapshot: flex, artboardName: "Home" }).type,
    "Row",
  );
  const flexColumn = bodyWith(
    node("0/0/0", "div", {
      role: "column",
      styles: { display: "flex", "flex-direction": "column" },
      children: [node("0/0/0/0", "p", { role: "text", naming: { text: "Card", hasText: true } })],
    }),
  );
  assert.equal(
    nameOf({ element: elementOf("home", "div", "0/0/0"), snapshot: flexColumn, artboardName: "Home" }).type,
    "Column",
  );
  const grid = bodyWith(
    node("0/0/0", "div", {
      role: "row",
      styles: { display: "grid" },
      children: [node("0/0/0/0", "p", { role: "text", naming: { text: "Card", hasText: true } })],
    }),
  );
  assert.equal(
    nameOf({ element: elementOf("home", "div", "0/0/0"), snapshot: grid, artboardName: "Home" }).type,
    "Grid",
  );
});

test("element titles are the layer names and follow the label's length limit", () => {
  const long = "A".repeat(100);
  const snapshot = bodyWith(node("0/0/0", "h1", { role: "text", naming: { text: long, hasText: true } }));
  const name = nameOf({ element: elementOf("home", "h1", "0/0/0"), snapshot, artboardName: "Home" });
  const label = interiorLayerLabelOf(snapshot, "0/0/0", "Home");
  assert.equal(name.title, label?.name);
  assert.equal(name.title, `${"A".repeat(80)}…`);
  assert.equal(name.label, label?.text);
  const empty = bodyWith(node("0/0/0", "h1"));
  assert.deepEqual(nameOf({ element: elementOf("home", "h1", "0/0/0"), snapshot: empty, artboardName: "Home" }), {
    title: "Heading",
    type: "Heading",
    container: "Home",
    label: "Heading",
  });
});

test("element targets read as a full label in their artboard, never a tag", () => {
  const heading = bodyWith(node("0/0/0", "h1", { role: "text", naming: { text: "Ride the ridge", hasText: true } }));
  assert.equal(elementTargetNameOf(heading, "0/0/0", "Trail landing"), "Heading “Ride the ridge” in Trail landing");
  const button = bodyWith(node("0/0/0", "button", { role: "button", naming: { text: "Book a ride", hasText: true } }));
  assert.equal(elementTargetNameOf(button, "0/0/0", "Trail landing"), "Button “Book a ride” in Trail landing");
  const empty = bodyWith(node("0/0/0", "img"));
  assert.equal(elementTargetNameOf(empty, "0/0/0", "Trail landing"), "Image in Trail landing");
  assert.equal(elementTargetNameOf(null, "0/0/0", "Trail landing"), "Element in Trail landing");
});

test("native nodes use readable words and their excerpt or scene name", () => {
  assert.deepEqual(nameOf({ selected: ["named"] }), {
    title: "Hero card",
    type: "Rectangle",
    container: "Home",
    label: "Rectangle “Hero card”",
  });
  assert.deepEqual(nameOf({ selected: ["rect-1"] }), {
    title: "Rectangle",
    type: "Rectangle",
    container: "Home",
    label: "Rectangle",
  });
  assert.deepEqual(nameOf({ selected: ["text-1"] }), {
    title: "Welcome home",
    type: "Text",
    container: "Home",
    label: "Text “Welcome home”",
  });
  assert.deepEqual(nameOf({ selected: ["note-1"] }), {
    title: "Remember",
    type: "Note",
    container: "Home",
    label: "Note “Remember”",
  });
  assert.deepEqual(nameOf({ selected: ["title-1"] }), {
    title: "Intro",
    type: "Title",
    container: "Home",
    label: "Title “Intro”",
  });
  assert.deepEqual(nameOf({ selected: ["named-image"] }), {
    title: "Cover",
    type: "Image",
    container: "Home",
    label: "Image “Cover”",
  });
  assert.deepEqual(nameOf({ selected: ["image-1"] }), {
    title: "Image",
    type: "Image",
    container: "Home",
    label: "Image",
  });
  assert.deepEqual(nameOf({ selected: ["named-path"] }), {
    title: "Line",
    type: "Stroke",
    container: "Home",
    label: "Stroke “Line”",
  });
  assert.deepEqual(nameOf({ selected: ["path-1"] }), {
    title: "Stroke",
    type: "Stroke",
    container: "Home",
    label: "Stroke",
  });
  assert.deepEqual(nameOf({ selected: ["loose"] }), {
    title: "Rectangle",
    type: "Rectangle",
    container: "Canvas",
    label: "Rectangle",
  });
});

test("siblings are never numbered", () => {
  assert.equal(nameOf({ selected: ["rect-1"] }).title, "Rectangle");
  assert.equal(nameOf({ selected: ["rect-2"] }).title, "Rectangle");
});

test("several nodes of one type count the objects and share the word", () => {
  const cases: readonly [readonly string[], string, string][] = [
    [["text-1", "text-2", "text-3"], "3 text objects", "Text"],
    [["rect-1", "rect-2"], "2 rectangles", "Rectangle"],
    [["image-1", "image-2"], "2 images", "Image"],
    [["path-1", "path-2"], "2 strokes", "Stroke"],
    [["note-1", "note-2"], "2 notes", "Note"],
    [["title-1", "title-2"], "2 titles", "Title"],
  ];
  for (const [selected, title, type] of cases) {
    const name = nameOf({ selected });
    assert.equal(name.title, title, title);
    assert.equal(name.type, type, type);
    assert.equal(name.container, "Home");
    assert.equal(name.label, title, title);
  }
});

test("several node types count objects and describe the types by count", () => {
  const name = nameOf({ selected: ["text-1", "rect-1", "image-1"] });
  assert.deepEqual(name, {
    title: "3 objects",
    type: "1 text · 1 rectangle · 1 image",
    container: "Home",
    label: "3 objects",
  });
  const across = nameOf({ selected: ["rect-1", "other-rect"] });
  assert.equal(across.container, "Several places");
  assert.equal(across.title, "2 rectangles");
});

test("artboards and native frames use their page as the container", () => {
  assert.deepEqual(nameOf({ artboardSelected: "home", pageName: "Page 1" }), {
    title: "Home",
    type: "Artboard",
    container: "Page 1",
    label: "Home",
  });
  assert.deepEqual(nameOf({ artboardSelected: "other", pageName: "Asset library" }), {
    title: "Other",
    type: "Frame",
    container: "Asset library",
    label: "Other",
  });
});

test("an element container is its artboard and never a parent's joined text", () => {
  const parent = node("0/0/0", "div", {
    role: "column",
    text: "Ride the ridgeEasy loops",
    naming: { text: "Ride the ridge", hasText: true },
    children: [node("0/0/0/0", "h1", { role: "text", naming: { text: "Ride the ridge", hasText: true } })],
  });
  const snapshot = bodyWith(parent);
  const name = nameOf({ element: elementOf("home", "h1", "0/0/0/0"), snapshot, artboardName: "Home" });
  assert.deepEqual(name, {
    title: "Ride the ridge",
    type: "Heading",
    container: "Home",
    label: "Heading “Ride the ridge”",
  });
  assert.equal(elementTargetNameOf(snapshot, "0/0/0/0", "Home"), "Heading “Ride the ridge” in Home");
  assert.equal(JSON.stringify(name).includes("Ride the ridgeEasy loops"), false);
  const nested = bodyWith(
    node("0/0/0", "section", {
      role: "column",
      text: "Outer Inner Ride",
      children: [
        node("0/0/0/0", "div", {
          role: "column",
          text: "Inner Ride",
          children: [node("0/0/0/0/0", "p", { role: "text", naming: { text: "Ride", hasText: true }, text: "Ride" })],
        }),
      ],
    }),
  );
  assert.equal(
    nameOf({ element: elementOf("home", "p", "0/0/0/0/0"), snapshot: nested, artboardName: "Home" }).container,
    "Home",
  );
});

test("a vector part container uses the svg's layer label", () => {
  const snapshot = snapshotOf(
    node("0", "html", {
      children: [
        node("0/0", "body", {
          children: [
            node("0/0/0", "svg", {
              role: "graphic",
              naming: { label: "Logo" },
              children: [node("0/0/0/0", "path", { role: "text" })],
            }),
          ],
        }),
      ],
    }),
  );
  const name = nameOf({ element: elementOf("home", "path", "0/0/0/0"), snapshot, artboardName: "Home" });
  assert.equal(name.container, "Part of Icon “Logo”");
  assert.equal(name.title, "Vector part");
  assert.equal(name.type, "Vector part");
  assert.equal(name.label, "Vector part");
  assert.equal(elementTargetNameOf(snapshot, "0/0/0/0", "Home"), "Vector part in Home");
});

test("an element with a null label shows Element and never a tag or the artboard title", () => {
  for (const tag of ["button", "h1", "p", "div"] as const) {
    const snapshot = bodyWith(node("0/0/0", "div"));
    const stale = nameOf({
      element: elementOf("home", tag, "0/9/9"),
      snapshot,
      artboardName: "Home",
    });
    assert.deepEqual(stale, { title: "Element", type: "Element", container: "Home", label: "Element" }, tag);
    assert.equal(elementTargetNameOf(snapshot, "0/9/9", "Home"), "Element in Home", tag);
    const absent = nameOf({ element: elementOf("home", tag, "0/9/9"), snapshot: null, artboardName: "Home" });
    assert.deepEqual(absent, { title: "Element", type: "Element", container: "Home", label: "Element" }, tag);
    assert.notEqual(absent.title, "Home", tag);
    assert.notEqual(absent.title, tag, tag);
    assert.equal(elementTargetNameOf(null, "0/9/9", "Home"), "Element in Home", tag);
  }
  const technical = bodyWith(node("0/0/0", "script"));
  assert.deepEqual(
    nameOf({ element: elementOf("home", "script", "0/0/0"), snapshot: technical, artboardName: "Home" }),
    { title: "Element", type: "Element", container: "Home", label: "Element" },
  );
  assert.equal(elementTargetNameOf(technical, "0/0/0", "Home"), "Element in Home");
});

test("the element name follows a content edit, undo and redo across header, layer row and notice", () => {
  const snapshotWith = (text: string): InteriorSnapshot =>
    bodyWith(node("0/0/0", "button", { role: "button", naming: { text, hasText: true } }));
  const before = snapshotWith("Book a ride");
  const edited = snapshotWith("Book a tour");
  for (const [snapshot, text] of [
    [edited, "Book a tour"],
    [before, "Book a ride"],
    [edited, "Book a tour"],
  ] as const) {
    const header = nameOf({
      element: elementOf("home", "button", "0/0/0"),
      snapshot,
      artboardName: "Trail landing",
    });
    const row = interiorLayerLabelOf(snapshot, "0/0/0", "Trail landing");
    assert.equal(row?.name, text);
    assert.equal(header.title, text);
    assert.equal(header.type, row?.word);
    assert.equal(header.label, row?.text);
    assert.equal(elementTargetNameOf(snapshot, "0/0/0", "Trail landing"), `${row?.text} in Trail landing`);
  }
});
