import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");
const UI = "../apps/dashboard/src/document/doc-presence-ui.tsx";
const PAGE = "../apps/dashboard/src/document/doc-editor-page.tsx";
const CLIENT = "../apps/dashboard/src/doc-sync-client.ts";
const RESERVATIONS = "../apps/dashboard/src/document/doc-reservations.ts";

test("Docs presence UI is isolated, names people, saving and the MCP session separately, and never focuses a target", () => {
  const ui = read(UI);
  assert.match(ui, /aria-label="Document activity"/);
  assert.match(ui, /aria-label="People in this tab"/);
  assert.match(ui, /aria-label="Document saving"/);
  assert.match(ui, /aria-label="MCP session"/);
  assert.match(ui, /Save: \{saveLabel\}/);
  assert.match(ui, /No MCP session/);
  assert.match(ui, /"Stop following" : "Follow"/);
  assert.match(ui, /className="doc-presence-layer"/);
  assert.match(ui, /doc-presence-group doc-agent-pill/);
  assert.match(ui, /sr-only/);
  assert.equal(ui.includes(".focus("), false);
  assert.match(ui, /followManual\(followState\.current\)\.state/);
  assert.match(ui, /MANUAL_KEYS_IGNORED/);
  assert.match(ui, /docPresenceScrollTopOf/);
});

test("Docs page mounts the presence bar minimally, guards permissions and keeps mapped selection on remote edits", () => {
  const page = read(PAGE);
  assert.match(page, /<DocPresenceBar/);
  assert.match(page, /useDocPeoplePresence\(/);
  assert.match(page, /people=\{canEdit && !embed && !localPermissionLost \? headerPeople : undefined\}/);
  assert.match(page, /\{canEdit && !embed && !localPermissionLost \? \(/);
  assert.match(page, /const activeReservationId = docPresenceTargetId\(liveSnapshot\);/);
  assert.match(page, /patchEditorToState\(next, \{ preserveMappedSelection: true \}\);/);
  assert.match(page, /mappedSelectionKept\(currentEditor, saved\)/);
});

test("Docs sync awareness carries only per-tab presence metadata and the reservation target is marked without focus", () => {
  const client = read(CLIENT);
  assert.match(
    client,
    /doc: \{[\s\S]*artifactId: this\.artifactId,[\s\S]*tabId: this\.tabId,[\s\S]*color: presenceColor\(this\.user\.id\)/,
  );
  const reservations = read(RESERVATIONS);
  assert.match(reservations, /data-agent-target/);
});
