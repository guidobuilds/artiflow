import assert from "node:assert/strict";
import { test } from "node:test";

import {
  INTERIOR_CHANNEL,
  INTERIOR_VERSION,
  encodeInteriorCommand,
  interiorReplyIsValid,
  interiorTextStateIsValid,
  parseInteriorMessage,
} from "../packages/domain/src/html/interior-protocol.ts";
import {
  INTERIOR_TEXT_BLOCKS,
  INTERIOR_TEXT_COMMANDS,
  INTERIOR_TEXT_CONTROL_IDS,
  INTERIOR_TEXT_DEFAULT_COLOR,
  INTERIOR_TEXT_MAX_HREF,
  INTERIOR_TEXT_MAX_TEXT,
  INTERIOR_TEXT_TOOLBAR,
  interiorTextBlockOf,
  interiorTextColorOf,
  interiorTextControlStateOf,
  interiorTextEmptyStateOf,
  interiorTextEnterOf,
  interiorTextFormatIsValid,
  interiorTextFormatOf,
  interiorTextFormatOfControl,
  interiorTextHrefOf,
  interiorTextRangeOf,
  interiorTextTagIsEditable,
  type InteriorTextControlId,
  type InteriorTextState,
  type InteriorTextState as TextState,
} from "../packages/domain/src/html/interior-text.ts";

const nonce = "nonce-text-dsl";

const envelope = (message: Record<string, unknown>) => ({
  channel: INTERIOR_CHANNEL,
  version: INTERIOR_VERSION,
  nonce,
  ...message,
});

const stateOf = (overrides: Partial<InteriorTextState> = {}): InteriorTextState => ({
  ...interiorTextEmptyStateOf("0/1", "p"),
  text: "Hola",
  range: { start: 0, end: 4 },
  ...overrides,
});

const toolStateOf = (overrides: Partial<TextState> = {}): TextState => ({
  ...interiorTextEmptyStateOf("0/1", "p"),
  text: "Hola",
  range: { start: 0, end: 4 },
  ...overrides,
});

test("a colour is kept only as a six digit hex and short hex grows to six", () => {
  assert.equal(interiorTextColorOf("#AbC"), "#aabbcc");
  assert.equal(interiorTextColorOf(" #3355ff "), "#3355ff");
  assert.equal(interiorTextColorOf("#abcd"), null);
  assert.equal(interiorTextColorOf("red"), null);
  assert.equal(interiorTextColorOf("rgb(1,2,3)"), null);
  assert.equal(interiorTextColorOf(7), null);
});

test("a link survives only with a scheme the artboard may follow", () => {
  assert.equal(interiorTextHrefOf("https://artiflow.dev/a?b=1"), "https://artiflow.dev/a?b=1");
  assert.equal(interiorTextHrefOf("  mailto:hola@artiflow.dev "), "mailto:hola@artiflow.dev");
  assert.equal(interiorTextHrefOf("/library"), "/library");
  assert.equal(interiorTextHrefOf("docs/page"), "docs/page");
  assert.equal(interiorTextHrefOf("   "), "");
  assert.equal(interiorTextHrefOf("javascript:alert(1)"), null);
  assert.equal(interiorTextHrefOf("JAVASCRIPT:alert(1)"), null);
  assert.equal(interiorTextHrefOf("data:text/html,<b>x</b>"), null);
  assert.equal(interiorTextHrefOf("https://artiflow.dev/a b"), null);
  assert.equal(interiorTextHrefOf(`https://artiflow.dev/${"a".repeat(INTERIOR_TEXT_MAX_HREF)}`), null);
  assert.equal(interiorTextHrefOf(1), null);
});

