import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");
const PANEL = "../apps/dashboard/src/doc-v2/doc-v2-suggestions.tsx";
const PAGE = "../apps/dashboard/src/doc-v2/doc-v2-editor-page.tsx";

test("Docs v2 editor mounts the isolated suggestions panel with minimal editor-page wiring", () => {
  const page = read(PAGE);
  const panel = read(PANEL);
  assert.match(page, /import \{[^}]*\bDocV2Suggestions\b[^}]*\} from "\.\/doc-v2-suggestions\.tsx";/);
  assert.match(page, /<DocV2Suggestions\s+artifactId=\{artifactId\}\s+tabId=\{tabId\}\s+role=\{role\}/);
  assert.match(page, /locked=\{localPermissionLost \|\| embed\}/);
  assert.match(page, /documentSeq=\{coordinatorSnapshot\.serverSeq\}/);
  assert.match(page, /<DocV2Comments/);
  assert.match(panel, /data-doc-v2-suggestions=""/);
  assert.match(panel, /aria-label="Suggestions panel"/);
  assert.match(panel, /aria-label="Suggestions"/);
  assert.match(panel, /aria-label="Close suggestions"/);
});

test("Docs v2 suggestions show grouped views, previews, divergence and author with channel", () => {
  const panel = read(PANEL);
  assert.match(panel, /<option value="block">Block<\/option>/);
  assert.match(panel, /<option value="section">Section<\/option>/);
  assert.match(panel, /<option value="category">Category<\/option>/);
  assert.match(panel, /<option value="author">Author<\/option>/);
  assert.match(panel, /<option value="intervention">Intervention<\/option>/);
  assert.match(panel, /aria-label="Group suggestions by"/);
  assert.match(panel, /aria-label="Suggestion status"/);
  assert.match(panel, /Original: /);
  assert.match(panel, /Proposed: /);
  assert.match(panel, /Current: /);
  assert.match(panel, /Content changed since this suggestion was made\./);
  assert.match(panel, /suggestionAuthorLabel\(entry\.author\)/);
  assert.match(panel, /suggestionAuthorLabel\(entry\.decidedAuthor\)/);
  assert.match(panel, /data-suggestion-group=\{group\.groupKey\}/);
});

test("Docs v2 suggestion decisions are group or individual, permission gated and explain refusals", () => {
  const panel = read(PANEL);
  assert.match(panel, /aria-label=\{`Accept group \$\{group\.label\}`\}/);
  assert.match(panel, /aria-label=\{`Reject group \$\{group\.label\}`\}/);
  assert.match(panel, /decideGroup\(group, "accept"\)/);
  assert.match(panel, /decideGroup\(group, "reject"\)/);
  assert.match(panel, /decideOne\(entry, "accept"\)/);
  assert.match(panel, /decideOne\(entry, "reject"\)/);
  assert.match(panel, /decideOne\(entry, "withdraw"\)/);
  assert.match(panel, /export const canDecideDocV2Suggestions = \(role: ArtifactAccess, locked: boolean\): boolean =>/);
  assert.match(panel, /role === "owner" \|\| role === "editor"/);
  assert.match(panel, /export const canWithdrawDocV2Suggestion = \(input: \{/);
  assert.match(panel, /input\.currentUserId !== null/);
  assert.match(panel, /input\.authorId === input\.currentUserId/);
  assert.match(panel, /idempotencyKey: `sug-ui-\$\{verdict\}-\$\{entry\.id\}-\$\{crypto\.randomUUID\(\)\}`/);
  assert.match(panel, /suggestion_is_not_open/);
  assert.match(panel, /suggestion_diverged/);
  assert.match(panel, /block_protected/);
  assert.match(panel, /created and applied|Accepted and applied|accepted and applied/);
  assert.match(panel, /\/doc-v2\/suggestions\/decide/);
  assert.match(panel, /\/doc-v2\/suggestions\?/);
});
