import assert from "node:assert/strict";
import { test } from "node:test";

import type { InteriorNode, InteriorSnapshot } from "@artiflow/domain/interior-protocol";
import { SCENE_FORMAT_VERSION, type Scene, type SceneFrame, type SceneNode } from "@artiflow/domain/scene";

import {
  elementTargetNameOf,
  htmlSelectionNameOf,
  selectionNameOf,
  selectionExcerptOf,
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

test("HTML targets map to one readable word table", () => {
  const cases: readonly [string, string, string][] = [
    ["html", "Artboard", "Home"],
    ["head", "Artboard", "Artboard"],
    ["body", "Artboard", "Home"],
    ["img", "Image", "Image"],
    ["picture", "Image", "Image"],
    ["svg", "Vector graphic", "Vector graphic"],
    ["canvas", "Canvas", "Canvas"],
    ["video", "Video", "Video"],
    ["iframe", "Embed", "Embed"],
    ["object", "Embed", "Embed"],
    ["embed", "Embed", "Embed"],
    ["select", "Select", "Select"],
    ["textarea", "Text field", "Text field"],
    ["progress", "Progress", "Progress"],
    ["meter", "Meter", "Meter"],
  ];
  for (const [tag, word, title] of cases) {
    const snapshot =
      tag === "html"
        ? snapshotOf(node("0", "html"))
        : snapshotOf(
            node("0", "html", {
              children: [
                tag === "head" || tag === "body"
                  ? node("0/0", tag)
                  : node("0/0", "body", { children: [node("0/0/0", tag)] }),
              ],
            }),
          );
    const id = tag === "html" ? "0" : tag === "head" || tag === "body" ? "0/0" : "0/0/0";
    const name = nameOf({
      element: elementOf("home", tag, id),
      snapshot,
      artboardName: "Home",
    });
    assert.equal(name.type, word, tag);
    assert.equal(name.title, title, tag);
    assert.equal(name.label, title, tag);
  }
});

test("a descendant of svg is a Vector part and its container names the vector", () => {
  const snapshot = snapshotOf(
    node("0", "html", {
      children: [
        node("0/0", "body", {
          children: [
            node("0/0/0", "svg", {
              children: [node("0/0/0/0", "g", { children: [node("0/0/0/0/0", "path")] })],
            }),
          ],
        }),
      ],
    }),
  );
  const name = nameOf({
    element: elementOf("home", "path", "0/0/0/0/0"),
    snapshot,
    artboardName: "Home",
  });
  assert.deepEqual(name, {
    title: "Vector part",
    type: "Vector part",
    container: "Part of Vector graphic",
    label: "Vector part",
  });
});

test("an input is a Text field unless the snapshot really gives its type", () => {
  const withoutType = bodyWith(node("0/0/0", "input"));
  assert.equal(
    nameOf({ element: elementOf("home", "input", "0/0/0"), snapshot: withoutType, artboardName: "Home" }).type,
    "Text field",
  );
  for (const [inputType, word] of [
    ["checkbox", "Checkbox"],
    ["radio", "Radio button"],
    ["submit", "Button"],
  ] as const) {
    const typed = bodyWith(node("0/0/0", "input", { inputType }));
    assert.equal(
      nameOf({ element: elementOf("home", "input", "0/0/0"), snapshot: typed, artboardName: "Home" }).type,
      word,
      inputType,
    );
  }
});

test("elements with text use the tag word and the text excerpt as the title", () => {
  const cases: readonly [string, string, string][] = [
    ["p", "Paragraph", "Ride the ridge"],
    ["h1", "Heading", "Ride the ridge"],
    ["h4", "Heading", "Ride the ridge"],
    ["button", "Button", "Ride the ridge"],
    ["a", "Link", "Ride the ridge"],
    ["li", "List item", "Ride the ridge"],
    ["td", "Table cell", "Ride the ridge"],
    ["th", "Table cell", "Ride the ridge"],
    ["span", "Text", "Ride the ridge"],
  ];
  for (const [tag, word, title] of cases) {
    const snapshot = bodyWith(node("0/0/0", tag, { text: "Ride the ridge" }));
    const name = nameOf({
      element: elementOf("home", tag, "0/0/0"),
      snapshot,
      artboardName: "Home",
    });
    assert.equal(name.type, word, tag);
    assert.equal(name.title, title, tag);
    assert.equal(name.label, `${word} “${title}”`, tag);
  }
});

test("a button or link that is a flex box keeps its own word", () => {
  for (const [tag, word] of [
    ["button", "Button"],
    ["a", "Link"],
  ] as const) {
    const snapshot = bodyWith(
      node("0/0/0", tag, {
        text: "Go",
        styles: { display: "flex" },
        children: [node("0/0/0/0", "span", { text: "Go" })],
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

test("layout containers map to Flex container, Grid container, Table, List and Container", () => {
  const cases: readonly [string, string][] = [
    ["div", "Container"],
    ["table", "Table"],
    ["ul", "List"],
    ["ol", "List"],
  ];
  for (const [tag, word] of cases) {
    const snapshot = bodyWith(node("0/0/0", tag));
    assert.equal(nameOf({ element: elementOf("home", tag, "0/0/0"), snapshot, artboardName: "Home" }).type, word, tag);
  }
  const flex = bodyWith(node("0/0/0", "div", { styles: { display: "flex" } }));
  assert.equal(
    nameOf({ element: elementOf("home", "div", "0/0/0"), snapshot: flex, artboardName: "Home" }).type,
    "Flex container",
  );
  const grid = bodyWith(node("0/0/0", "div", { styles: { display: "grid" } }));
  assert.equal(
    nameOf({ element: elementOf("home", "div", "0/0/0"), snapshot: grid, artboardName: "Home" }).type,
    "Grid container",
  );
});

test("element titles use the excerpt alone and cap it at 40 characters", () => {
  const long = "A".repeat(80);
  const snapshot = bodyWith(node("0/0/0", "h1", { text: long }));
  const name = nameOf({ element: elementOf("home", "h1", "0/0/0"), snapshot, artboardName: "Home" });
  assert.equal(name.title, selectionExcerptOf(long));
  assert.equal(name.title.length, 40);
  assert.match(name.title, /…$/);
  const empty = bodyWith(node("0/0/0", "h1"));
  assert.deepEqual(nameOf({ element: elementOf("home", "h1", "0/0/0"), snapshot: empty, artboardName: "Home" }), {
    title: "Container",
    type: "Container",
    container: "Home",
    label: "Container",
  });
});

test("the internal HTML helper returns the stable kind, name, hidden, word and full label", () => {
  const snapshot = bodyWith(node("0/0/0", "h1", { text: "Ride the ridge" }));
  assert.deepEqual(htmlSelectionNameOf(snapshot, "0/0/0", "Home"), {
    type: "heading",
    name: "Ride the ridge",
    hidden: false,
    word: "Heading",
    text: "Heading “Ride the ridge”",
  });
  const body = snapshotOf(node("0", "html", { children: [node("0/0", "body")] }));
  assert.deepEqual(htmlSelectionNameOf(body, "0/0", "Home"), {
    type: "artboard",
    name: "Home",
    hidden: false,
    word: "Artboard",
    text: "Home",
  });
  const hidden = snapshotOf(
    node("0", "html", { children: [node("0/0", "head", { children: [node("0/0/0", "meta")] })] }),
  );
  assert.deepEqual(htmlSelectionNameOf(hidden, "0/0/0", "Home"), {
    type: "artboard",
    name: null,
    hidden: true,
    word: "Artboard",
    text: "Artboard",
  });
  const image = bodyWith(node("0/0/0", "img"));
  assert.deepEqual(htmlSelectionNameOf(image, "0/0/0", "Home"), {
    type: "image",
    name: null,
    hidden: false,
    word: "Image",
    text: "Image",
  });
  assert.equal(htmlSelectionNameOf(null, "0/0"), null);
  assert.equal(htmlSelectionNameOf(snapshot, null), null);
});

test("element targets read as a full label in their artboard, never a tag", () => {
  const heading = bodyWith(node("0/0/0", "h1", { text: "Ride the ridge" }));
  assert.equal(elementTargetNameOf(heading, "0/0/0", "Trail landing"), "Heading “Ride the ridge” in Trail landing");
  const button = bodyWith(node("0/0/0", "button", { text: "Book a ride" }));
  assert.equal(elementTargetNameOf(button, "0/0/0", "Trail landing"), "Button “Book a ride” in Trail landing");
  const empty = bodyWith(node("0/0/0", "img"));
  assert.equal(elementTargetNameOf(empty, "0/0/0", "Trail landing"), "Image in Trail landing");
  assert.equal(elementTargetNameOf(null, "0/0/0", "Trail landing", "h1"), "Heading in Trail landing");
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

test("an element container is the nearest ancestor with own readable text, otherwise the artboard", () => {
  const inner = bodyWith(
    node("0/0/0", "main", {
      text: "Hero Ride the ridge",
      children: [node("0/0/0/0", "h1", { text: "Ride the ridge" })],
    }),
  );
  assert.equal(
    nameOf({ element: elementOf("home", "h1", "0/0/0/0"), snapshot: inner, artboardName: "Home" }).container,
    "Hero",
  );
  const wrapper = bodyWith(
    node("0/0/0", "div", {
      text: "Ride the ridge",
      children: [node("0/0/0/0", "h1", { text: "Ride the ridge" })],
    }),
  );
  assert.equal(
    nameOf({ element: elementOf("home", "h1", "0/0/0/0"), snapshot: wrapper, artboardName: "Home" }).container,
    "Home",
  );
  const nested = bodyWith(
    node("0/0/0", "section", {
      text: "Outer Inner Ride",
      children: [
        node("0/0/0/0", "div", {
          text: "Inner Ride",
          children: [node("0/0/0/0/0", "p", { text: "Ride" })],
        }),
      ],
    }),
  );
  assert.equal(
    nameOf({ element: elementOf("home", "p", "0/0/0/0/0"), snapshot: nested, artboardName: "Home" }).container,
    "Inner",
  );
});

test("a vector part container uses the svg's name or word", () => {
  const snapshot = snapshotOf(
    node("0", "html", {
      children: [
        node("0/0", "body", {
          children: [
            node("0/0/0", "svg", {
              text: "Logo",
              children: [node("0/0/0/0", "path")],
            }),
          ],
        }),
      ],
    }),
  );
  const name = nameOf({ element: elementOf("home", "path", "0/0/0/0"), snapshot, artboardName: "Home" });
  assert.equal(name.container, "Part of Logo");
});

test("an element without a snapshot or a matching node keeps only its readable word", () => {
  for (const [tag, word] of [
    ["button", "Button"],
    ["h1", "Heading"],
    ["p", "Paragraph"],
    ["div", "Container"],
  ] as const) {
    const stale = nameOf({
      element: elementOf("home", tag, "0/9/9"),
      snapshot: bodyWith(node("0/0/0", "div")),
      artboardName: "Home",
    });
    assert.equal(stale.title, word, tag);
    assert.equal(stale.label, word, tag);
    const absent = nameOf({ element: elementOf("home", tag, "0/9/9"), snapshot: null, artboardName: "Home" });
    assert.equal(absent.title, word, tag);
    assert.equal(absent.label, word, tag);
    assert.notEqual(absent.label, "Home", tag);
    assert.notEqual(absent.label, tag, tag);
  }
});
