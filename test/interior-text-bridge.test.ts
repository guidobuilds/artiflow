import assert from "node:assert/strict";
import { test } from "node:test";

import { INTERIOR_CHANNEL, INTERIOR_VERSION } from "../packages/domain/src/html/interior-protocol.ts";
import {
  INTERIOR_TEXT_COMMANDS,
  INTERIOR_TEXT_MAX_TEXT,
  interiorTextFormatOf,
  type InteriorTextFormat,
  type InteriorTextState,
} from "../packages/domain/src/html/interior-text.ts";
import { interiorBridgeBody } from "../packages/domain/src/bridge/interior-bridge.ts";
import { createFakeFrame, runBridge, type FakeFrame, type FakeSpec } from "./helpers/interior-dom.ts";

const nonce = "nonce-text";
const body = interiorBridgeBody({ nonce });

const fixture: FakeSpec = {
  tag: "html",
  rect: { left: 0, top: 0, width: 800, height: 600 },
  children: [
    {
      tag: "body",
      rect: { left: 0, top: 0, width: 800, height: 600 },
      children: [
        { tag: "h1", attrs: { id: "title" }, text: "Saldo total", rect: { left: 0, top: 0, width: 300, height: 40 } },
        { tag: "p", attrs: { id: "copy" }, text: "Cobrá hoy", rect: { left: 0, top: 40, width: 300, height: 40 } },
        {
          tag: "div",
          attrs: { id: "row" },
          rect: { left: 0, top: 80, width: 300, height: 40 },
          children: [
            { tag: "li", attrs: { id: "item" }, text: "Uno", rect: { left: 0, top: 80, width: 120, height: 20 } },
            { tag: "svg", attrs: { id: "mark" }, rect: { left: 0, top: 100, width: 40, height: 20 } },
          ],
        },
      ],
    },
  ],
};

const frameWith = (): FakeFrame => {
  const frame = createFakeFrame(fixture);
  runBridge(body, frame);
  frame.posted.length = 0;
  return frame;
};

const envelope = (message: Record<string, unknown>) => ({
  channel: INTERIOR_CHANNEL,
  version: INTERIOR_VERSION,
  nonce,
  ...message,
});

const start = (frame: FakeFrame, id = "0/0/0", requestId = "edit:1"): unknown[] => {
  frame.posted.length = 0;
  frame.send(envelope({ type: "artboard:edit-text:start", requestId, id }));
  return frame.posted;
};

const format = (frame: FakeFrame, value: unknown, requestId = "format:1"): Record<string, unknown> => {
  frame.posted.length = 0;
  frame.send(envelope({ type: "artboard:format", requestId, format: value }));
  const result = frame.posted.find((message) => (message as { type?: string }).type === "artboard:format:result");
  return (result as Record<string, unknown> | undefined) ?? {};
};

const stateOf = (prompted: unknown[]): InteriorTextState => {
  const message = prompted.find((entry) => (entry as { type?: string }).type === "artboard:edit-text:state");
  assert.notEqual(message, undefined, "the bridge posts an editing state");
  return (message as { state: InteriorTextState }).state;
};

const postedOf = (frame: FakeFrame, index = 0): Record<string, unknown> =>
  JSON.parse(JSON.stringify(frame.posted[index] ?? null)) as Record<string, unknown>;

const textCommandsOf = (frame: FakeFrame): { name: string; value: unknown }[] =>
  frame.execCalls.filter((call) => call.name !== INTERIOR_TEXT_COMMANDS.styleWithCss);

test("editing waits for the channel flag and then makes the picked text node editable", () => {
  const frame = frameWith();
  const node = frame.elementAt("title");
  assert.equal(node.contentEditable, "inherit");
  const prompted = start(frame);
  assert.equal(node.contentEditable, "true");
  assert.equal(node.focused, true);
  assert.equal(frame.window.focused, true);
  assert.equal(frame.execCalls[0]?.name, INTERIOR_TEXT_COMMANDS.styleWithCss);
  assert.equal(frame.execCalls[0]?.value, "false");
  assert.equal(frame.selection.rangeCount, 1);
  const state = stateOf(prompted);
  assert.equal(state.editing, true);
  assert.equal(state.id, "0/0/0");
  assert.equal(state.tag, "h1");
  assert.equal(state.block, "h1");
  assert.equal(state.text, "Saldo total");
  assert.deepEqual(state.range, { start: 0, end: "Saldo total".length });
  assert.deepEqual(state.marks, []);
});