test("the text range is clamped inside the node text", () => {
  assert.deepEqual(interiorTextRangeOf(2, 5, 10), { start: 2, end: 5 });
  assert.deepEqual(interiorTextRangeOf(5, 2, 10), { start: 2, end: 5 });
  assert.deepEqual(interiorTextRangeOf(-4, 400, 10), { start: 0, end: 10 });
  assert.deepEqual(interiorTextRangeOf(Number.NaN, 3.9, 10), { start: 0, end: 3 });
  assert.deepEqual(interiorTextRangeOf(1, 2, 0), { start: 0, end: 0 });
});

test("the block of a tag is the heading it names, or the paragraph it behaves like", () => {
  assert.equal(interiorTextBlockOf("h1"), "h1");
  assert.equal(interiorTextBlockOf("H3"), "h3");
  assert.equal(interiorTextBlockOf("p"), "p");
  assert.equal(interiorTextBlockOf("h4"), null);
  assert.equal(interiorTextBlockOf("li"), null);
});

test("only whitelisted tags enter text editing", () => {
  assert.equal(interiorTextTagIsEditable("p"), true);
  assert.equal(interiorTextTagIsEditable("H2"), true);
  assert.equal(interiorTextTagIsEditable("li"), true);
  assert.equal(interiorTextTagIsEditable("svg"), false);
  assert.equal(interiorTextTagIsEditable("iframe"), false);
  assert.equal(interiorTextTagIsEditable("html"), false);
});

test("Enter breaks the line except inside a list, where it starts an item", () => {
  assert.equal(interiorTextEnterOf("p"), "line-break");
  assert.equal(interiorTextEnterOf("h2"), "line-break");
  assert.equal(interiorTextEnterOf("li"), "paragraph");
  assert.equal(interiorTextEnterOf("ul"), "paragraph");
  assert.equal(interiorTextEnterOf(null), "line-break");
});

test("every control of the floating toolbar maps to a format the bridge accepts", () => {
  assert.deepEqual(
    INTERIOR_TEXT_TOOLBAR.map((control) => control.id),
    [...INTERIOR_TEXT_CONTROL_IDS],
  );
  const style = INTERIOR_TEXT_TOOLBAR[0];
  assert.deepEqual(
    style?.options?.map((option) => option.value),
    [...INTERIOR_TEXT_BLOCKS],
  );
  for (const control of INTERIOR_TEXT_TOOLBAR) {
    assert.ok(control.label.length > 0);
    const state = toolStateOf();
    const value =
      control.kind === "select"
        ? "h2"
        : control.kind === "color"
          ? "#3355ff"
          : control.kind === "url"
            ? "https://artiflow.dev"
            : "";
    const format = interiorTextFormatOfControl(control.id, value, state);
    assert.notEqual(format, null, control.id);
    assert.equal(interiorTextFormatIsValid(format), true, control.id);
  }
});

test("pressing a toggle asks for the opposite of the state it shows", () => {
  const state = toolStateOf({ marks: ["bold"], align: "center", list: "ul", href: "https://artiflow.dev" });
  const pressed = (id: InteriorTextControlId) => interiorTextControlStateOf(id, state);
  assert.deepEqual(pressed("bold"), { pressed: true, value: "" });
  assert.deepEqual(pressed("italic"), { pressed: false, value: "" });
  assert.deepEqual(pressed("align-center"), { pressed: true, value: "" });
  assert.deepEqual(pressed("bullets"), { pressed: true, value: "" });
  assert.deepEqual(pressed("numbers"), { pressed: false, value: "" });
  assert.deepEqual(pressed("link"), { pressed: true, value: "https://artiflow.dev" });
  assert.deepEqual(pressed("style"), { pressed: false, value: "p" });
  assert.deepEqual(interiorTextFormatOfControl("bold", "", state), { kind: "mark", mark: "bold", on: false });
  assert.deepEqual(interiorTextFormatOfControl("italic", "", state), { kind: "mark", mark: "italic", on: true });
  assert.deepEqual(interiorTextFormatOfControl("bullets", "", state), { kind: "list", list: null });
  assert.deepEqual(interiorTextFormatOfControl("numbers", "", state), { kind: "list", list: "ol" });
});

