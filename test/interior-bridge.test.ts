import assert from "node:assert/strict";
import { test } from "node:test";

import {
  INTERIOR_CHANNEL,
  INTERIOR_VERSION,
  interiorBoxOf,
  interiorNodeBytesOf,
  interiorPathIdOf,
  interiorRoleOf,
  interiorStylesOf,
  interiorTextOf,
  interiorSnapshotIsValid,
  type InteriorNode,
} from "../packages/domain/src/html/interior-protocol.ts";
import { interiorBridgeBody, interiorBridgeScript } from "../packages/domain/src/bridge/interior-bridge.ts";
import { DEFAULT_FAKE_RECT, createFakeFrame, runBridge, type FakeSpec } from "./helpers/interior-dom.ts";

const nonce = "nonce-bridge";
const body = interiorBridgeBody({ nonce });

const fixture: FakeSpec = {
  tag: "html",
  rect: { left: 0, top: 0, width: 800, height: 600 },
  children: [
    {
      tag: "body",
      rect: { left: 0, top: 0, width: 800, height: 600 },
      children: [
        {
          tag: "header",
          styles: { display: "flex", "flex-direction": "row", gap: "12px" },
          rect: { left: 0, top: 0, width: 800, height: 60 },
          children: [{ tag: "h1", text: "Dashboard\toperativo", rect: { left: 8, top: 8, width: 200, height: 32 } }],
        },
        {
          tag: "main",
          styles: { display: "flex", "flex-direction": "column" },
          rect: { left: 0, top: 60, width: 800, height: 540 },
          children: [
            {
              tag: "div",
              styles: { display: "flex", "flex-direction": "row" },
              attrs: { style: "padding: 24px 16px" },
              rect: { left: 10, top: 70, width: 400, height: 200 },
              children: [
                { tag: "p", text: "  saldo   total  ", rect: { left: 20, top: 80, width: 200, height: 40 } },
                {
                  tag: "button",
                  styles: { display: "inline-block", cursor: "pointer" },
                  text: "Pagar",
                  rect: { left: 20, top: 130, width: 80, height: 30 },
                },
                {
                  tag: "svg",
                  rect: { left: 20, top: 170, width: 40, height: 20 },
                  children: [{ tag: "path", rect: { left: 22, top: 172, width: 36, height: 16 } }],
                },
              ],
            },
          ],
        },
        { tag: "a", attrs: { href: "/docs" }, text: "Docs", rect: { left: 500, top: 8, width: 40, height: 16 } },
      ],
    },
  ],
};

const textContentOf = (spec: FakeSpec): string =>
  `${spec.text ?? ""}${(spec.children ?? []).map((child) => textContentOf(child)).join("")}`;

const expectedNaming = (spec: FakeSpec): InteriorNode["naming"] => {
  const own = (spec.text ?? "").replace(/\s+/g, " ").trim();
  return own === "" ? undefined : { text: own, hasText: true };
};

const expectedNode = (spec: FakeSpec, path: number[] = [], limit = 400): InteriorNode => {
  const naming = expectedNaming(spec);
  return {
    id: interiorPathIdOf(path),
    tag: spec.tag.toLowerCase(),
    role: interiorRoleOf({
      tag: spec.tag.toLowerCase(),
      display: spec.styles?.display,
      flexDirection: spec.styles?.["flex-direction"],
      declaredRole: spec.attrs?.role,
      href: spec.attrs?.href ?? null,
      hasElementChildren: (spec.children ?? []).length > 0,
    }),
    box: interiorBoxOf({ ...DEFAULT_FAKE_RECT, ...spec.rect }),
    text: interiorTextOf(textContentOf(spec), limit),
    styles: interiorStylesOf((property) => spec.styles?.[property]),
    inline: spec.attrs?.style ?? "",
    children: (spec.children ?? []).map((child, index) => expectedNode(child, [...path, index], limit)),
    ...(naming === undefined ? {} : { naming }),
  };
};

const frameWithBridge = () => {
  const frame = createFakeFrame(fixture);
  runBridge(body, frame);
  return frame;
};

const envelope = (message: Record<string, unknown>) => ({
  channel: INTERIOR_CHANNEL,
  version: INTERIOR_VERSION,
  nonce,
  ...message,
});

const repliesOf = (frame: ReturnType<typeof createFakeFrame>, type: string): Record<string, unknown>[] =>
  frame.posted.filter((message): message is Record<string, unknown> => {
    return typeof message === "object" && message !== null && (message as Record<string, unknown>).type === type;
  });

test("the bridge announces itself on the shared channel before anyone asks", () => {
  const frame = frameWithBridge();
  const ready = repliesOf(frame, "artboard:ready");
  assert.equal(ready.length, 1);
  assert.equal(ready[0]?.channel, INTERIOR_CHANNEL);
  assert.equal(ready[0]?.version, INTERIOR_VERSION);
  assert.equal(ready[0]?.nonce, nonce);
});

test("a snapshot request returns the tree the domain protocol describes", () => {
  const frame = frameWithBridge();
  frame.send(envelope({ type: "artboard:snapshot", requestId: "r1" }));
  const results = repliesOf(frame, "artboard:snapshot:result");
  assert.equal(results.length, 1);
  assert.equal(results[0]?.requestId, "r1");
  const snapshot = results[0]?.snapshot as Record<string, unknown>;
  assert.equal(interiorSnapshotIsValid(snapshot), true);
  assert.deepEqual(snapshot.root, expectedNode(fixture));
  assert.equal(snapshot.truncated, false);
  assert.deepEqual(snapshot.truncation, []);
});

test("the snapshot counts nodes, depth and bytes on the wire", () => {
  const frame = frameWithBridge();
  frame.send(envelope({ type: "artboard:snapshot", requestId: "r1" }));
  const snapshot = repliesOf(frame, "artboard:snapshot:result")[0]?.snapshot as Record<string, unknown>;
  assert.equal(snapshot.nodes, 11);
  assert.equal(snapshot.depth, 6);
  const own = (node: InteriorNode): number =>
    interiorNodeBytesOf({
      id: node.id,
      tag: node.tag,
      role: node.role,
      box: node.box,
      text: node.text,
      styles: node.styles,
      inline: node.inline,
      ...(node.naming === undefined ? {} : { naming: node.naming }),
    });
  const total = (node: InteriorNode): number => own(node) + node.children.reduce((sum, child) => sum + total(child), 0);
  assert.equal(snapshot.bytes, total(expectedNode(fixture)));
  assert.ok((snapshot.bytes as number) > 0);
});

