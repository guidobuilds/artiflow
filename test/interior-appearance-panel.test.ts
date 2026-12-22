import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";

import {
  INTERIOR_APPEARANCE_DEFAULT,
  type InteriorAppearance,
} from "../packages/domain/src/bridge/interior-appearance.ts";
import type { InteriorNode, InteriorSnapshot } from "../packages/domain/src/html/interior-protocol.ts";
import {
  interiorAppearancePanelMarkup,
  interiorColorHexOf,
  type InteriorAppearanceMultiSelectInput,
  type InteriorAppearanceSegmentedInput,
  type InteriorAppearanceSelectInput,
} from "../apps/dashboard/src/canvas/interior-appearance-markup.ts";
import {
  INTERIOR_APPEARANCE_SECTION_IDS,
  interiorAppearanceRequestIdOf,
  interiorAppearanceSectionsOf,
  interiorAppearanceUpdated,
  interiorSnapshotNodeOf,
  type InteriorAppearanceValue,
} from "../apps/dashboard/src/canvas/interior-appearance-panel.ts";

type Element = { type: unknown; props: Record<string, unknown> };

const isElement = (value: unknown): value is Element =>
  typeof value === "object" && value !== null && "type" in value && "props" in value;

const childrenOf = (element: Element): unknown[] => {
  const children = element.props.children;
  if (children === null || children === undefined) return [];
  return Array.isArray(children) ? children.flat(Infinity) : [children];
};

const collect = (root: unknown, match: (element: Element) => boolean): Element[] => {
  const found: Element[] = [];
  const visit = (entry: unknown) => {
    if (!isElement(entry)) return;
    if (match(entry)) found.push(entry);
    for (const child of childrenOf(entry)) visit(child);
  };
  visit(root);
  return found;
};

const node = (id: string, overrides: Partial<InteriorNode> = {}): InteriorNode => ({
  id,
  tag: "div",
  role: "column",
  box: { x: 0, y: 0, width: 100, height: 40 },
  text: "",
  styles: {},
  inline: "",
  children: [],
  ...overrides,
});

const appearance = (overrides: Partial<InteriorAppearance> = {}): InteriorAppearance => ({
  ...INTERIOR_APPEARANCE_DEFAULT,
  ...overrides,
});

const markup = (values: InteriorAppearance, onChange: (next: InteriorAppearance) => void = () => undefined) => {
  const rendered: {
    selects: InteriorAppearanceSelectInput[];
    multis: InteriorAppearanceMultiSelectInput[];
    segmenteds: InteriorAppearanceSegmentedInput[];
  } = { selects: [], multis: [], segmenteds: [] };
  const view = interiorAppearancePanelMarkup({
    appearance: values,
    node: { id: "0/0/1", tag: "div" },
    focus: "fill",
    disabled: false,
    onChange,
    renderSelect: (input) => {
      rendered.selects.push(input);
      return createElement("div", {
        key: input.field.name,
        "data-stub": "select",
        name: input.field.name,
        value: input.value,
        disabled: input.disabled,
        "aria-label": input.field.label,
        onChange: input.onChange,
      });
    },
    renderMultiSelect: (input) => {
      rendered.multis.push(input);
      return createElement("div", {
        key: input.field.name,
        "data-stub": "multi",
        name: input.field.name,
        values: input.values,
        disabled: input.disabled,
        "aria-label": input.field.label,
        onChange: input.onChange,
      });
    },
    renderSegmented: (input) => {
      rendered.segmenteds.push(input);
      return createElement("div", {
        key: input.field.name,
        "data-stub": "segmented",
        name: input.field.name,
        value: input.value,
        disabled: input.disabled,
        "aria-label": input.field.label,
        onChange: input.onChange,
      });
    },
  });
  return { view, rendered };
};