test("a control refuses a value the whitelist does not carry", () => {
  const state = toolStateOf();
  assert.equal(interiorTextFormatOfControl("style", "h9", state), null);
  assert.equal(interiorTextFormatOfControl("style", "", state), null);
  assert.equal(interiorTextFormatOfControl("color", "chocolate", state), null);
  assert.equal(interiorTextFormatOfControl("link", "javascript:alert(1)", state), null);
  assert.equal(interiorTextFormatOfControl("link", "", state)?.kind, "link");
});

test("a format keeps only its own fields and its own values", () => {
  assert.deepEqual(interiorTextFormatOf({ kind: "block", block: "h2" }), { kind: "block", block: "h2" });
  assert.deepEqual(interiorTextFormatOf({ kind: "color", color: "#ABC" }), { kind: "color", color: "#aabbcc" });
  assert.deepEqual(interiorTextFormatOf({ kind: "link", href: " https://artiflow.dev " }), {
    kind: "link",
    href: "https://artiflow.dev",
  });
  assert.deepEqual(interiorTextFormatOf({ kind: "list", list: null }), { kind: "list", list: null });
  assert.equal(interiorTextFormatOf({ kind: "block", block: "h2", extra: 1 }), null);
  assert.equal(interiorTextFormatOf({ kind: "mark", mark: "bold" }), null);
  assert.equal(interiorTextFormatOf({ kind: "mark", mark: "bold", on: "yes" }), null);
  assert.equal(interiorTextFormatOf({ kind: "list", list: "dl" }), null);
  assert.equal(interiorTextFormatOf({ kind: "align", align: "middle" }), null);
  assert.equal(interiorTextFormatOf({ kind: "unknown" }), null);
  assert.equal(interiorTextFormatOf(null), null);
  assert.equal(interiorTextFormatIsValid("bold"), false);
});

test("the domain publishes the command names the bridge executes", () => {
  assert.deepEqual(
    Object.values(INTERIOR_TEXT_COMMANDS).sort(),
    [
      "bold",
      "createLink",
      "foreColor",
      "formatBlock",
      "insertLineBreak",
      "insertOrderedList",
      "insertParagraph",
      "insertUnorderedList",
      "italic",
      "justifyCenter",
      "justifyFull",
      "justifyLeft",
      "justifyRight",
      "strikeThrough",
      "styleWithCSS",
      "underline",
      "unlink",
    ].sort(),
  );
});

test("the editing commands carry only the shape the bridge reads", () => {
  const context = { nonce };
  const start = encodeInteriorCommand({ type: "artboard:edit-text:start", requestId: "edit:1", id: "0/1/2" }, nonce);
  assert.equal(parseInteriorMessage(start, context).ok, true);
  const stop = encodeInteriorCommand({ type: "artboard:edit-text:stop", requestId: "edit:2" }, nonce);
  assert.equal(parseInteriorMessage(stop, context).ok, true);
  const format = encodeInteriorCommand(
    { type: "artboard:format", requestId: "format:1", format: { kind: "mark", mark: "bold", on: true } },
    nonce,
  );
  assert.equal(parseInteriorMessage(format, context).ok, true);
  for (const rejected of [
    envelope({ type: "artboard:edit-text:start", requestId: "edit:1", id: "hero" }),
    envelope({ type: "artboard:edit-text:start", requestId: "edit:1", id: "0/1", extra: true }),
    envelope({ type: "artboard:edit-text:start", requestId: "edit:1" }),
    envelope({ type: "artboard:edit-text:stop", requestId: "edit:1", id: "0/1" }),
    envelope({ type: "artboard:format", requestId: "format:1", format: { kind: "align", align: "middle" } }),
    envelope({ type: "artboard:format", requestId: "format:1" }),
    envelope({
      type: "artboard:format",
      requestId: "format:1",
      id: "0/1",
      format: { kind: "align", align: "left" },
    }),
  ]) {
    assert.equal(parseInteriorMessage(rejected, context).ok, false, JSON.stringify(rejected));
  }
});

