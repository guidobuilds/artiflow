import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");
const UI = "../apps/dashboard/src/doc-v2/doc-v2-presence-ui.tsx";
const PAGE = "../apps/dashboard/src/doc-v2/doc-v2-editor-page.tsx";
const CLIENT = "../apps/dashboard/src/doc-v2-sync-client.ts";
const RESERVATIONS = "../apps/dashboard/src/doc-v2/doc-v2-reservations.ts";

test("Docs v2 presence UI is isolated, names people, saving and the MCP session separately, and never focuses a target", () => {
  const ui = read(UI);
  assert.match(ui, /aria-label="Document activity"/);
  assert.match(ui, /aria-label="People in this tab"/);
  assert.match(ui, /aria-label="Document saving"/);
  assert.match(ui, /aria-label="MCP session"/);
  assert.match(ui, /Save: \{saveLabel\}/);
  assert.match(ui, /No MCP session/);
  assert.match(ui, /"Stop following" : "Follow"/);
  assert.equal(ui.includes(".focus("), false);
  assert.match(ui, /followManual\(followState\.current\)\.state/);
  assert.match(ui, /MANUAL_KEYS_IGNORED/);
  assert.match(ui, /docV2PresenceScrollTopOf/);
});

test("Docs v2 page mounts the presence bar minimally, guards permissions and keeps mapped selection on remote edits", () => {
  const page = read(PAGE);
  assert.match(page, /<DocV2PresenceBar/);
  assert.match(page, /\{canEdit && !embed && !localPermissionLost \? \(/);
  assert.match(page, /const activeReservationId = docV2PresenceTargetId\(liveSnapshot\);/);
  assert.match(page, /patchEditorToState\(next, \{ preserveMappedSelection: true \}\);/);
  assert.match(page, /mappedSelectionKept\(currentEditor, saved\)/);
});

test("Docs v2 sync awareness carries only per-tab presence metadata and the reservation target is marked without focus", () => {
  const client = read(CLIENT);
  assert.match(
    client,
    /docV2: \{[\s\S]*artifactId: this\.artifactId,[\s\S]*tabId: this\.tabId,[\s\S]*color: presenceColor\(this\.user\.id\)/,
  );
  const reservations = read(RESERVATIONS);
  assert.match(reservations, /data-agent-target/);
});