const fieldOf = (root: unknown, name: string): Element => {
  const found = collect(root, (element) => element.props["data-appearance-field"] === name);
  assert.equal(found.length, 1, `exactly one field named ${name}`);
  return found[0] as Element;
};

const inputOf = (root: unknown, name: string): Element => {
  fieldOf(root, name);
  const found = collect(root, (element) => element.props.name === name && element.type !== "label");
  assert.equal(found.length, 1, `exactly one control named ${name}`);
  return found[0] as Element;
};

const valueOf = (root: unknown, name: string): unknown => {
  const control = inputOf(root, name);
  if (control.props.type === "checkbox") return control.props.checked;
  if (control.props["data-stub"] === "multi") return control.props.values;
  return control.props.value;
};

const sectionOf = (root: unknown, id: string): Element => {
  const found = collect(root, (element) => element.props["data-appearance-section"] === id);
  assert.equal(found.length, 1, `exactly one section named ${id}`);
  return found[0] as Element;
};

test("the inspector offers fill, opacity, radius, border and effects for the element", () => {
  const { view } = markup(appearance());
  assert.deepEqual([...INTERIOR_APPEARANCE_SECTION_IDS], ["fill", "opacity", "radius", "border", "effects"]);
  const titles = INTERIOR_APPEARANCE_SECTION_IDS.map((id) =>
    collect(sectionOf(view, id), (element) => element.type === "legend")
      .map((legend) => childrenOf(legend).join(""))
      .join(""),
  );
  assert.deepEqual(titles, ["Fill", "Opacity", "Radius", "Border", "Shadow"]);
  assert.equal(
    collect(view, (element) => element.props["data-interior-appearance-node"] === "0/0/1").length,
    1,
    "the panel names the node it edits",
  );
  assert.equal(sectionOf(view, "fill").props["data-appearance-focused"], "true");
  assert.equal(sectionOf(view, "border").props["data-appearance-focused"], "false");
});

test("the panel shows the values the snapshot reports", () => {
  const { view, rendered } = markup(
    appearance({
      fill: "#0f172a",
      opacity: 42,
      radius: { uniform: true, topLeft: 8, topRight: 8, bottomRight: 8, bottomLeft: 8 },
      border: { mode: "sides", width: 2, style: "dashed", color: "#ff0000", sides: ["top", "left"] },
      shadow: { offsetX: 1, offsetY: 4, blur: 12, color: "#000000" },
    }),
  );
  assert.equal(valueOf(view, "fill"), "#0f172a");
  for (const id of ["fill", "border", "effects"]) {
    assert.equal(sectionOf(view, id).props["data-appearance-present"], "true", `${id} is present`);
  }
  assert.equal(valueOf(view, "opacity"), 42);
  assert.equal(valueOf(view, "radius.mode"), "uniform");
  assert.equal(valueOf(view, "radius"), 8);
  assert.equal(valueOf(view, "border.width"), 2);
  assert.equal(valueOf(view, "border.style"), "dashed");
  assert.equal(valueOf(view, "border.color"), "#ff0000");
  assert.deepEqual(valueOf(view, "border.sides"), ["top", "left"]);
  assert.equal(rendered.multis[0]?.field.label, "Border sides");
  assert.equal(rendered.multis[0]?.field.short, "Sides");
  assert.equal(rendered.selects[0]?.field.label, "Border style");
  assert.equal(rendered.segmenteds[0]?.field.label, "Radius");
  assert.equal(valueOf(view, "shadow.offsetX"), 1);
  assert.equal(valueOf(view, "shadow.offsetY"), 4);
  assert.equal(valueOf(view, "shadow.blur"), 12);
  assert.equal(valueOf(view, "shadow.color"), "#000000");
});