test("the editing flag only opens for nodes the text whitelist allows", () => {
  const frame = frameWith();
  frame.posted.length = 0;
  frame.send(envelope({ type: "artboard:edit-text:start", requestId: "edit:1", id: "0/0/2/1" }));
  assert.deepEqual(frame.posted, [envelope({ type: "artboard:error", requestId: "edit:1", reason: "unsupported" })]);
  assert.equal(frame.elementAt("mark").contentEditable, "inherit");
  frame.posted.length = 0;
  frame.send(envelope({ type: "artboard:edit-text:start", requestId: "edit:2", id: "0/0/9" }));
  assert.equal(postedOf(frame).type, "artboard:error");
  frame.posted.length = 0;
  frame.send(envelope({ type: "artboard:edit-text:start", requestId: "edit:3", id: "0" }));
  assert.equal(postedOf(frame).reason, "unsupported");
});

test("a command from another source or with another nonce never touches the iframe document", () => {
  const frame = frameWith();
  frame.sendFrom({}, envelope({ type: "artboard:edit-text:start", requestId: "edit:1", id: "0/0/0" }));
  frame.send({ ...envelope({ type: "artboard:edit-text:start", requestId: "edit:1", id: "0/0/0" }), nonce: "other" });
  assert.deepEqual(frame.posted, []);
  assert.equal(frame.elementAt("title").contentEditable, "inherit");
});

test("formatting travels as an editing command over the selected range", () => {
  const frame = frameWith();
  start(frame);
  frame.execCalls.length = 0;
  assert.equal(format(frame, { kind: "mark", mark: "bold", on: true }).outcome, "applied");
  assert.deepEqual(textCommandsOf(frame), [{ name: INTERIOR_TEXT_COMMANDS.bold, value: null }]);
  frame.execCalls.length = 0;
  frame.setCommandState(INTERIOR_TEXT_COMMANDS.bold, true);
  assert.equal(format(frame, { kind: "mark", mark: "bold", on: true }).outcome, "applied");
  assert.deepEqual(textCommandsOf(frame), []);
  assert.equal(format(frame, { kind: "mark", mark: "bold", on: false }).outcome, "applied");
  assert.deepEqual(textCommandsOf(frame), [{ name: INTERIOR_TEXT_COMMANDS.bold, value: null }]);
  frame.execCalls.length = 0;
  assert.equal(format(frame, { kind: "align", align: "center" }).outcome, "applied");
  assert.deepEqual(textCommandsOf(frame), [{ name: INTERIOR_TEXT_COMMANDS.center, value: null }]);
  frame.execCalls.length = 0;
  assert.equal(format(frame, { kind: "block", block: "h2" }).outcome, "applied");
  assert.deepEqual(textCommandsOf(frame), [{ name: INTERIOR_TEXT_COMMANDS.block, value: "h2" }]);
  frame.execCalls.length = 0;
  assert.equal(format(frame, { kind: "list", list: "ol" }).outcome, "applied");
  assert.deepEqual(textCommandsOf(frame), [{ name: INTERIOR_TEXT_COMMANDS.numbers, value: null }]);
  frame.execCalls.length = 0;
  frame.setCommandState(INTERIOR_TEXT_COMMANDS.bullets, true);
  assert.equal(format(frame, { kind: "list", list: null }).outcome, "applied");
  assert.deepEqual(textCommandsOf(frame), [{ name: INTERIOR_TEXT_COMMANDS.bullets, value: null }]);
});

