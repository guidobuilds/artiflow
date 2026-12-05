import assert from "node:assert/strict";
import test from "node:test";
import { Script } from "node:vm";

import { scenePinBridgeScript } from "../apps/dashboard/src/canvas/scene-pin-bridge.ts";
import { designRequestShellScript } from "../apps/api/src/viewer/design-request-shell.ts";
import { htmlBridgeScript } from "../apps/api/src/viewer/html-bridge-script.ts";
import { overridesBridgeScript } from "../apps/api/src/viewer/overrides-bridge-script.ts";
import { selectionBridgeScript } from "../apps/api/src/viewer/selection-bridge-script.ts";

const OPEN = "<script";
const CLOSE = "</script>";

const bodyOf = (script: string): string => {
  if (!script.startsWith(OPEN)) return script;
  const start = script.indexOf(">") + 1;
  const end = script.lastIndexOf(CLOSE);
  assert.ok(start > 0 && end >= start, "a wrapped script has one opening tag and a closing tag");
  return script.slice(start, end);
};

const forbidden = (script: string): string | null => {
  for (const character of script) {
    const code = character.codePointAt(0) ?? 0;
    if (code === 0x7f || (code < 0x20 && character !== "\n" && character !== "\r" && character !== "\t"))
      return `U+${code.toString(16).padStart(4, "0")}`;
  }
  return null;
};

const scripts: ReadonlyArray<{ name: string; text: string }> = [
  { name: "htmlBridgeScript", text: htmlBridgeScript({ nonce: "nonce-1", pins: [] }) },
  {
    name: "selectionBridgeScript",
    text: selectionBridgeScript({ nonce: "nonce-1", pins: [], nodes: [], allowSelect: false }),
  },
  { name: "overridesBridgeScript", text: overridesBridgeScript({ overrides: [] }) },
  { name: "designRequestShellScript", text: designRequestShellScript() },
  { name: "scenePinBridgeScript", text: scenePinBridgeScript("nonce-1") },
];

test("an iframe script carries no control characters and still compiles after the HTML parser replaces NUL", () => {
  for (const script of scripts) {
    const body = bodyOf(script.text);
    assert.equal(forbidden(body), null, `${script.name} emits ${forbidden(body)}`);
    const parsed = body.replaceAll("\u0000", "\uFFFD");
    assert.doesNotThrow(() => new Script(parsed), `${script.name} compiles after a NUL becomes U+FFFD`);
  }
});