test("an element with nothing set shows only the headers it can add, and + adds them", () => {
  const changes: InteriorAppearance[] = [];
  const { view } = markup(appearance(), (next) => changes.push(next));
  assert.equal(valueOf(view, "opacity"), 100);
  assert.equal(valueOf(view, "radius"), 0);
  for (const name of ["fill", "border.mode", "border.width", "border.sides", "shadow.color", "shadow.blur"]) {
    assert.deepEqual(
      collect(view, (element) => element.props["data-appearance-field"] === name),
      [],
      `${name} only exists once its section is added`,
    );
  }
  const presence = collect(view, (element) => element.props.className === "canvas-appearance-presence");
  assert.deepEqual(
    presence.map((button) => button.props["aria-label"]),
    ["Add fill", "Add border", "Add shadow"],
  );
  for (const button of presence) (button.props.onClick as () => void)();
  assert.notEqual(changes[0]?.fill, null, "adding a fill sets a colour");
  assert.equal(changes[1]?.border.mode, "uniform", "adding a border makes it uniform");
  assert.notEqual(changes[2]?.shadow, null, "adding a shadow sets the default one");
  assert.deepEqual(
    collect(view, (element) => element.props["data-appearance-field"] === "border.sides"),
    [],
    "the border sides field only appears once a border is present",
  );
});

test("radius mode is segmented and the border style keeps its style options", () => {
  const { rendered } = markup(
    appearance({
      radius: { uniform: false, topLeft: 2, topRight: 4, bottomRight: 6, bottomLeft: 8 },
      border: { mode: "uniform", width: 1, style: "dotted", color: "#111111", sides: [] },
    }),
  );
  assert.deepEqual(
    rendered.segmenteds.map((input) => ({
      name: input.field.name,
      label: input.field.label,
      value: input.value,
      options: input.field.options?.map((option) => [option.value, option.label]),
    })),
    [
      {
        name: "radius.mode",
        label: "Radius",
        value: "each",
        options: [
          ["uniform", "All corners"],
          ["each", "Per corner"],
        ],
      },
    ],
  );
  assert.deepEqual(
    rendered.selects.map((input) => ({
      name: input.field.name,
      label: input.field.label,
      value: input.value,
      options: input.field.options?.map((option) => [option.value, option.label]),
    })),
    [
      {
        name: "border.style",
        label: "Border style",
        value: "dotted",
        options: [
          ["solid", "Solid"],
          ["dashed", "Dashed"],
          ["dotted", "Dotted"],
          ["double", "Double"],
        ],
      },
    ],
  );
  const sides = rendered.multis[0];
  assert.ok(sides, "the border sides multi-select is rendered");
  assert.equal(sides.field.name, "border.sides");
  assert.equal(sides.field.short, "Sides");
  assert.equal(sides.field.minSelected, 1);
  assert.equal(sides.field.allLabel, "All sides");
  assert.equal(sides.field.emptyLabel, "No sides");
  assert.deepEqual(
    sides.field.options?.map((option) => [option.value, option.label]),
    [
      ["top", "Top"],
      ["right", "Right"],
      ["bottom", "Bottom"],
      ["left", "Left"],
    ],
  );
});

test("uniform border sides show all four chosen while an empty stored list shows no sides", () => {
  const uniform = markup(
    appearance({ border: { mode: "uniform", width: 1, style: "solid", color: "#111111", sides: [] } }),
  );
  assert.deepEqual(valueOf(uniform.view, "border.sides"), ["top", "right", "bottom", "left"]);
  const empty = markup(
    appearance({ border: { mode: "sides", width: 1, style: "solid", color: "#111111", sides: [] } }),
  );
  assert.deepEqual(valueOf(empty.view, "border.sides"), []);
  assert.equal(empty.rendered.multis[0]?.field.emptyLabel, "No sides");
});