test("the command table the bridge executes is the one the domain publishes", () => {
  const frame = frameWith();
  start(frame);
  const cases: { format: InteriorTextFormat; name: string; value: unknown }[] = [
    { format: { kind: "mark", mark: "italic", on: true }, name: INTERIOR_TEXT_COMMANDS.italic, value: null },
    { format: { kind: "mark", mark: "underline", on: true }, name: INTERIOR_TEXT_COMMANDS.underline, value: null },
    { format: { kind: "mark", mark: "strike", on: true }, name: INTERIOR_TEXT_COMMANDS.strike, value: null },
    { format: { kind: "color", color: "#3355ff" }, name: INTERIOR_TEXT_COMMANDS.color, value: "#3355ff" },
    {
      format: { kind: "link", href: "https://artiflow.dev" },
      name: INTERIOR_TEXT_COMMANDS.link,
      value: "https://artiflow.dev",
    },
    { format: { kind: "link", href: "" }, name: INTERIOR_TEXT_COMMANDS.unlink, value: null },
    { format: { kind: "list", list: "ul" }, name: INTERIOR_TEXT_COMMANDS.bullets, value: null },
    { format: { kind: "align", align: "left" }, name: INTERIOR_TEXT_COMMANDS.left, value: null },
    { format: { kind: "align", align: "right" }, name: INTERIOR_TEXT_COMMANDS.right, value: null },
    { format: { kind: "align", align: "justify" }, name: INTERIOR_TEXT_COMMANDS.justify, value: null },
  ];
  for (const entry of cases) {
    frame.execCalls.length = 0;
    assert.equal(format(frame, entry.format).outcome, "applied", JSON.stringify(entry.format));
    assert.deepEqual(textCommandsOf(frame), [{ name: entry.name, value: entry.value }], JSON.stringify(entry.format));
  }
});

test("a kept short colour hex reaches the command normalised", () => {
  const frame = frameWith();
  start(frame);
  frame.execCalls.length = 0;
  assert.equal(format(frame, { kind: "color", color: "#ABC" }).outcome, "applied");
  assert.deepEqual(textCommandsOf(frame), [{ name: INTERIOR_TEXT_COMMANDS.color, value: "#aabbcc" }]);
});

test("the bridge applies its own whitelist before any command reaches the edit", () => {
  const frame = frameWith();
  start(frame);
  frame.execCalls.length = 0;
  for (const value of [
    { kind: "color", color: "red" },
    { kind: "link", href: "javascript:alert(1)" },
    { kind: "block", block: "script" },
    { kind: "mark", mark: "blink", on: true },
    { kind: "align", align: "middle" },
    { kind: "align", align: "left", extra: "x" },
    { kind: "list", list: "dl" },
    { kind: "block" },
    null,
    "bold",
  ]) {
    assert.equal(format(frame, value).outcome, "unsupported", JSON.stringify(value));
  }
  assert.deepEqual(textCommandsOf(frame), []);
});

test("a selection outside the edited node never formats anything", () => {
  const frame = frameWith();
  start(frame);
  frame.execCalls.length = 0;
  frame.select(frame.elementAt("mark"), 0, 0);
  assert.equal(format(frame, { kind: "mark", mark: "bold", on: true }).outcome, "no-selection");
  assert.deepEqual(textCommandsOf(frame), []);
  frame.selection.removeAllRanges();
  assert.equal(format(frame, { kind: "mark", mark: "bold", on: true }).outcome, "no-selection");
  assert.deepEqual(textCommandsOf(frame), []);
});

test("formatting before the node is in edit mode wears the not-editing outcome", () => {
  const frame = frameWith();
  frame.execCalls.length = 0;
  assert.equal(format(frame, { kind: "mark", mark: "bold", on: true }).outcome, "not-editing");
  assert.deepEqual(textCommandsOf(frame), []);
});

test("typing reports the node text without writing the outline anywhere", () => {
  const frame = frameWith();
  start(frame);
  const node = frame.elementAt("title");
  frame.posted.length = 0;
  node.emit("input", {});
  const report = frame.posted.find((message) => (message as { type?: string }).type === "artboard:set-text");
  assert.notEqual(report, undefined);
  assert.equal((report as { id: string }).id, "0/0/0");
  assert.equal((report as { text: string }).text, "Saldo total");
  assert.equal(stateOf(frame.posted).text, "Saldo total");
  assert.equal(frame.elementAt("title").contentEditable, "true");
});

test("the reported text stays bounded", () => {
  const long = "x".repeat(INTERIOR_TEXT_MAX_TEXT + 120);
  const wide = createFakeFrame({
    tag: "html",
    children: [{ tag: "body", children: [{ tag: "p", attrs: { id: "copy" }, text: long }] }],
  });
  runBridge(body, wide);
  wide.posted.length = 0;
  wide.send(envelope({ type: "artboard:edit-text:start", requestId: "edit:1", id: "0/0/0" }));
  const state = stateOf(wide.posted);
  assert.equal(state.text.length, INTERIOR_TEXT_MAX_TEXT);
  assert.deepEqual(state.range, { start: 0, end: INTERIOR_TEXT_MAX_TEXT });
});

