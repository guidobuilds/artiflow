import assert from "node:assert/strict";
import { test } from "node:test";

import type { InteriorNode, InteriorSnapshot } from "../packages/domain/src/interior-protocol.ts";
import {
  INTERIOR_PROPERTIES_ALIGNS,
  INTERIOR_PROPERTIES_DIRECTIONS,
  INTERIOR_PROPERTIES_JUSTIFIES,
  INTERIOR_PROPERTIES_MAX_PIXELS,
  INTERIOR_PROPERTIES_UNAVAILABLE,
  interiorLengthOf,
  interiorPropertiesCommitOf,
  interiorPropertiesDraftOf,
  interiorPropertiesEditableOf,
  interiorPropertiesMarkup,
  interiorPropertiesNodeOf,
  interiorPropertiesRefusalOf,
  interiorPropertiesViewOf,
} from "../apps/dashboard/src/canvas/interior-properties.ts";
import { INTERIOR_ELEMENT_PROPERTIES } from "../apps/dashboard/src/canvas/interior-selection.ts";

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

const node = (
  path: number[],
  overrides: Partial<Omit<InteriorNode, "id" | "children">> & { children?: InteriorNode[] } = {},
): InteriorNode => ({
  id: path.length === 0 ? "0" : `0/${path.join("/")}`,
  tag: "div",
  role: "row",
  box: { x: 0, y: 0, width: 100, height: 40 },
  text: "",
  styles: {},
  inline: "",
  children: [],
  ...overrides,
});

const row = node([1], {
  tag: "section",
  styles: { display: "flex", "flex-direction": "row", gap: "12px", "align-items": "center" },
  box: { x: 8, y: 8, width: 320, height: 120 },
  children: [
    node([1, 0], {
      tag: "p",
      role: "text",
      text: "Saldo total",
      styles: { "font-family": "Inter", "font-size": "14px" },
    }),
  ],
});

const snapshotOf = (root: InteriorNode): InteriorSnapshot => ({
  root,
  digest: "0123456789abcdef",
  nodes: 2,
  depth: 2,
  bytes: 256,
  truncated: false,
  truncation: [],
});

const view = (
  target: InteriorNode,
  draft = interiorPropertiesDraftOf(target),
  overrides: Record<string, unknown> = {},
) =>
  interiorPropertiesViewOf({
    node: target,
    draft,
    disabled: false,
    pending: false,
    notice: null,
    error: null,
    ...overrides,
  });

const markup = (target: InteriorNode, overrides: Record<string, unknown> = {}) => {
  const drafted = interiorPropertiesDraftOf(target);
  const handlers: { drafted: typeof drafted; patches: number } = { drafted, patches: 0 };
  const element = interiorPropertiesMarkup({
    view: view(target, drafted, overrides),
    exportView: { target: "selection", scale: 1, pending: false, notice: null, error: null },
    onDraft: () => undefined,
    onCommit: () => {
      handlers.patches += 1;
    },
    onDiscard: () => undefined,
    onExportTarget: () => undefined,
    onExportScale: () => undefined,
    onExport: () => undefined,
  }) as unknown as Element;
  return { element, handlers };
};

test("the panel finds the selected node inside the snapshot", () => {
  const snapshot = snapshotOf(row);
  assert.equal(interiorPropertiesNodeOf(snapshot, "0/1/0")?.tag, "p");
  assert.equal(interiorPropertiesNodeOf(snapshot, "0/1")?.tag, "section");
  assert.equal(interiorPropertiesNodeOf(snapshot, "0/9"), null);
  assert.equal(interiorPropertiesNodeOf(null, "0"), null);
});

test("the draft starts from the box and the styles the snapshot already has", () => {
  const draft = interiorPropertiesDraftOf(row);
  assert.equal(draft.width, "320");
  assert.equal(draft.height, "120");
  assert.equal(draft.direction, "row");
  assert.equal(draft.gap, "12");
  assert.equal(draft.align, "center");
  assert.equal(draft.justify, "");
  assert.equal(draft.paddingTop, "");
  assert.equal(draft.text, "");
});

test("text is editable only where the node carries text and no children", () => {
  assert.equal(interiorPropertiesEditableOf(row).text, false);
  assert.equal(interiorPropertiesEditableOf(row.children[0] as InteriorNode).text, true);
  assert.equal(interiorPropertiesEditableOf(node([2], { role: "graphic", tag: "svg" })).text, false);
  assert.equal(interiorPropertiesEditableOf(node([2], { role: "text" })).text, true);
});

test("layout fields belong to a flex container only", () => {
  assert.equal(interiorPropertiesEditableOf(row).layout, true);
  assert.equal(interiorPropertiesEditableOf(node([2], { styles: { display: "block" } })).layout, false);
  assert.equal(interiorPropertiesEditableOf(node([2], { styles: { display: "inline-flex" } })).layout, true);
});