test("four corner radii replace the single radius field", () => {
  const uniform = markup(
    appearance({ radius: { uniform: true, topLeft: 6, topRight: 6, bottomRight: 6, bottomLeft: 6 } }),
  );
  assert.equal(valueOf(uniform.view, "radius"), 6);
  assert.deepEqual(
    collect(uniform.view, (element) => element.props["data-appearance-field"] === "radius.topLeft"),
    [],
  );
  const each = markup(
    appearance({ radius: { uniform: false, topLeft: 2, topRight: 4, bottomRight: 6, bottomLeft: 8 } }),
  );
  assert.equal(valueOf(each.view, "radius.mode"), "each");
  assert.equal(valueOf(each.view, "radius.topLeft"), 2);
  assert.equal(valueOf(each.view, "radius.bottomLeft"), 8);
  assert.deepEqual(
    collect(each.view, (element) => element.props["data-appearance-field"] === "radius"),
    [],
  );
});

test("every field feeds the appearance back through the pure reducer", () => {
  const start = appearance();
  const change = (name: string, value: InteriorAppearanceValue): InteriorAppearance =>
    interiorAppearanceUpdated(start, name, value);
  assert.equal(change("fill", "#0f172a").fill, "#0f172a");
  assert.equal(change("fill", "not-a-colour").fill, null);
  assert.equal(interiorAppearanceUpdated(change("fill", "#0f172a"), "fill.none", true).fill, null);
  assert.equal(change("opacity", 42).opacity, 42);
  assert.equal(change("radius", 8).radius.topLeft, 8);
  assert.equal(interiorAppearanceUpdated(change("radius", 8), "radius.mode", "each").radius.uniform, false);
  assert.equal(change("border.mode", "uniform").border.mode, "uniform");
  assert.equal(change("border.mode", "uniform").border.width, 1, "turning a border on starts from one pixel");
  assert.equal(change("border.mode", "sides").border.sides.length, 4, "per side starts with every side painted");
  assert.equal(change("border.style", "dotted").border.style, "dotted");
  assert.equal(change("border.style", "groove").border.style, "solid", "an unknown style is refused");
  assert.deepEqual(change("effects.enabled", true).shadow, { offsetX: 0, offsetY: 4, blur: 12, color: "#000000" });
  assert.equal(interiorAppearanceUpdated(change("effects.enabled", true), "effects.enabled", false).shadow, null);
  assert.equal(interiorAppearanceUpdated(change("effects.enabled", true), "shadow.blur", 30).shadow?.blur, 30);
  assert.equal(interiorAppearanceUpdated(start, "unknown.field", 1), start, "an unknown field changes nothing");
});

test("border sides map between four uniform sides and one to three per-side choices, keeping the rest", () => {
  const uniform = appearance({
    border: { mode: "uniform", width: 3, style: "dashed", color: "#ff0000", sides: ["top", "right", "bottom", "left"] },
  });
  const three = interiorAppearanceUpdated(uniform, "border.sides", ["top", "right", "bottom"]);
  assert.equal(three.border.mode, "sides");
  assert.deepEqual(three.border.sides, ["top", "right", "bottom"]);
  assert.equal(three.border.width, 3);
  assert.equal(three.border.style, "dashed");
  assert.equal(three.border.color, "#ff0000");
  const fourFromThree = interiorAppearanceUpdated(three, "border.sides", ["top", "right", "bottom", "left"]);
  assert.equal(fourFromThree.border.mode, "uniform");
  assert.deepEqual(fourFromThree.border.sides, ["top", "right", "bottom", "left"]);
  assert.equal(fourFromThree.border.width, 3);
  assert.equal(fourFromThree.border.style, "dashed");
  assert.equal(fourFromThree.border.color, "#ff0000");
  const two = interiorAppearanceUpdated(uniform, "border.sides", ["left", "top"]);
  assert.equal(two.border.mode, "sides");
  assert.deepEqual(two.border.sides, ["top", "left"], "sides are stored in side order");
  const four = interiorAppearanceUpdated(two, "border.sides", ["top", "right", "bottom", "left"]);
  assert.equal(four.border.mode, "uniform");
  assert.deepEqual(four.border.sides, ["top", "right", "bottom", "left"]);
  const last = interiorAppearanceUpdated(two, "border.sides", ["top"]);
  assert.equal(last.border.mode, "sides");
  assert.deepEqual(last.border.sides, ["top"]);
  const none = interiorAppearanceUpdated(last, "border.sides", []);
  assert.equal(none.border.mode, "sides", "the section remove button, not the multi-select, removes the border");
  assert.deepEqual(none.border.sides, []);
  assert.equal(none.border.width, 3);
  assert.equal(none.border.style, "dashed");
  assert.equal(none.border.color, "#ff0000");
  assert.equal(interiorAppearanceUpdated(uniform, "border.sides", "top").border.mode, "uniform");
});