test("Enter keeps the line behaviour of the edited tag", () => {
  const frame = frameWith();
  start(frame);
  frame.execCalls.length = 0;
  frame.elementAt("title").emit("keydown", { key: "Enter", preventDefault: () => {} });
  assert.deepEqual(textCommandsOf(frame), [{ name: INTERIOR_TEXT_COMMANDS.lineBreak, value: null }]);
  frame.execCalls.length = 0;
  frame.send(envelope({ type: "artboard:edit-text:stop", requestId: "edit:2" }));
  start(frame, "0/0/2/0", "edit:3");
  frame.execCalls.length = 0;
  frame.elementAt("item").emit("keydown", { key: "Enter", preventDefault: () => {} });
  assert.deepEqual(textCommandsOf(frame), [{ name: INTERIOR_TEXT_COMMANDS.paragraph, value: null }]);
});

test("Escape leaves edit mode, clears the flag and drops the listeners", () => {
  const frame = frameWith();
  start(frame);
  const node = frame.elementAt("title");
  frame.posted.length = 0;
  let prevented = false;
  node.emit("keydown", {
    key: "Escape",
    preventDefault: () => {
      prevented = true;
    },
  });
  assert.equal(prevented, true);
  assert.equal(node.contentEditable, "inherit");
  assert.equal(node.blurred, true);
  assert.equal(frame.selection.rangeCount, 0);
  const state = stateOf(frame.posted);
  assert.equal(state.editing, false);
  assert.equal(state.id, "0/0/0");
  assert.equal(state.text, "Saldo total");
  frame.posted.length = 0;
  frame.execCalls.length = 0;
  node.emit("keydown", { key: "Enter", preventDefault: () => {} });
  node.emit("input", {});
  assert.deepEqual(frame.posted, []);
  assert.deepEqual(textCommandsOf(frame), []);
});

test("a press outside the edited element ends the edit and says why", () => {
  const frame = frameWith();
  start(frame);
  frame.posted.length = 0;
  frame.emitDocument("pointerdown", { target: frame.elementAt("title") });
  assert.deepEqual(frame.posted, [], "a press inside the edited element keeps editing");
  frame.emitDocument("pointerdown", { target: frame.elementAt("copy") });
  assert.equal(frame.elementAt("title").contentEditable, "inherit");
  assert.equal(frame.elementAt("title").blurred, true);
  const message = frame.posted.find((entry) => (entry as { type?: string }).type === "artboard:edit-text:state");
  assert.equal((message as { endedBy?: string } | undefined)?.endedBy, "outside");
  assert.equal(stateOf(frame.posted).editing, false);
  frame.posted.length = 0;
  start(frame);
  frame.posted.length = 0;
  frame.elementAt("title").emit("keydown", { key: "Escape", preventDefault: () => {} });
  const escaped = frame.posted.find((entry) => (entry as { type?: string }).type === "artboard:edit-text:state");
  assert.equal((escaped as { endedBy?: string } | undefined)?.endedBy, "escape");
});

test("the stop flag ends the edit and a later start opens the new node", () => {
  const frame = frameWith();
  start(frame);
  frame.posted.length = 0;
  frame.send(envelope({ type: "artboard:edit-text:stop", requestId: "edit:2" }));
  assert.equal(frame.elementAt("title").contentEditable, "inherit");
  assert.equal(stateOf(frame.posted).editing, false);
  start(frame, "0/0/1", "edit:3");
  assert.equal(frame.elementAt("copy").contentEditable, "true");
});

test("selection changes inside the node refresh the tool state, outside they stay quiet", () => {
  const frame = frameWith();
  start(frame);
  frame.posted.length = 0;
  frame.setCommandState(INTERIOR_TEXT_COMMANDS.bold, true);
  frame.setCommandState(INTERIOR_TEXT_COMMANDS.center, true);
  frame.setCommandState(INTERIOR_TEXT_COMMANDS.numbers, true);
  frame.setCommandValue(INTERIOR_TEXT_COMMANDS.color, "#123456");
  frame.setCommandValue(INTERIOR_TEXT_COMMANDS.link, "https://artiflow.dev");
  frame.emitDocument("selectionchange");
  const state = stateOf(frame.posted);
  assert.deepEqual(state.marks, ["bold"]);
  assert.equal(state.align, "center");
  assert.equal(state.list, "ol");
  assert.equal(state.color, "#123456");
  assert.equal(state.href, "https://artiflow.dev");
  frame.posted.length = 0;
  frame.select(frame.elementAt("mark"), 0, 0);
  frame.emitDocument("selectionchange");
  assert.deepEqual(frame.posted, []);
});