test("a length is pixels with a bound, empty means unset and junk is refused", () => {
  assert.deepEqual(interiorLengthOf("120"), { status: "value", value: "120px" });
  assert.deepEqual(interiorLengthOf(" 120px "), { status: "value", value: "120px" });
  assert.deepEqual(interiorLengthOf("12.5"), { status: "value", value: "12.5px" });
  assert.deepEqual(interiorLengthOf(""), { status: "none" });
  assert.deepEqual(interiorLengthOf("  "), { status: "none" });
  assert.deepEqual(interiorLengthOf("auto"), { status: "invalid" });
  assert.deepEqual(interiorLengthOf("-4"), { status: "invalid" });
  assert.deepEqual(interiorLengthOf("12rem"), { status: "invalid" });
  assert.deepEqual(interiorLengthOf(String(INTERIOR_PROPERTIES_MAX_PIXELS + 1)), { status: "invalid" });
});

test("an untouched draft commits nothing", () => {
  assert.deepEqual(interiorPropertiesCommitOf(row, interiorPropertiesDraftOf(row)), { status: "none" });
});

test("a text change commits a text operation", () => {
  const paragraph = row.children[0] as InteriorNode;
  const draft = { ...interiorPropertiesDraftOf(paragraph), text: "Saldo hoy" };
  assert.deepEqual(interiorPropertiesCommitOf(paragraph, draft), {
    status: "patch",
    ops: [{ kind: "text", value: "Saldo hoy" }],
  });
});

test("a size change commits the inline styles the layout needs", () => {
  const draft = { ...interiorPropertiesDraftOf(row), width: "240", height: "" };
  assert.deepEqual(interiorPropertiesCommitOf(row, draft), {
    status: "patch",
    ops: [
      { kind: "inline-style", name: "width", value: "240px" },
      { kind: "inline-style", name: "height", value: null },
    ],
  });
});

test("a flex change commits direction, gap, alignment, justification and padding", () => {
  const draft = {
    ...interiorPropertiesDraftOf(row),
    direction: "column",
    gap: "8",
    align: "flex-end",
    justify: "space-between",
    paddingTop: "4",
    paddingLeft: "16",
  };
  assert.deepEqual(interiorPropertiesCommitOf(row, draft), {
    status: "patch",
    ops: [
      { kind: "inline-style", name: "gap", value: "8px" },
      { kind: "inline-style", name: "padding-top", value: "4px" },
      { kind: "inline-style", name: "padding-left", value: "16px" },
      { kind: "inline-style", name: "flex-direction", value: "column" },
      { kind: "inline-style", name: "align-items", value: "flex-end" },
      { kind: "inline-style", name: "justify-content", value: "space-between" },
    ],
  });
});

test("a non flex element refuses gap, alignment and justification but keeps padding", () => {
  const block = node([2], { styles: { display: "block" } });
  const draft = { ...interiorPropertiesDraftOf(block), gap: "8", paddingBottom: "6" };
  assert.deepEqual(interiorPropertiesCommitOf(block, draft), {
    status: "patch",
    ops: [{ kind: "inline-style", name: "padding-bottom", value: "6px" }],
  });
});

test("a length that is not a number of pixels stops the whole commit with a message naming the field", () => {
  const draft = { ...interiorPropertiesDraftOf(row), width: "wide" };
  assert.deepEqual(interiorPropertiesCommitOf(row, draft), {
    status: "invalid",
    message: "Width must be a non-negative number of pixels.",
  });
  const padding = { ...interiorPropertiesDraftOf(row), paddingLeft: "-2" };
  assert.deepEqual(interiorPropertiesCommitOf(row, padding), {
    status: "invalid",
    message: "Left padding must be a non-negative number of pixels.",
  });
});

test("a text longer than the bridge accepts is refused before it leaves the editor", () => {
  const paragraph = row.children[0] as InteriorNode;
  const draft = { ...interiorPropertiesDraftOf(paragraph), text: "x".repeat(2001) };
  const commit = interiorPropertiesCommitOf(paragraph, draft);
  assert.equal(commit.status, "invalid");
});

test("every refusal the bridge can report has a sentence for the panel", () => {
  assert.equal(interiorPropertiesRefusalOf(null), null);
  assert.match(String(interiorPropertiesRefusalOf("stale")), /reloaded/);
  assert.match(String(interiorPropertiesRefusalOf("missing-node")), /no longer/);
  assert.match(String(interiorPropertiesRefusalOf("invalid-edit")), /refused/);
  assert.match(String(interiorPropertiesRefusalOf("unsupported")), /could not be changed/);
});

