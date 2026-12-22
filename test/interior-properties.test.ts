import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";

import type { InteriorNode, InteriorSnapshot } from "../packages/domain/src/html/interior-protocol.ts";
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
  type InteriorPropertiesSelectInput,
} from "../apps/dashboard/src/canvas/interior-properties.ts";
import { INTERIOR_ELEMENT_PROPERTIES } from "../apps/dashboard/src/canvas/interior-selection.ts";
import { EMPTY_TYPEAHEAD, navEntriesOf, typeaheadStep } from "../apps/dashboard/src/components/ui/select-model.ts";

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
  const handlers: { drafted: typeof drafted; patches: number; selects: InteriorPropertiesSelectInput[] } = {
    drafted,
    patches: 0,
    selects: [],
  };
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
    renderSelect: (input) => {
      handlers.selects.push(input);
      return createElement("div", {
        key: input.name,
        "data-interior-select": input.name,
        "aria-label": input.label,
        value: input.value,
        disabled: input.disabled,
        onChange: input.onChange,
      });
    },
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
  const { element, handlers } = markup(row);
  assert.equal(collect(element, (entry) => entry.type === "select").length, 0);
  assert.deepEqual(
    handlers.selects.map((entry) => entry.label),
    ["Direction", "Align items", "Justify content"],
  );
  assert.deepEqual(
    handlers.selects.map((entry) => entry.name),
    ["direction", "align", "justify"],
  );
  assert.equal(handlers.selects[0]?.value, "row");
  assert.deepEqual([...INTERIOR_PROPERTIES_DIRECTIONS], ["row", "column", "row-reverse", "column-reverse"]);
  const fromArtboard = { value: "", label: "From artboard", separated: true, muted: true };
  assert.deepEqual(handlers.selects[0]?.options[0], { value: "row", label: "row" });
  assert.equal(
    handlers.selects[0]?.options.some((entry) => entry.value === ""),
    false,
    "direction has no From artboard option",
  );
  for (const select of handlers.selects.slice(1)) assert.deepEqual(select.options[0], fromArtboard);
  assert.deepEqual(
    handlers.selects[0]?.options.map((entry) => entry.value),
    [...INTERIOR_PROPERTIES_DIRECTIONS],
  );
  assert.deepEqual(
    handlers.selects[1]?.options.map((entry) => entry.value),
    [...INTERIOR_PROPERTIES_ALIGNS],
  );
  assert.deepEqual(
    handlers.selects[2]?.options.map((entry) => entry.value),
    [...INTERIOR_PROPERTIES_JUSTIFIES],
  );
  assert.equal(collect(element, (entry) => entry.type === "textarea").length, 0);
});

test("normal and empty alignment values select From artboard while unmatched values use a muted placeholder", () => {
  const normalNode = node([3], {
    styles: { display: "flex", "align-items": "normal", "justify-content": "normal" },
  });
  const { handlers } = markup(normalNode);
  const align = handlers.selects.find((entry) => entry.name === "align");
  const justify = handlers.selects.find((entry) => entry.name === "justify");
  assert.ok(align && justify);
  assert.equal(align.value, "");
  assert.equal(align.placeholder, undefined);
  assert.equal(justify.value, "");
  assert.equal(justify.placeholder, undefined);
  assert.deepEqual(
    align.options.find((entry) => entry.value === align.value),
    { value: "", label: "From artboard", separated: true, muted: true },
  );
  assert.equal(interiorPropertiesDraftOf(normalNode).align, "normal", "opening does not rewrite the stored draft");
  assert.deepEqual(interiorPropertiesCommitOf(normalNode, interiorPropertiesDraftOf(normalNode)), { status: "none" });
  const normalCommit = interiorPropertiesCommitOf(normalNode, {
    ...interiorPropertiesDraftOf(normalNode),
    width: "150",
  });
  assert.deepEqual(normalCommit, {
    status: "patch",
    ops: [{ kind: "inline-style", name: "width", value: "150px" }],
  });

  const emptyNode = node([4], { styles: { display: "flex", "align-items": "", "justify-content": "" } });
  const empty = markup(emptyNode);
  assert.equal(empty.handlers.selects.find((entry) => entry.name === "align")?.value, "");
  assert.equal(empty.handlers.selects.find((entry) => entry.name === "align")?.placeholder, undefined);
  assert.equal(empty.handlers.selects.find((entry) => entry.name === "justify")?.value, "");
  assert.equal(empty.handlers.selects.find((entry) => entry.name === "justify")?.placeholder, undefined);

  const unmatchedNode = node([5], {
    styles: { display: "flex", "align-items": "start", "justify-content": "baseline" },
  });
  const unmatched = markup(unmatchedNode);
  const start = unmatched.handlers.selects.find((entry) => entry.name === "align");
  const baseline = unmatched.handlers.selects.find((entry) => entry.name === "justify");
  assert.ok(start && baseline);
  assert.equal(start.value, "start");
  assert.equal(start.placeholder, "start");
  assert.equal(baseline.value, "baseline");
  assert.equal(baseline.placeholder, "baseline");
  assert.deepEqual(interiorPropertiesCommitOf(unmatchedNode, interiorPropertiesDraftOf(unmatchedNode)), {
    status: "none",
  });
  const unmatchedCommit = interiorPropertiesCommitOf(unmatchedNode, {
    ...interiorPropertiesDraftOf(unmatchedNode),
    height: "60",
  });
  assert.deepEqual(unmatchedCommit, {
    status: "patch",
    ops: [{ kind: "inline-style", name: "height", value: "60px" }],
  });
});