test("a colour the browser reports as rgb keeps the applied hex in the tool state", () => {
  const frame = frameWith();
  start(frame);
  frame.setCommandValue(INTERIOR_TEXT_COMMANDS.color, "rgb(17, 17, 17)");
  frame.setCommandValue(INTERIOR_TEXT_COMMANDS.link, "javascript:alert(1)");
  frame.execCalls.length = 0;
  assert.equal(format(frame, { kind: "color", color: "#ff0000" }).outcome, "applied");
  assert.equal(format(frame, { kind: "link", href: "https://artiflow.dev" }).outcome, "applied");
  const state = stateOf(frame.posted);
  assert.equal(state.color, "#ff0000");
  assert.equal(state.href, "https://artiflow.dev");
  frame.posted.length = 0;
  assert.equal(format(frame, { kind: "link", href: "" }).outcome, "applied");
  assert.equal(stateOf(frame.posted).href, "");
});

test("the domain normaliser and the bridge agree on the formats they keep", () => {
  const kept = [
    { kind: "block", block: "h1" },
    { kind: "mark", mark: "strike", on: false },
    { kind: "color", color: "#abc" },
    { kind: "link", href: "mailto:hola@artiflow.dev" },
    { kind: "list", list: null },
    { kind: "align", align: "justify" },
  ];
  const frame = frameWith();
  start(frame);
  for (const value of kept) {
    assert.notEqual(interiorTextFormatOf(value), null, JSON.stringify(value));
    assert.equal(format(frame, value).outcome, "applied", JSON.stringify(value));
  }
});

test("the text state reports the edited markup whole, or marks it omitted when it is too large", () => {
  const frame = frameWith();
  const node = frame.elementAt("title");
  assert.notEqual(node, null);
  if (node === null) return;
  node.innerHTML = '<strong class="brand">Hola</strong>';
  start(frame, "0/0/0", "edit:1");
  const small = postedOf(frame, frame.posted.length - 1).state as { html: string; htmlOmitted: boolean };
  assert.equal(small.html, '<strong class="brand">Hola</strong>', "the markup travels whole");
  assert.equal(small.htmlOmitted, false);

  node.innerHTML = "<p>x</p>".repeat(4000);
  frame.posted.length = 0;
  frame.send(envelope({ type: "artboard:edit-text:stop", requestId: "edit:1" }));
  const large = postedOf(frame, frame.posted.length - 1).state as { html: string; htmlOmitted: boolean };
  assert.equal(large.html, "", "an oversized markup is not sliced into something that looks complete");
  assert.equal(large.htmlOmitted, true, "the state says the markup was left out");
});

const darkOnLight: FakeSpec = {
  tag: "html",
  children: [
    {
      tag: "body",
      styles: { "background-color": "#ffffff", color: "#1f2328" },
      children: [{ tag: "p", attrs: { id: "copy" }, text: "Cobrá hoy" }],
    },
  ],
};

const textFrame = (spec: FakeSpec): FakeFrame => {
  const frame = createFakeFrame(spec);
  runBridge(body, frame);
  frame.posted.length = 0;
  return frame;
};

const snapshotOf = (frame: FakeFrame, requestId: string): Record<string, unknown> => {
  frame.posted.length = 0;
  frame.send(envelope({ type: "artboard:snapshot", requestId }));
  const message = frame.posted.find((entry) => (entry as { type?: string }).type === "artboard:snapshot:result");
  return (message as { snapshot: Record<string, unknown> } | undefined)?.snapshot ?? {};
};

const nodeIn = (node: Record<string, unknown>, id: string): Record<string, unknown> | null => {
  if (node.id === id) return node;
  const children = (node.children as Record<string, unknown>[] | undefined) ?? [];
  for (const child of children) {
    const found = nodeIn(child, id);
    if (found !== null) return found;
  }
  return null;
};