test("the panel renders its own section with a text area, size and layout fields", () => {
  const paragraph = row.children[0] as InteriorNode;
  const { element } = markup(paragraph);
  assert.equal(element.type, "section");
  assert.equal(element.props["aria-label"], INTERIOR_ELEMENT_PROPERTIES);
  assert.equal(element.props["data-interior-inspector"], "properties");
  assert.equal(element.props["data-interior-node"], "0/1/0");
  const fields = collect(element, (entry) => entry.type === "input").map((entry) => entry.props["aria-label"]);
  assert.deepEqual(fields, ["Width", "Height", "Top padding", "Right padding", "Bottom padding", "Left padding"]);
  assert.equal(collect(element, (entry) => entry.type === "textarea").length, 1);
  assert.equal(collect(element, (entry) => entry.type === "select").length, 0);
  assert.equal(
    collect(element, (entry) => entry.type === "p").some((entry) =>
      /From the artboard|not a flex container/.test(childrenOf(entry).join("")),
    ),
    false,
    "the panel carries no technical explanation paragraphs",
  );
});

test("the element text field commits on Enter and leaves Shift+Enter for a line break", () => {
  const paragraph = row.children[0] as InteriorNode;
  const { element, handlers } = markup(paragraph);
  const [textarea] = collect(element, (entry) => entry.props["aria-label"] === "Element text");
  assert.ok(textarea, "the panel exposes the element text field");
  const prevented: number[] = [];
  const onKeyDown = (textarea as Element).props.onKeyDown as (event: {
    key: string;
    shiftKey?: boolean;
    preventDefault: () => void;
  }) => void;
  const key = (overrides: { key: string; shiftKey?: boolean }) =>
    onKeyDown({
      ...overrides,
      preventDefault: () => prevented.push(1),
    });
  key({ key: "a" });
  assert.equal(handlers.patches, 0, "typing does not commit on every keystroke");
  key({ key: "Enter", shiftKey: true });
  assert.equal(handlers.patches, 0, "Shift+Enter is a line break inside the field");
  key({ key: "Enter" });
  assert.equal(handlers.patches, 1, "Enter commits the text the person typed");
  assert.equal(prevented.length, 1, "the commit keeps the newline out of the field");
  const blur = (textarea as Element).props.onBlur as () => void;
  assert.equal(typeof blur, "function", "leaving the field also commits");
  blur();
  assert.equal(handlers.patches, 2, "blurring the field commits too");
});

test("the size field commits on Enter too, so a typed value does not wait for a blur", () => {
  const { element, handlers } = markup(row);
  const width = collect(element, (entry) => entry.props["aria-label"] === "Width")[0];
  assert.ok(width);
  const onKeyDown = (width as Element).props.onKeyDown as (event: {
    key: string;
    shiftKey: boolean;
    preventDefault: () => void;
  }) => void;
  onKeyDown({ key: "Enter", shiftKey: false, preventDefault: () => undefined });
  assert.equal(handlers.patches, 1);
});

test("the panel offers a direction, alignment and justification select for a flex container", () => {
  const { element } = markup(row);
  const selects = collect(element, (entry) => entry.type === "select");
  assert.deepEqual(
    selects.map((entry) => entry.props["aria-label"]),
    ["Direction", "Align items", "Justify content"],
  );
  assert.equal(selects[0]?.props.value, "row");
  const directions = collect(selects[0], (entry) => entry.type === "option").map((entry) => entry.props.value);
  assert.deepEqual(directions, [...INTERIOR_PROPERTIES_DIRECTIONS]);
  const aligns = collect(selects[1], (entry) => entry.type === "option").map((entry) => entry.props.value);
  assert.deepEqual(aligns, [...INTERIOR_PROPERTIES_ALIGNS]);
  const justifies = collect(selects[2], (entry) => entry.type === "option").map((entry) => entry.props.value);
  assert.deepEqual(justifies, [...INTERIOR_PROPERTIES_JUSTIFIES]);
  assert.equal(collect(element, (entry) => entry.type === "textarea").length, 0);
});

test("the panel shows the pending state and the error, and leaves closing to the inspector", () => {
  const pending = markup(row, { pending: true }).element;
  assert.equal(
    collect(pending, (entry) => entry.type === "p").some((entry) =>
      childrenOf(entry).includes("Applying to the artboard…"),
    ),
    true,
  );
  const failed = markup(row, { error: "The artboard refused that edit." }).element;
  const errors = collect(failed, (entry) => entry.props.role === "alert");
  assert.equal(errors.length, 1);
  assert.deepEqual(childrenOf(errors[0] as Element), ["The artboard refused that edit."]);
  const close = collect(failed, (entry) => entry.props["aria-label"] === "Close element properties");
  assert.equal(close.length, 0, "the section has no close of its own; the inspector closes it");
});

test("the panel disables every field while the editor is read only", () => {
  const { element } = markup(row, { disabled: true });
  const inputs = collect(element, (entry) => entry.type === "input" || entry.type === "select");
  assert.ok(inputs.length > 0);
  for (const field of inputs) assert.equal(field.props.disabled, true);
});

test("the empty state belongs to the panel copy the canvas shows without a node", () => {
  assert.equal(INTERIOR_PROPERTIES_UNAVAILABLE, "Select an element inside the artboard to edit its properties.");
});