test("a computed border width rounded by device pixels resolves and never reports the fraction", () => {
  const frame = createFakeFrame({
    tag: "html",
    styles: { "border-width": "2.77778px", "border-style": "solid", "border-color": "rgb(0, 0, 0)" },
    children: [],
  });
  frame.window.devicePixelRatio = 1.8;
  runBridge(body, frame);
  frame.send(envelope({ type: "artboard:snapshot", requestId: "r1" }));
  const snapshot = repliesOf(frame, "artboard:snapshot:result")[0]?.snapshot as Record<string, unknown>;
  assert.equal(interiorSnapshotIsValid(snapshot), true);
  const styles = (snapshot.root as InteriorNode).styles;
  assert.equal(styles["border-width"], "3px");
  assert.equal(snapshot.devicePixelRatio, 1.8);
});

test("an inline border width override stays exactly as written", () => {
  const frame = createFakeFrame({
    tag: "html",
    styles: { "border-width": "2.77778px", "border-style": "solid", "border-color": "rgb(0, 0, 0)" },
    attrs: { style: "border-width: 2.77778px" },
    children: [],
  });
  frame.window.devicePixelRatio = 1.8;
  runBridge(body, frame);
  frame.send(envelope({ type: "artboard:snapshot", requestId: "r1" }));
  const snapshot = repliesOf(frame, "artboard:snapshot:result")[0]?.snapshot as Record<string, unknown>;
  const styles = (snapshot.root as InteriorNode).styles;
  assert.equal(styles["border-width"], "2.77778px");
});

test("a long box-shadow computed value is omitted from the snapshot instead of invalidating it", () => {
  const long = Array.from({ length: 40 }, (_, index) => `0px ${index}px 2px #000000`).join(", ");
  const frame = createFakeFrame({
    tag: "html",
    styles: { "box-shadow": long, "font-weight": "700", "text-align": "center" },
    children: [],
  });
  runBridge(body, frame);
  frame.send(envelope({ type: "artboard:snapshot", requestId: "r1" }));
  const snapshot = repliesOf(frame, "artboard:snapshot:result")[0]?.snapshot as Record<string, unknown>;
  assert.equal(interiorSnapshotIsValid(snapshot), true);
  const styles = (snapshot.root as InteriorNode).styles;
  assert.ok(styles["box-shadow"] === undefined || styles["box-shadow"].length <= 512);
  assert.equal(styles["font-weight"], "700");
  assert.equal(styles["text-align"], "center");
});

test("a hit test names the topmost element and its ancestor chain", () => {
  const frame = frameWithBridge();
  frame.send(envelope({ type: "artboard:hit-test", requestId: "h1", x: 30, y: 140 }));
  const results = repliesOf(frame, "artboard:hit-test:result");
  assert.equal(results.length, 1);
  assert.deepEqual(results[0]?.hit, {
    id: "0/0/1/0/1",
    ancestors: ["0", "0/0", "0/0/1", "0/0/1/0"],
    tag: "button",
    box: { x: 20, y: 130, width: 80, height: 30 },
  });
});

test("a hit test over a nested leaf walks all the way down", () => {
  const frame = frameWithBridge();
  frame.send(envelope({ type: "artboard:hit-test", requestId: "h2", x: 30, y: 20 }));
  const hit = repliesOf(frame, "artboard:hit-test:result")[0]?.hit as Record<string, unknown>;
  assert.equal(hit.id, "0/0/0/0");
  assert.deepEqual(hit.ancestors, ["0", "0/0", "0/0/0"]);
  assert.equal(hit.tag, "h1");
});

test("a hit test outside every box reports nothing instead of inventing a node", () => {
  const frame = frameWithBridge();
  frame.send(envelope({ type: "artboard:hit-test", requestId: "h3", x: 5000, y: 5000 }));
  const results = repliesOf(frame, "artboard:hit-test:result");
  assert.equal(results.length, 1);
  assert.equal(results[0]?.hit, null);
});

test("requests from a foreign source, nonce, channel or without correlation id are ignored", () => {
  const frame = frameWithBridge();
  frame.sendFrom({ id: "sibling" }, envelope({ type: "artboard:snapshot", requestId: "r1" }));
  frame.send(envelope({ type: "artboard:snapshot", requestId: "r2", nonce: "other" }));
  frame.send({ ...envelope({ type: "artboard:snapshot", requestId: "r3" }), channel: "other" });
  frame.send({ ...envelope({ type: "artboard:snapshot", requestId: "r4" }), version: 99 });
  frame.send(envelope({ type: "artboard:snapshot" }));
  assert.equal(repliesOf(frame, "artboard:snapshot:result").length, 0);
  assert.equal(repliesOf(frame, "artboard:error").length, 0);
});

test("a request can lower the depth budget and the snapshot says it truncated", () => {
  const frame = frameWithBridge();
  frame.send(envelope({ type: "artboard:snapshot", requestId: "r1", limits: { maxDepth: 2 } }));
  const snapshot = repliesOf(frame, "artboard:snapshot:result")[0]?.snapshot as Record<string, unknown>;
  assert.equal(snapshot.truncated, true);
  assert.deepEqual(snapshot.truncation, ["depth"]);
  assert.equal(snapshot.depth, 2);
  assert.deepEqual((snapshot.root as InteriorNode).children[0]?.children, []);
});

test("a request can lower the node budget and the snapshot stops with a flag", () => {
  const frame = frameWithBridge();
  frame.send(envelope({ type: "artboard:snapshot", requestId: "r1", limits: { maxNodes: 3 } }));
  const snapshot = repliesOf(frame, "artboard:snapshot:result")[0]?.snapshot as Record<string, unknown>;
  assert.equal(snapshot.nodes, 3);
  assert.deepEqual(snapshot.truncation, ["nodes"]);
  assert.equal(snapshot.truncated, true);
});