test("a text without a colour of its own shows the colour it inherits from its container", () => {
  const frame = textFrame(darkOnLight);
  const state = stateOf(start(frame, "0/0/0"));
  assert.equal(state.color, "#1f2328", "the field shows what the reader sees, not a default");
  assert.equal(frame.elementAt("copy").getAttribute("style"), null, "reading the colour writes nothing");
});

test("light text over a dark container shows the colour the container sets", () => {
  const frame = textFrame({
    tag: "html",
    children: [
      {
        tag: "body",
        styles: { "background-color": "#111820", color: "rgb(244, 246, 248)" },
        children: [{ tag: "p", attrs: { id: "copy" }, text: "Cobrá hoy" }],
      },
    ],
  });
  assert.equal(stateOf(start(frame, "0/0/0")).color, "#f4f6f8", "a computed rgb colour reaches the field as hex");
});

test("a text with its own colour shows that colour and not the inherited one", () => {
  const frame = textFrame({
    tag: "html",
    children: [
      {
        tag: "body",
        styles: { "background-color": "#ffffff", color: "#1f2328" },
        children: [{ tag: "p", attrs: { id: "copy" }, styles: { color: "#3355ff" }, text: "Cobrá hoy" }],
      },
    ],
  });
  assert.equal(stateOf(start(frame, "0/0/0")).color, "#3355ff");
});

test("a caret inside a coloured span shows the colour of that span", () => {
  const frame = textFrame({
    tag: "html",
    children: [
      {
        tag: "body",
        styles: { color: "#1f2328" },
        children: [
          {
            tag: "p",
            attrs: { id: "copy" },
            text: "Cobrá ",
            children: [{ tag: "span", attrs: { id: "heat" }, styles: { color: "#b3261e" }, text: "hoy" }],
          },
        ],
      },
    ],
  });
  assert.equal(stateOf(start(frame, "0/0/0")).color, "#1f2328");
  frame.posted.length = 0;
  frame.select(frame.elementAt("heat"), 0, 0);
  frame.emitDocument("selectionchange");
  assert.equal(stateOf(frame.posted).color, "#b3261e", "the deepest colour under the caret wins");
});

test("opening and closing the edit writes no colour and leaves the style untouched", () => {
  const frame = textFrame(darkOnLight);
  const node = frame.elementAt("copy");
  const before = snapshotOf(frame, "snap:0").digest;
  start(frame, "0/0/0");
  frame.posted.length = 0;
  frame.execCalls.length = 0;
  frame.send(envelope({ type: "artboard:edit-text:stop", requestId: "edit:2" }));
  assert.deepEqual(textCommandsOf(frame), [], "no colour command runs when nothing was assigned");
  assert.equal(node.getAttribute("style"), null, "no inline colour is materialised on the element");
  assert.equal(node.contentEditable, "inherit");
  assert.equal(stateOf(frame.posted).color, "#1f2328", "the closed state still reports the colour on screen");
  assert.equal(snapshotOf(frame, "snap:1").digest, before, "the whole edit left the document identity alone");
});

test("assigning a colour keeps it as the own colour of the text", () => {
  const frame = textFrame(darkOnLight);
  start(frame, "0/0/0");
  frame.execCalls.length = 0;
  assert.equal(format(frame, { kind: "color", color: "#ff0000" }).outcome, "applied");
  assert.deepEqual(textCommandsOf(frame), [{ name: INTERIOR_TEXT_COMMANDS.color, value: "#ff0000" }]);
  assert.equal(stateOf(frame.posted).color, "#ff0000", "the assigned colour replaces the inherited one");
  frame.posted.length = 0;
  frame.send(envelope({ type: "artboard:edit-text:stop", requestId: "edit:2" }));
  assert.equal(stateOf(frame.posted).color, "#ff0000", "the assigned colour survives the end of the edit");
});

test("the snapshot carries the resolved colour and reading it never moves the identity digest", () => {
  const frame = textFrame(darkOnLight);
  const first = snapshotOf(frame, "snap:1");
  const second = snapshotOf(frame, "snap:2");
  assert.equal(first.digest, second.digest, "a snapshot never changes the digest of the anchors");
  const node = nodeIn(first.root as Record<string, unknown>, "0/0/0");
  assert.notEqual(node, null);
  assert.equal((node?.styles as Record<string, string> | undefined)?.color, "#1f2328");
});