test("values outside the limits are clamped instead of stored", () => {
  const start = appearance();
  assert.equal(interiorAppearanceUpdated(start, "opacity", 240).opacity, 100);
  assert.equal(interiorAppearanceUpdated(start, "opacity", -10).opacity, 0);
  assert.equal(interiorAppearanceUpdated(start, "radius", -4).radius.topLeft, 0);
  assert.equal(interiorAppearanceUpdated(start, "radius", 99_999).radius.topLeft, 9999);
  assert.equal(
    interiorAppearanceUpdated(start, "shadow.offsetX", 90_000).shadow?.offsetX,
    512,
    "the shadow offset respects its own ceiling",
  );
  assert.equal(interiorAppearanceUpdated(start, "border.width", 12.4).border.width, 12);
  assert.equal(interiorAppearanceUpdated(start, "opacity", Number.NaN).opacity, 100);
});

test("a selected node is found by its snapshot path and nowhere else", () => {
  const snapshot: InteriorSnapshot = {
    root: node("0", {
      tag: "body",
      children: [
        node("0/0", { children: [node("0/0/0", { tag: "h1" }), node("0/0/1", { tag: "p" })] }),
        node("0/1", { tag: "a" }),
      ],
    }),
    nodes: 5,
    depth: 3,
    bytes: 0,
    digest: "0123456789abcdef",
    truncated: false,
    truncation: [],
  };
  assert.equal(interiorSnapshotNodeOf(snapshot, "0/0/1")?.tag, "p");
  assert.equal(interiorSnapshotNodeOf(snapshot, "0")?.tag, "body");
  assert.equal(interiorSnapshotNodeOf(snapshot, "0/9"), null);
  assert.equal(interiorSnapshotNodeOf(snapshot, null), null);
  assert.equal(interiorSnapshotNodeOf(null, "0"), null);
});

test("request ids name the intent and stay under the protocol limit", () => {
  assert.equal(interiorAppearanceRequestIdOf("snapshot", 3), "appearance:snapshot:3");
  assert.equal(interiorAppearanceRequestIdOf("patch", 0), "appearance:patch:0");
  assert.ok(interiorAppearanceRequestIdOf("patch", 1_000_000).length <= 128);
});

test("the sections are a pure function of the appearance", () => {
  const sections = interiorAppearanceSectionsOf(appearance({ opacity: 30 }));
  const names = sections.flatMap((section) => section.fields.map((field) => field.name));
  assert.equal(new Set(names).size, names.length, "no field is listed twice");
  assert.equal(names.includes("opacity"), true);
  assert.deepEqual(
    sections.map((section) => section.id),
    [...INTERIOR_APPEARANCE_SECTION_IDS],
  );
});

test("a colour typed or reported in any common form becomes a six-digit hex", () => {
  assert.equal(interiorColorHexOf("#ABC"), "#aabbcc");
  assert.equal(interiorColorHexOf("0f172a"), "#0f172a");
  assert.equal(interiorColorHexOf("rgb(255, 0, 16)"), "#ff0010");
  assert.equal(interiorColorHexOf("rgba(17, 24, 39, 0.5)"), "#111827");
  assert.equal(interiorColorHexOf("tomato"), null);
});