test("an editing state reply is accepted only with canonical values and a bounded range", () => {
  assert.equal(interiorTextStateIsValid(stateOf()), true);
  assert.equal(interiorTextStateIsValid(stateOf({ block: "h2", marks: ["bold", "strike"], list: "ol" })), true);
  assert.equal(interiorTextStateIsValid(stateOf({ editing: false, id: null })), true);
  for (const rejected of [
    stateOf({ text: "x".repeat(INTERIOR_TEXT_MAX_TEXT + 1) }),
    stateOf({ range: { start: 0, end: 40 } }),
    stateOf({ range: { start: 3, end: 1 } }),
    stateOf({ color: "#abc" }),
    stateOf({ color: "red" }),
    stateOf({ href: "javascript:alert(1)" }),
    stateOf({ marks: ["bold", "bold"] }),
    stateOf({ marks: ["blink"] as unknown as TextState["marks"] }),
    stateOf({ list: "dl" as unknown as TextState["list"] }),
    stateOf({ block: "h9" as unknown as TextState["block"] }),
    stateOf({ align: "middle" as unknown as TextState["align"] }),
    stateOf({ tag: "" }),
    stateOf({ tag: "p".repeat(64) }),
    stateOf({ id: "hero" }),
    { ...stateOf(), extra: true },
  ]) {
    assert.equal(interiorTextStateIsValid(rejected), false, JSON.stringify(rejected));
  }
  assert.equal(interiorTextStateIsValid(null), false);
  assert.equal(interiorTextStateIsValid({ ...stateOf(), editing: "yes" }), false);
});

test("the new replies are gated by the same reply validator", () => {
  const state = stateOf();
  assert.equal(interiorReplyIsValid(envelope({ type: "artboard:edit-text:state", requestId: "edit:1", state })), true);
  assert.equal(
    interiorReplyIsValid(envelope({ type: "artboard:set-text", requestId: "edit:1", id: "0/1", text: "Hola" })),
    true,
  );
  assert.equal(
    interiorReplyIsValid(envelope({ type: "artboard:format:result", requestId: "format:1", outcome: "applied" })),
    true,
  );
  assert.equal(
    interiorReplyIsValid(envelope({ type: "artboard:format:result", requestId: "format:1", outcome: "no-selection" })),
    true,
  );
  assert.equal(
    interiorReplyIsValid(envelope({ type: "artboard:format:result", requestId: "format:1", outcome: "fine" })),
    false,
  );
  assert.equal(
    interiorReplyIsValid(envelope({ type: "artboard:set-text", requestId: "edit:1", id: "hero", text: "Hola" })),
    false,
  );
  assert.equal(
    interiorReplyIsValid(
      envelope({
        type: "artboard:set-text",
        requestId: "edit:1",
        id: "0/1",
        text: "x".repeat(INTERIOR_TEXT_MAX_TEXT + 1),
      }),
    ),
    false,
  );
  assert.equal(
    interiorReplyIsValid(envelope({ type: "artboard:edit-text:state", requestId: "edit:1", state: { editing: true } })),
    false,
  );
  assert.equal(interiorReplyIsValid(envelope({ type: "artboard:ready", requestId: "edit:1" })), true);
});

test("an empty editing state opens on the default colour with no marks", () => {
  const state = interiorTextEmptyStateOf("0/1", "h2");
  assert.equal(state.editing, true);
  assert.equal(state.block, "h2");
  assert.equal(state.color, INTERIOR_TEXT_DEFAULT_COLOR);
  assert.equal(state.href, "");
  assert.deepEqual(state.marks, []);
  assert.deepEqual(state.range, { start: 0, end: 0 });
  assert.equal(interiorTextEmptyStateOf(null, "svg").block, null);
});