test("a direction without a From artboard option never uses the From artboard placeholder", () => {
  const normalDirection = node([6], { styles: { display: "flex", "flex-direction": "normal" } });
  const normal = markup(normalDirection).handlers.selects.find((entry) => entry.name === "direction");
  assert.ok(normal);
  assert.equal(normal.value, "normal");
  assert.equal(normal.placeholder, "normal");
  assert.equal(
    normal.options.some((option) => option.label === "From artboard"),
    false,
  );
  const emptyDirection = node([7], { styles: { display: "flex", "flex-direction": "" } });
  const empty = markup(emptyDirection).handlers.selects.find((entry) => entry.name === "direction");
  assert.ok(empty);
  assert.equal(empty.value, "");
  assert.equal(empty.placeholder, "");
});

test("typing space-e in Justify content reaches space-evenly from space-between and from no active row", () => {
  const justify = markup(row).handlers.selects.find((entry) => entry.name === "justify");
  assert.ok(justify);
  const entries = navEntriesOf(justify.options);
  const run = (starting: string | null) => {
    let state = EMPTY_TYPEAHEAD;
    let activeKey = starting;
    let at = 1000;
    for (const key of "space-e") {
      const next = typeaheadStep(entries, state, key, at, activeKey);
      state = next.state;
      activeKey = next.activeKey;
      at += 40;
    }
    return { state, activeKey };
  };
  for (const starting of ["space-between", null] as const) {
    const result = run(starting);
    assert.equal(result.state.buffer, "space-e");
    assert.equal(result.activeKey, "space-evenly", String(starting));
  }
});

test("choosing a layout value drafts it before committing so the commit sees the new value", () => {
  const calls: string[] = [];
  let select: InteriorPropertiesSelectInput | null = null;
  interiorPropertiesMarkup({
    view: view(row),
    exportView: { target: "selection", scale: 1, pending: false, notice: null, error: null },
    onDraft: (patch) => calls.push(`draft:${JSON.stringify(patch)}`),
    onCommit: () => calls.push("commit"),
    onDiscard: () => undefined,
    onExportTarget: () => undefined,
    onExportScale: () => undefined,
    onExport: () => undefined,
    renderSelect: (input) => {
      if (input.name === "direction") select = input;
      return createElement("div", { key: input.name });
    },
  });
  assert.ok(select, "the direction select is rendered");
  (select as unknown as InteriorPropertiesSelectInput).onChange("column");
  assert.deepEqual(calls, ['draft:{"direction":"column"}', "commit"]);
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
  const { element, handlers } = markup(row, { disabled: true });
  const inputs = collect(element, (entry) => entry.type === "input" || entry.type === "select");
  assert.ok(inputs.length > 0);
  for (const field of inputs) assert.equal(field.props.disabled, true);
  assert.ok(handlers.selects.length > 0);
  for (const select of handlers.selects) assert.equal(select.disabled, true);
});

test("the empty state belongs to the panel copy the canvas shows without a node", () => {
  assert.equal(INTERIOR_PROPERTIES_UNAVAILABLE, "Select an element inside the artboard to edit its properties.");
});
