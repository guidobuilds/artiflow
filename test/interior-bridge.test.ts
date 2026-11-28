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
} from "../packages/domain/src/interior-protocol.ts";
import { interiorBridgeBody, interiorBridgeScript } from "../apps/api/src/viewer/interior-bridge-script.ts";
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

const expectedNode = (spec: FakeSpec, path: number[] = [], limit = 400): InteriorNode => ({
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
});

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
    });
  const total = (node: InteriorNode): number => own(node) + node.children.reduce((sum, child) => sum + total(child), 0);
  assert.equal(snapshot.bytes, total(expectedNode(fixture)));
  assert.ok((snapshot.bytes as number) > 0);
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

test("the injected script never re-renders markup and never asks for same-origin", () => {
  const script = interiorBridgeScript({ nonce });
  assert.match(script, /<script data-artiflow-interior="artiflow-comments" data-nonce="nonce-bridge">/);
  assert.match(script, /<\/script>$/);
  assert.doesNotMatch(script, /innerHTML/);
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