test("a byte budget nobody can satisfy becomes an explicit too-large error", () => {
  const frame = frameWithBridge();
  frame.send(envelope({ type: "artboard:snapshot", requestId: "r1", limits: { maxBytes: 1 } }));
  assert.equal(repliesOf(frame, "artboard:snapshot:result").length, 0);
  assert.deepEqual(repliesOf(frame, "artboard:error")[0]?.reason, "too-large");
  assert.equal(repliesOf(frame, "artboard:error")[0]?.requestId, "r1");
});

test("the injected script reads markup but never re-renders it and never asks for same-origin", () => {
  const script = interiorBridgeScript({ nonce });
  assert.match(script, /<script data-artiflow-interior="artiflow-comments" data-nonce="nonce-bridge">/);
  assert.match(script, /<\/script>$/);
  assert.doesNotMatch(script, /innerHTML\s*=(?!=)/);
  assert.doesNotMatch(script, /outerHTML/);
  assert.doesNotMatch(script, /document\.write/);
  assert.doesNotMatch(script, /allow-same-origin/);
  assert.doesNotMatch(script, /insertAdjacentHTML/);
  assert.doesNotMatch(script, /eval\(/);
});

test("injected literals cannot close the surrounding script tag", () => {
  const script = interiorBridgeScript({ nonce: "</script><img src=x onerror=alert(1)>" });
  assert.equal(script.includes("</script><img"), false);
  assert.match(script, /data-nonce="&lt;\/script&gt;/);
});

test("the script keeps one DOM read per node and no hidden timers", () => {
  const script = interiorBridgeScript({ nonce });
  assert.doesNotMatch(script, /setTimeout/);
  assert.doesNotMatch(script, /setInterval/);
  assert.doesNotMatch(script, /requestAnimationFrame/);
  assert.match(script, /addEventListener\("message"/);
});

const digestOfSnapshot = (frame: ReturnType<typeof createFakeFrame>, requestId: string): string => {
  frame.send(envelope({ type: "artboard:snapshot", requestId }));
  const results = repliesOf(frame, "artboard:snapshot:result");
  const last = results.at(-1)?.snapshot;
  return last === undefined ? "" : String((last as Record<string, unknown>).digest ?? "");
};

const patchOf = (nodeId: string, digest: string, ops: unknown[]) =>
  envelope({ type: "artboard:patch", requestId: "p1", nodeId, digest, ops: ops as never });

test("a snapshot carries the digest of the document it describes", () => {
  const frame = frameWithBridge();
  frame.send(envelope({ type: "artboard:snapshot", requestId: "r1" }));
  const snapshot = repliesOf(frame, "artboard:snapshot:result")[0]?.snapshot as Record<string, unknown>;
  assert.match(String(snapshot.digest), /^[0-9a-f]{16}$/);
  assert.equal(interiorSnapshotIsValid(snapshot), true);
});

test("a patch applies an inline style to the node it names and reports the new digest", () => {
  const frame = frameWithBridge();
  const digest = digestOfSnapshot(frame, "r1");
  frame.send(patchOf("0/0/1/0/0", digest, [{ kind: "inline-style", name: "font-size", value: "20px" }]));
  const results = repliesOf(frame, "artboard:patch:result");
  assert.equal(results.length, 1);
  assert.equal(results[0]?.nodeId, "0/0/1/0/0");
  assert.equal(results[0]?.changed, true);
  assert.match(String(results[0]?.digest), /^[0-9a-f]{16}$/);
  assert.notEqual(results[0]?.digest, digest);
  const paragraph = frame.root.children[0]?.children[1]?.children[0]?.children[0];
  assert.equal(paragraph?.getAttribute("style"), "font-size: 20px");
  const next = digestOfSnapshot(frame, "r2");
  assert.equal(next, results[0]?.digest);
});

test("a patch merges into the style the node already had instead of replacing it", () => {
  const frame = frameWithBridge();
  const digest = digestOfSnapshot(frame, "r1");
  frame.send(patchOf("0/0/1/0", digest, [{ kind: "inline-style", name: "gap", value: "16px" }]));
  assert.equal(
    frame.root.children[0]?.children[1]?.children[0]?.getAttribute("style"),
    "padding: 24px 16px; gap: 16px",
  );
});

test("a patch with a stale digest is refused and leaves the document untouched", () => {
  const frame = frameWithBridge();
  const before = frame.root.children[0]?.children[1]?.children[0]?.getAttribute("style");
  frame.send(patchOf("0/0/1/0", "0000000000000000", [{ kind: "inline-style", name: "gap", value: "16px" }]));
  assert.deepEqual(repliesOf(frame, "artboard:error")[0]?.reason, "stale");
  assert.equal(repliesOf(frame, "artboard:patch:result").length, 0);
  assert.equal(frame.root.children[0]?.children[1]?.children[0]?.getAttribute("style"), before);
});

test("a patch for a node the document no longer has reports missing-node", () => {
  const frame = frameWithBridge();
  const digest = digestOfSnapshot(frame, "r1");
  frame.send(patchOf("0/7/7", digest, [{ kind: "inline-style", name: "gap", value: "4px" }]));
  assert.deepEqual(repliesOf(frame, "artboard:error")[0]?.reason, "missing-node");
});

test("a patch with a property outside the whitelist or a hostile value never reaches the document", () => {
  const frame = frameWithBridge();
  const digest = digestOfSnapshot(frame, "r1");
  frame.send(patchOf("0/0/1/0", digest, [{ kind: "inline-style", name: "position", value: "fixed" }]));
  frame.send(patchOf("0/0/1/0", digest, [{ kind: "inline-style", name: "color", value: "red; } body { color: blue" }]));
  frame.send(patchOf("0/0/1/0", digest, [{ kind: "text", value: "x".repeat(2001) }]));
  const reasons = repliesOf(frame, "artboard:error").map((message) => message.reason);
  assert.deepEqual(reasons, ["invalid-edit", "invalid-edit", "invalid-edit"]);
  assert.equal(repliesOf(frame, "artboard:patch:result").length, 0);
  assert.equal(frame.root.children[0]?.children[1]?.children[0]?.getAttribute("style"), "padding: 24px 16px");
});

test("a text patch replaces the text and the next snapshot shows it", () => {
  const frame = frameWithBridge();
  const digest = digestOfSnapshot(frame, "r1");
  frame.send(patchOf("0/0/0/0", digest, [{ kind: "text", value: "Panel" }]));
  const result = repliesOf(frame, "artboard:patch:result")[0];
  assert.equal(result?.changed, true);
  frame.send(envelope({ type: "artboard:snapshot", requestId: "r2" }));
  const snapshot = repliesOf(frame, "artboard:snapshot:result")[1]?.snapshot as Record<string, unknown>;
  const root = snapshot.root as InteriorNode;
  assert.equal(root.children[0]?.children[0]?.children[0]?.text, "Panel");
  assert.equal(snapshot.digest, result?.digest);
});

test("applying the same patch twice reports no change the second time", () => {
  const frame = frameWithBridge();
  const first = digestOfSnapshot(frame, "r1");
  frame.send(patchOf("0/0/1/0", first, [{ kind: "inline-style", name: "gap", value: "16px" }]));
  const applied = String(repliesOf(frame, "artboard:patch:result")[0]?.digest);
  frame.send(patchOf("0/0/1/0", applied, [{ kind: "inline-style", name: "gap", value: "16px" }]));
  const again = repliesOf(frame, "artboard:patch:result")[1];
  assert.equal(again?.changed, false);
  assert.equal(again?.digest, applied);
});

test("a null style value removes the declaration and an empty style attribute disappears", () => {
  const frame = frameWithBridge();
  const digest = digestOfSnapshot(frame, "r1");
  frame.send(patchOf("0/0/1/0/0", digest, [{ kind: "inline-style", name: "font-size", value: "20px" }]));
  const second = String(repliesOf(frame, "artboard:patch:result")[0]?.digest);
  frame.send(patchOf("0/0/1/0/0", second, [{ kind: "inline-style", name: "font-size", value: null }]));
  assert.equal(repliesOf(frame, "artboard:patch:result")[1]?.changed, true);
  const paragraph = frame.root.children[0]?.children[1]?.children[0]?.children[0];
  assert.equal(paragraph?.getAttribute("style"), null);
});

test("escape inside the artboard is forwarded to the editor on the nonce channel", () => {
  const frame = frameWithBridge();
  frame.emitDocument("keydown", { key: "Escape" });
  const forwarded = repliesOf(frame, "artboard:escape");
  assert.equal(forwarded.length, 1);
  assert.equal(forwarded[0]?.nonce, nonce);
  assert.equal(forwarded[0]?.channel, INTERIOR_CHANNEL);
});

const snapshotOf = (frame: ReturnType<typeof createFakeFrame>, requestId = "snap"): InteriorNode => {
  frame.send(envelope({ type: "artboard:snapshot", requestId }));
  const result = repliesOf(frame, "artboard:snapshot:result").at(-1)?.snapshot as { root: InteriorNode } | undefined;
  if (result === undefined) throw new Error("missing snapshot result");
  return result.root;
};

const nodeById = (root: InteriorNode, id: string): InteriorNode | undefined => {
  if (root.id === id) return root;
  for (const child of root.children) {
    const found = nodeById(child, id);
    if (found !== undefined) return found;
  }
  return undefined;
};

const frameOf = (bodyChildren: FakeSpec[], bodyAttrs?: Record<string, string>): ReturnType<typeof createFakeFrame> => {
  const frame = createFakeFrame({
    tag: "html",
    children: [{ tag: "body", ...(bodyAttrs === undefined ? {} : { attrs: bodyAttrs }), children: bodyChildren }],
  });
  runBridge(body, frame);
  return frame;
};

const bridgeFixtureWithLabels: FakeSpec[] = [
  {
    tag: "button",
    attrs: { "aria-labelledby": "lbl", "aria-label": "Fallback" },
    children: [{ tag: "span", attrs: { id: "lbl" }, text: "Labelled" }],
  },
  { tag: "button", attrs: { "aria-label": "Close" } },
  { tag: "label", attrs: { for: "field" }, text: "Full name" },
  { tag: "input", attrs: { id: "field" } },
  { tag: "img", attrs: { alt: "Walnut tray" } },
  { tag: "img", attrs: { alt: "" } },
  { tag: "svg", children: [{ tag: "title", text: "Lamp icon" }] },
  { tag: "fieldset", children: [{ tag: "legend", text: "Choices" }] },
  { tag: "table", children: [{ tag: "caption", text: "Orders" }] },
  { tag: "figure", children: [{ tag: "figcaption", text: "Chart" }] },
  {
    tag: "button",
    attrs: { "aria-label": "Missing" },
    children: [{ tag: "span", text: "Ignored" }],
  },
  { tag: "input", attrs: { placeholder: "Search" } },
];

test("accessible labels follow aria-labelledby, aria-label, native label, icon text and placeholder", () => {
  const frame = frameOf(bridgeFixtureWithLabels);
  const root = snapshotOf(frame);
  const label = (index: number) => nodeById(root, `0/0/${index}`)?.naming?.label;
  assert.equal(label(0), "Labelled");
  assert.equal(label(1), "Close");
  assert.equal(label(2), undefined, "a label names the field, not itself");
  assert.equal(label(3), "Full name");
  assert.equal(label(4), "Walnut tray");
  assert.equal(label(5), undefined, "an empty alt is decorative");
  assert.equal(label(6), "Lamp icon");
  assert.equal(label(7), "Choices");
  assert.equal(label(8), "Orders");
  assert.equal(label(9), "Chart");
  assert.equal(label(10), "Missing");
  assert.equal(label(11), "Search");
});

test("visually hidden text names an icon-only button and a reference can read it", () => {
  const frame = frameOf([
    {
      tag: "button",
      children: [
        { tag: "svg" },
        {
          tag: "span",
          styles: { position: "absolute", width: "1px", height: "1px", overflow: "hidden", clip: "rect(0, 0, 0, 0)" },
          text: "Close",
        },
      ],
    },
    { tag: "button", attrs: { "aria-labelledby": "sr" }, text: "Fallback visible" },
    {
      tag: "span",
      attrs: { id: "sr" },
      styles: { position: "absolute", width: "1px", height: "1px", overflow: "hidden", "clip-path": "inset(50%)" },
      text: "Assistive label",
    },
  ]);
  const root = snapshotOf(frame);
  assert.equal(nodeById(root, "0/0/0")?.naming?.label, "Close");
  assert.equal(nodeById(root, "0/0/0")?.naming?.text, undefined);
  assert.equal(nodeById(root, "0/0/1")?.naming?.label, "Assistive label");
  assert.equal(nodeById(root, "0/0/2")?.naming?.assistive, true);
});

test("aria-labelledby ignores hidden targets, falls through and cannot loop", () => {
  const frame = frameOf([
    { tag: "button", attrs: { "aria-labelledby": "hidden", "aria-label": "Next" } },
    { tag: "span", attrs: { id: "hidden", hidden: "" }, text: "Secret" },
    { tag: "button", attrs: { "aria-labelledby": "gone" } },
    {
      tag: "span",
      attrs: { id: "gone" },
      styles: { display: "none" },
      text: "Also secret",
    },
    { tag: "button", attrs: { "aria-labelledby": "invisible" } },
    {
      tag: "span",
      attrs: { id: "invisible" },
      styles: { visibility: "hidden" },
      text: "Not seen",
    },
    { tag: "span", attrs: { id: "a", "aria-labelledby": "b" } },
    { tag: "span", attrs: { id: "b", "aria-labelledby": "a" } },
  ]);
  const root = snapshotOf(frame);
  assert.equal(nodeById(root, "0/0/0")?.naming?.label, "Next");
  assert.equal(nodeById(root, "0/0/2")?.naming?.label, undefined);
  assert.equal(nodeById(root, "0/0/4")?.naming?.label, undefined);
  assert.equal(nodeById(root, "0/0/6")?.naming?.label, undefined);
});

test("naming captures visible own text, the supported role, explicit name and input type", () => {
  const frame = frameOf([
    { tag: "p", text: "  saldo   total  " },
    { tag: "div", attrs: { role: "navigation" }, text: "Intro", children: [{ tag: "p", text: "More" }] },
    { tag: "div", attrs: { role: "region" }, text: "Ignored role" },
    { tag: "section", attrs: { "data-artiflow-name": "Cart" }, children: [{ tag: "p", text: "Item" }] },
    { tag: "input", attrs: { type: "password", value: "secret-value" } },
    { tag: "input", attrs: { type: "checkbox" } },
  ]);
  const root = snapshotOf(frame);
  assert.deepEqual(nodeById(root, "0/0/0")?.naming, { text: "saldo total", hasText: true });
  assert.deepEqual(nodeById(root, "0/0/1")?.naming, { text: "Intro", hasText: true, role: "navigation" });
  assert.equal(nodeById(root, "0/0/2")?.naming?.role, undefined);
  assert.deepEqual(nodeById(root, "0/0/3")?.naming, { name: "Cart" });
  assert.equal(nodeById(root, "0/0/4")?.naming?.inputType, "password");
  assert.equal(nodeById(root, "0/0/5")?.naming?.inputType, "checkbox");
  assert.equal(JSON.stringify(root).includes("secret-value"), false);
});

test("the unsupported group role is not captured", () => {
  const frame = frameOf([{ tag: "div", attrs: { role: "group" }, text: "Group text" }]);
  const root = snapshotOf(frame);
  assert.deepEqual(nodeById(root, "0/0/0")?.naming, { text: "Group text", hasText: true });
});

test("hidden state respects display none, hidden attributes and per-element visibility", () => {
  const frame = frameOf([
    { tag: "div", styles: { display: "none" }, text: "Gone", children: [{ tag: "p", text: "Child gone" }] },
    { tag: "div", attrs: { hidden: "" }, children: [{ tag: "p", text: "Also gone" }] },
    {
      tag: "div",
      styles: { visibility: "hidden" },
      children: [
        { tag: "p", text: "Hidden parent text" },
        { tag: "p", styles: { visibility: "visible" }, text: "Visible child" },
      ],
    },
    { tag: "p", styles: { opacity: "0" }, text: "Fading" },
    { tag: "p", styles: { display: "contents" }, text: "Contents" },
    { tag: "p", attrs: { "aria-hidden": "true" }, text: "Decorative" },
  ]);
  const root = snapshotOf(frame);
  assert.equal(nodeById(root, "0/0/0")?.naming?.hidden, true);
  assert.equal(nodeById(root, "0/0/0")?.naming?.text, undefined);
  assert.equal(nodeById(root, "0/0/0/0")?.naming?.hidden, true);
  assert.equal(nodeById(root, "0/0/1")?.naming?.hidden, true);
  assert.equal(nodeById(root, "0/0/1/0")?.naming?.hidden, true);
  assert.equal(nodeById(root, "0/0/2")?.naming?.hidden, true);
  assert.equal(nodeById(root, "0/0/2/0")?.naming?.hidden, true);
  assert.equal(nodeById(root, "0/0/2/1")?.naming?.hidden, undefined);
  assert.equal(nodeById(root, "0/0/2/1")?.naming?.text, "Visible child");
  assert.equal(nodeById(root, "0/0/3")?.naming?.hidden, undefined);
  assert.equal(nodeById(root, "0/0/3")?.naming?.text, "Fading");
  assert.equal(nodeById(root, "0/0/4")?.naming?.hidden, undefined);
  assert.equal(nodeById(root, "0/0/5")?.naming?.hidden, undefined);
  assert.equal(nodeById(root, "0/0/5")?.naming?.text, "Decorative");
});

test("hidden elements expose only an explicit name", () => {
  const frame = frameOf([
    { tag: "p", attrs: { hidden: "", "aria-label": "Label secret" }, text: "Body secret" },
    { tag: "p", attrs: { hidden: "", "data-artiflow-name": "Named" }, text: "Body secret" },
  ]);
  const root = snapshotOf(frame);
  assert.deepEqual(nodeById(root, "0/0/0")?.naming, { hidden: true, hasText: true });
  assert.deepEqual(nodeById(root, "0/0/1")?.naming, { name: "Named", hidden: true, hasText: true });
  const namingJson = (node: InteriorNode): string =>
    JSON.stringify([node.naming ?? {}, ...node.children.map((child) => JSON.parse(namingJson(child)))]);
  assert.equal(namingJson(root).includes("Label secret"), false);
  assert.equal(namingJson(root).includes("Body secret"), false);
});

test("field values, textarea content, option text, editable content and scripts never name anything", () => {
  const frame = frameOf([
    { tag: "input", attrs: { type: "text", value: "input-secret" } },
    { tag: "input", attrs: { type: "password", value: "password-secret", placeholder: "Password" } },
    { tag: "textarea", text: "textarea-secret" },
    { tag: "select", children: [{ tag: "option", text: "option-secret" }] },
    { tag: "div", attrs: { contenteditable: "true" }, text: "editable-secret" },
    { tag: "script", text: "script-secret" },
    { tag: "style", text: "style-secret" },
    { tag: "template", text: "template-secret" },
  ]);
  const root = snapshotOf(frame);
  const namingJson = (node: InteriorNode): string =>
    JSON.stringify([node.naming ?? {}, ...node.children.map((child) => JSON.parse(namingJson(child)))]);
  assert.equal(namingJson(root).includes("input-secret"), false);
  assert.equal(namingJson(root).includes("password-secret"), false);
  assert.equal(namingJson(root).includes("textarea-secret"), false);
  assert.equal(namingJson(root).includes("option-secret"), false);
  assert.equal(namingJson(root).includes("editable-secret"), false);
  assert.equal(namingJson(root).includes("script-secret"), false);
  assert.equal(namingJson(root).includes("style-secret"), false);
  assert.equal(namingJson(root).includes("template-secret"), false);
  assert.equal(nodeById(root, "0/0/1")?.naming?.label, "Password");
  assert.equal(nodeById(root, "0/0/2")?.naming?.text, undefined);
  assert.equal(nodeById(root, "0/0/3")?.naming?.text, undefined);
  assert.equal(nodeById(root, "0/0/4")?.naming?.text, undefined);
});

test("the bridge's own text editor keeps the edited element name after the edit", () => {
  const frame = frameOf([{ tag: "p", text: "Old name" }]);
  frame.send(envelope({ type: "artboard:edit-text:start", requestId: "e1", id: "0/0/0" }));
  const during = snapshotOf(frame, "s1");
  assert.equal(nodeById(during, "0/0/0")?.naming?.text, "Old name");
  frame.send(envelope({ type: "artboard:edit-text:stop", requestId: "e2" }));
  const after = snapshotOf(frame, "s2");
  assert.equal(nodeById(after, "0/0/0")?.naming?.text, "Old name");
});

test("Artiflow's scripts, design system style and overlay elements are left unnamed", () => {
  const frame = createFakeFrame({
    tag: "html",
    children: [
      {
        tag: "head",
        children: [{ tag: "style", attrs: { "data-artiflow-design-system": "" }, text: ".a{color:red}" }],
      },
      {
        tag: "body",
        children: [
          { tag: "p", text: "Page" },
          { tag: "script", attrs: { "data-artiflow-interior": "artiflow-comments" }, text: "const x = 1;" },
          { tag: "script", attrs: { "data-artiflow-insert": "artiflow-comments" }, text: "const y = 2;" },
          { tag: "script", attrs: { "data-artiflow-appearance": "artiflow-comments" }, text: "const z = 3;" },
        ],
      },
      {
        tag: "div",
        attrs: { "data-artiflow-pin-layer": "" },
        children: [{ tag: "button", attrs: { class: "artiflow-pin" } }],
      },
    ],
  });
  runBridge(body, frame);
  const root = snapshotOf(frame);
  const all = (node: InteriorNode): InteriorNode[] => [node, ...node.children.flatMap(all)];
  const forbidden = all(root).filter((node) => node.tag === "script" || node.tag === "style" || node.id === "0/2");
  assert.ok(forbidden.length > 0);
  assert.equal(
    forbidden.some((node) => node.naming !== undefined),
    false,
  );
  assert.equal(nodeById(root, "0/1/0")?.naming?.text, "Page");
});

test("ordered visible text keeps page order and spacing for own-text elements", () => {
  const frame = frameOf([
    { tag: "button", text: "Save ", textAfter: " please", children: [{ tag: "b", text: "now" }] },
    { tag: "p", textAfter: "lo", children: [{ tag: "b", text: "Hel" }] },
    { tag: "button", text: "Save", children: [{ tag: "div", text: "now" }] },
    {
      tag: "button",
      children: [{ tag: "span", text: "One" }, { tag: "br" }, { tag: "span", text: "Two" }],
    },
    { tag: "div", text: "Intro ", children: [{ tag: "p", text: "Block" }] },
  ]);
  const root = snapshotOf(frame);
  assert.equal(nodeById(root, "0/0/0")?.naming?.text, "Save now please");
  assert.equal(nodeById(root, "0/0/1")?.naming?.text, "Hello");
  assert.equal(nodeById(root, "0/0/2")?.naming?.text, "Save now");
  assert.equal(nodeById(root, "0/0/3")?.naming?.text, "One Two");
  assert.equal(nodeById(root, "0/0/4")?.naming?.text, "Intro");
});

test("input kinds button, submit, reset and image never read their value", () => {
  const frame = frameOf([
    { tag: "input", attrs: { type: "button", value: "Button value" } },
    { tag: "input", attrs: { type: "submit", value: "Submit value", "aria-label": "Send" } },
    { tag: "input", attrs: { type: "reset", value: "Reset value" } },
    { tag: "input", attrs: { type: "image", alt: "Choose image" } },
  ]);
  const root = snapshotOf(frame);
  assert.equal(nodeById(root, "0/0/0")?.naming?.inputType, "button");
  assert.equal(nodeById(root, "0/0/1")?.naming?.label, "Send");
  assert.equal(nodeById(root, "0/0/3")?.naming?.label, "Choose image");
  const namingJson = (node: InteriorNode): string =>
    JSON.stringify([node.naming ?? {}, ...node.children.map((child) => JSON.parse(namingJson(child)))]);
  const json = namingJson(root);
  assert.equal(json.includes("Button value"), false);
  assert.equal(json.includes("Submit value"), false);
  assert.equal(json.includes("Reset value"), false);
});

test("an icon-only element with role button or link takes its visually hidden text", () => {
  const frame = frameOf([
    {
      tag: "div",
      attrs: { role: "button" },
      children: [
        { tag: "svg" },
        {
          tag: "span",
          styles: { position: "absolute", width: "1px", height: "1px", overflow: "hidden" },
          text: "Close",
        },
      ],
    },
    {
      tag: "div",
      attrs: { role: "link" },
      children: [
        { tag: "svg" },
        {
          tag: "span",
          styles: { position: "absolute", width: "1px", height: "1px", overflow: "hidden" },
          text: "Open",
        },
      ],
    },
  ]);
  const root = snapshotOf(frame);
  assert.equal(nodeById(root, "0/0/0")?.naming?.label, "Close");
  assert.equal(nodeById(root, "0/0/1")?.naming?.label, "Open");
});

test("legend, caption, figcaption and svg title count only as direct children", () => {
  const frame = frameOf([
    {
      tag: "table",
      children: [{ tag: "table", children: [{ tag: "caption", text: "Inner caption" }] }],
    },
    { tag: "table", children: [{ tag: "caption", text: "Direct caption" }] },
    { tag: "figure", children: [{ tag: "div", children: [{ tag: "figcaption", text: "Nested caption" }] }] },
    { tag: "figure", children: [{ tag: "figcaption", text: "Direct figure" }] },
    { tag: "fieldset", children: [{ tag: "div", children: [{ tag: "legend", text: "Nested legend" }] }] },
    { tag: "fieldset", children: [{ tag: "legend", text: "Direct legend" }] },
    { tag: "svg", children: [{ tag: "g", children: [{ tag: "title", text: "Nested title" }] }] },
    { tag: "svg", children: [{ tag: "title", text: "Direct title" }] },
  ]);
  const root = snapshotOf(frame);
  assert.equal(nodeById(root, "0/0/0")?.naming?.label, undefined);
  assert.equal(nodeById(root, "0/0/0/0")?.naming?.label, "Inner caption");
  assert.equal(nodeById(root, "0/0/1")?.naming?.label, "Direct caption");
  assert.equal(nodeById(root, "0/0/2")?.naming?.label, undefined);
  assert.equal(nodeById(root, "0/0/3")?.naming?.label, "Direct figure");
  assert.equal(nodeById(root, "0/0/4")?.naming?.label, undefined);
  assert.equal(nodeById(root, "0/0/5")?.naming?.label, "Direct legend");
  assert.equal(nodeById(root, "0/0/6")?.naming?.label, undefined);
  assert.equal(nodeById(root, "0/0/7")?.naming?.label, "Direct title");
});

test("visible author contenteditable text sets hasText without exposing the text", () => {
  const frame = frameOf([{ tag: "div", attrs: { contenteditable: "true" }, text: "Editable secret" }]);
  const root = snapshotOf(frame);
  assert.deepEqual(nodeById(root, "0/0/0")?.naming, { hasText: true });
  assert.equal(JSON.stringify(nodeById(root, "0/0/0")?.naming).includes("Editable secret"), false);
});

test("a text edit started and stopped by the bridge keeps the new name", () => {
  const frame = frameOf([{ tag: "p", attrs: { id: "copy" }, text: "Old name" }]);
  frame.send(envelope({ type: "artboard:edit-text:start", requestId: "edit:1", id: "0/0/0" }));
  frame.elementAt("copy").textContent = "New name";
  frame.send(envelope({ type: "artboard:edit-text:stop", requestId: "edit:2" }));
  const root = snapshotOf(frame);
  assert.equal(nodeById(root, "0/0/0")?.naming?.text, "New name");
});

test("long names clamp to 80 graphemes with an ellipsis and stay valid for pathological graphemes", () => {
  const long = "x".repeat(120);
  const emoji = "👨‍👩‍👧‍👦".repeat(90);
  const frame = frameOf([
    { tag: "p", text: long },
    { tag: "button", attrs: { "aria-label": emoji } },
  ]);
  const root = snapshotOf(frame);
  const paragraph = nodeById(root, "0/0/0")?.naming?.text ?? "";
  assert.equal(paragraph, `${"x".repeat(80)}…`);
  const label = nodeById(root, "0/0/1")?.naming?.label ?? "";
  assert.equal(label.endsWith("…"), true);
  assert.equal(Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(label)).length, 81);
  assert.ok(label.length <= 1024);
});

test("combined characters and emoji clamp without breaking a grapheme", () => {
  const combined = "e\u0301";
  const frame = frameOf([
    { tag: "p", text: combined.repeat(82) },
    { tag: "button", attrs: { "aria-label": "😀".repeat(82) } },
  ]);
  const root = snapshotOf(frame);
  const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  const text = nodeById(root, "0/0/0")?.naming?.text ?? "";
  assert.equal(text, `${combined.repeat(80)}…`);
  assert.equal(Array.from(segmenter.segment(text)).length, 81);
  const label = nodeById(root, "0/0/1")?.naming?.label ?? "";
  assert.equal(label, `${"😀".repeat(80)}…`);
  assert.equal(Array.from(segmenter.segment(label)).length, 81);
});

test("aria-labelledby joins ids, reads a target once and ignores Artiflow's own elements", () => {
  const frame = frameOf([
    { tag: "button", attrs: { "aria-labelledby": "first second" } },
    { tag: "span", attrs: { id: "first" }, text: "First" },
    { tag: "span", attrs: { id: "second" }, text: "Second" },
    { tag: "button", attrs: { "aria-labelledby": "middle" } },
    { tag: "span", attrs: { id: "middle", "aria-labelledby": "leaf" }, text: "Middle" },
    { tag: "span", attrs: { id: "leaf" }, text: "Leaf" },
    { tag: "button", attrs: { "aria-labelledby": "loop-b" } },
    { tag: "span", attrs: { id: "loop-b", "aria-labelledby": "loop-a" }, text: "Loop B" },
    { tag: "button", attrs: { id: "loop-a", "aria-labelledby": "loop-b" }, text: "Loop A" },
    { tag: "button", attrs: { "aria-labelledby": "af-label", "aria-label": "Fallback" } },
    { tag: "span", attrs: { id: "af-label", "data-artiflow-pin-layer": "" }, text: "Pinned" },
  ]);
  const root = snapshotOf(frame);
  assert.equal(nodeById(root, "0/0/0")?.naming?.label, "First Second");
  assert.equal(nodeById(root, "0/0/3")?.naming?.label, "Middle");
  assert.equal(nodeById(root, "0/0/6")?.naming?.label, "Loop B");
  assert.equal(nodeById(root, "0/0/8")?.naming?.label, "Loop B");
  assert.equal(nodeById(root, "0/0/9")?.naming?.label, "Fallback");
  assert.equal(nodeById(root, "0/0/10")?.naming, undefined);
});

test("title, class, id, file names and test attributes never name an element", () => {
  const frame = frameOf([
    { tag: "button", attrs: { title: "Tooltip title", class: "primary", id: "save", "data-testid": "save-btn" } },
    {
      tag: "div",
      attrs: { title: "Section title", class: "card", id: "card-1", "data-testid": "card" },
      children: [{ tag: "p", text: "Body" }],
    },
    { tag: "a", attrs: { title: "Link title", class: "link", id: "docs", "data-testid": "docs-link" }, text: "Docs" },
    { tag: "img", attrs: { src: "walnut-tray.png" } },
  ]);
  const root = snapshotOf(frame);
  assert.equal(nodeById(root, "0/0/0")?.naming, undefined);
  assert.equal(nodeById(root, "0/0/1")?.naming, undefined);
  assert.deepEqual(nodeById(root, "0/0/2")?.naming, { text: "Docs", hasText: true });
  assert.equal(nodeById(root, "0/0/3")?.naming, undefined);
  const json = JSON.stringify(root);
  for (const leaked of ["Tooltip title", "primary", "save-btn", "Section title", "Link title", "walnut-tray"])
    assert.equal(json.includes(leaked), false, leaked);
});

test("a selected option, a password value and a textarea draft never name anything", () => {
  const frame = frameOf([
    { tag: "select", children: [{ tag: "option", attrs: { selected: "" }, text: "chosen-secret" }] },
    {
      tag: "select",
      attrs: { "aria-label": "Country" },
      children: [{ tag: "option", attrs: { selected: "" }, text: "ES-secret" }],
    },
    { tag: "input", attrs: { type: "password", value: "password-secret", placeholder: "Password" } },
    { tag: "textarea", attrs: { placeholder: "Notes" }, text: "textarea-secret" },
    { tag: "label", text: "Full name", children: [{ tag: "input", attrs: { id: "nested-name" } }] },
  ]);
  const root = snapshotOf(frame);
  assert.equal(nodeById(root, "0/0/0")?.naming, undefined);
  assert.deepEqual(nodeById(root, "0/0/1")?.naming, { label: "Country" });
  assert.deepEqual(nodeById(root, "0/0/2")?.naming, { label: "Password", inputType: "password" });
  assert.deepEqual(nodeById(root, "0/0/3")?.naming, { label: "Notes" });
  assert.equal(nodeById(root, "0/0/4/0")?.naming?.label, "Full name");
  const namingJson = (node: InteriorNode): string =>
    JSON.stringify([node.naming ?? {}, ...node.children.map((child) => JSON.parse(namingJson(child)))]);
  const json = namingJson(root);
  for (const secret of ["chosen-secret", "ES-secret", "password-secret", "textarea-secret"])
    assert.equal(json.includes(secret), false, secret);
});

test("author contenteditable hides text from its descendants and still records hasText", () => {
  const frame = frameOf([
    { tag: "div", attrs: { contenteditable: "true" }, children: [{ tag: "p", text: "editable-secret" }] },
    {
      tag: "section",
      children: [{ tag: "div", attrs: { contenteditable: "true" }, children: [{ tag: "p", text: "nested-secret" }] }],
    },
  ]);
  const root = snapshotOf(frame);
  assert.deepEqual(nodeById(root, "0/0/0")?.naming, { hasText: true });
  assert.equal(nodeById(root, "0/0/0/0")?.naming, undefined);
  assert.deepEqual(nodeById(root, "0/0/1/0")?.naming, { hasText: true });
  assert.equal(nodeById(root, "0/0/1/0/0")?.naming, undefined);
  const namingJson = (node: InteriorNode): string =>
    JSON.stringify([node.naming ?? {}, ...node.children.map((child) => JSON.parse(namingJson(child)))]);
  const json = namingJson(root);
  assert.equal(json.includes("editable-secret"), false);
  assert.equal(json.includes("nested-secret"), false);
});

test("names at the eighty grapheme limit stay whole and the next character adds an ellipsis", () => {
  const family = "👨‍👩‍👧‍👦";
  const combined = "e\u0301";
  const frame = frameOf([
    { tag: "button", attrs: { "aria-label": family.repeat(80) } },
    { tag: "button", attrs: { "aria-label": family.repeat(81) } },
    { tag: "button", attrs: { "aria-label": combined.repeat(80) } },
    { tag: "button", attrs: { "aria-label": "مرحبا بالعالم" } },
    { tag: "button", attrs: { "aria-label": "שלום עולם" } },
  ]);
  const root = snapshotOf(frame);
  assert.equal(nodeById(root, "0/0/0")?.naming?.label, family.repeat(80));
  assert.equal(nodeById(root, "0/0/1")?.naming?.label, `${family.repeat(80)}…`);
  assert.equal(nodeById(root, "0/0/2")?.naming?.label, combined.repeat(80));
  assert.equal(nodeById(root, "0/0/3")?.naming?.label, "مرحبا بالعالم");
  assert.equal(nodeById(root, "0/0/4")?.naming?.label, "שלום עולם");
});

test("the snapshot request neither adds attributes nor changes the bridge digest", () => {
  const frame = frameWithBridge();
  const attributes = (): string => {
    const names: (readonly [string, string])[] = [];
    const walk = (element: typeof frame.root): void => {
      for (const name of element.getAttributeNames()) names.push([name, element.getAttribute(name) ?? ""]);
      for (const child of element.children) walk(child);
    };
    walk(frame.root);
    return JSON.stringify(names);
  };
  const before = attributes();
  const first = digestOfSnapshot(frame, "a1");
  snapshotOf(frame, "a2");
  assert.equal(attributes(), before);
  assert.equal(digestOfSnapshot(frame, "a3"), first);
});

test("escape the artboard already handled, other keys and composition are not forwarded", () => {
  const frame = frameWithBridge();
  frame.emitDocument("keydown", { key: "Escape", defaultPrevented: true });
  frame.emitDocument("keydown", { key: "Escape", isComposing: true });
  frame.emitDocument("keydown", { key: "Enter" });
  assert.equal(repliesOf(frame, "artboard:escape").length, 0);
});
