---
routes: ["/edit/$artifactId"]
---

# Document editor

The editor opens a Markdown document for its owner: it loads the stored content, autosaves edits,
exposes the published version, switches between the artifact's pages and shows the comment rail.

## Sub-features

- `editor-load` loads the stored document text into the editor and names the artifact in the top bar.
- `editor-autosave` saves edits and reports `Unsaved`, `Saving`, `Saved` or `Live`.
- `editor-version-menu` shows the published version, or `Unpublished`, from the title menu.
- `editor-pages` switches between the document's pages through the page switcher.
- `editor-markdown-handoff` sends a Markdown artifact opened in the viewer to the editor.
- `editor-share` reaches the share dialog from the title menu.
- `editor-agent-announcement` shows the blinking Agent cursor on the block an agent announced it is about to write.
- `editor-doc-v2-history` opens **Version history** on a Docs v2 document and lists automatic versions, published revisions and block protection changes with actor and channel.
- `editor-doc-v2-version-name` saves a named version of every Docs v2 tab without changing its content.
- `editor-doc-v2-history-filters` narrows the Docs v2 history by **History type**, **History tab**, **History channel** and **Search history**.
- `editor-doc-v2-granular-restore` restores a Docs v2 version at document, tab, block, section or cell scope as a new automatic version while keeping compatible later edits, comments anchored to surviving content, current permissions and current protections; expired protections are not restored and there is no visual comparison.
- `editor-doc-v2-protection-history` records protect and unprotect changes with the authenticated user, channel, time, tab, block and action.

## How to get to it (user POV)

- Open a document from the library, or go to `/edit/<artifactId>`.
- Open `/view/<artifactId>` for a Markdown artifact and let it hand off to the editor.
- Type in the document body; the status in the top bar moves from `Unsaved` to `Saved`.
- Choose the artifact title in the top bar for the version menu and `Share…`.
- Choose a page in the page switcher to change pages.
- On a Docs v2 document, choose **History** in the top bar to open **Version history**, save a named version, filter entries and restore a scope.

## Driving it with verify-dashboard

Preconditions:

- Doctor reports `ok` and the driver is signed in as the owner.
- `Release notes` exists: resolve its id with `node scripts/verify-dashboard.mjs id "Release notes"`.
- `Status page` exists the same way.

- **Open the document.** Run `node scripts/verify-dashboard.mjs goto /edit/<Release notes id>`. The
  top bar title reads `Release notes`, `.markdown-editor` contains
  `The first paragraph seeds an e2e comment.`, `.artifact-status` matches `Saved` or `Live`, the
  `Comments` group shows `1 open`, and `.editor-page-switcher` is visible.
- **Edit and autosave.** Click the editor and type. Run
  `node scripts/verify-dashboard.mjs click --selector .markdown-editor`, then
  `node scripts/verify-dashboard.mjs type --selector .markdown-editor --value " typed after load"`.
  `.artifact-status` moves to
  `Unsaved`, `Saving`, and back to `Saved` or `Live`. Reload with
  `node scripts/verify-dashboard.mjs goto /edit/<Release notes id>` to confirm the text persisted.
- **Version menu.** Run
  `node scripts/verify-dashboard.mjs click --role button --name "Release notes"`. The menu contains
  `Version <n>` or `Unpublished`. Close it with `press --key Escape`.
- **Markdown handoff.** Run `node scripts/verify-dashboard.mjs goto /view/<Status page id>`. The URL
  changes to `/edit/<Status page id>` and `.markdown-editor` contains
  `A markdown document the viewer e2e reads.`
- **Agent edit announcement.** Resolve `Scratch doc`, read a live block id and its `seq` with
  `node scripts/verify-dashboard.mjs mcp call document_outline --args '{"artifactId":"<Scratch doc id>"}'`,
  and open `/edit/<Scratch doc id>`. Run
  `node scripts/verify-dashboard.mjs mcp call artifact_edit_announce --args '{"artifactId":"<Scratch doc id>","target":{"kind":"replace-block","blockId":"<block id>"}}'`.
  `node scripts/verify-dashboard.mjs wait --selector ".af-agent-caret-label"` reports visible, the ARIA
  snapshot from `node scripts/verify-dashboard.mjs aria editor-agent-announcement` shows the status node
  named `Agent` and no extra visible prose (`Reserved`, `Próximo`, `Agent is editing`), and
  `node scripts/verify-dashboard.mjs shot editor-agent-announcement` captures the blinking block and the
  cursor. Then run `node scripts/verify-dashboard.mjs mcp call document_apply --args '{"artifactId":"<Scratch doc id>","baseSeq":<seq>,"idempotencyKey":"<unique key>","ops":[{"op":"insert_blocks","afterBlockId":"<block id>","markdown":"Announcement proof."}]}'`
  (or a guarded replace of that block): the answer applies, and
  `node scripts/verify-dashboard.mjs eval --expr "document.querySelectorAll('[data-agent-cursor]').length"`
  answers `0`. For the expiry case, announce again and write nothing: after thirty seconds the cursor and
  blink disappear on their own and `eval` answers `0`. Restore `Scratch doc` by deleting the proof block
  with a guarded `document_apply` `delete_block`.
- **Docs v2 history panel and named version.** Seed the synthetic format 2 fixture with
  `node --env-file=.env.local scripts/seed-doc-v2-fixture.mjs` and resolve it with
  `node scripts/verify-dashboard.mjs id "Synthetic Docs v2"`. Run
  `node scripts/verify-dashboard.mjs goto /edit/<Synthetic Docs v2 id>`, then
  `node scripts/verify-dashboard.mjs click --role button --name "History"`. Wait for
  `[data-doc-v2-history]`; the panel is titled `Version history`. Fill the name with
  `node scripts/verify-dashboard.mjs fill --selector "#docv2-version-name" --value "Verify D7"` and
  choose `node scripts/verify-dashboard.mjs click --role button --name "Save version"`. The list shows
  `Named version: Verify D7`. Capture
  `node scripts/verify-dashboard.mjs aria editor-doc-v2-history` and
  `node scripts/verify-dashboard.mjs shot editor-doc-v2-history`.
- **Docs v2 history filters and restore.** In the open panel set the type filter with
  `node scripts/verify-dashboard.mjs eval --expr "(() => { const s = document.querySelector('select[aria-label=\'History type\']'); s.value = 'named'; s.dispatchEvent(new Event('change', { bubbles: true })); })()"`
  and confirm the list keeps `Named version: Verify D7` and hides automatic versions; set it back to
  `all`. Click a paragraph in `.docv2-editor-shell`, then choose
  `node scripts/verify-dashboard.mjs click --role button --name "Restore selected block from Verify D7"`.
  The notice reports the restore, the panel lists a new `Restored version`, and a reload
  (`node scripts/verify-dashboard.mjs goto /edit/<Synthetic Docs v2 id>`) keeps the restored text and
  the named version. Re-run `node --env-file=.env.local scripts/seed-doc-v2-fixture.mjs` to restore the
  fixture. Protection changes appear as `Protected block` or `Unprotected block` entries with the
  actor and channel; changing protection from the block actions menu or the protection route logs the
  event.
- **Proof.** Run `node scripts/verify-dashboard.mjs aria editor-release-notes` and
  `node scripts/verify-dashboard.mjs shot editor-release-notes`.

## Gotchas

- The comment rail is hidden until comments are shown; see [comments.md](./comments.md) for the
  localStorage key that reveals it.
- `.artifact-status` changes with each autosave tick. Assert the state you are in, not the exact word,
  unless you are proving a specific transition.
- Typing mutates the seeded `Release notes` document. Reload after the proof and remove the text you
  added, or use `Scratch doc` for edits that do not need the seeded paragraph.
- The version menu button is named after the artifact title, so a second button with the same name in
  the page would make the role locator ambiguous; keep the top bar in view.
- A published change is a separate step from saving; `Saved` does not mean the viewer shows the new
  text until the artifact is published again.
- The announcement cursor lives as long as the announcement stays active (thirty seconds); take the
  `aria` and `shot` proof while `[data-agent-cursor]` is present and expect it to vanish on apply or expiry.
- The Docs v2 history panel is a right overlay; close it with **Close version history** before clicking
  editor blocks that fall under it. Named versions and restores mutate the synthetic fixture, so
  re-run `seed-doc-v2-fixture.mjs` afterwards. The filter selects are native HTML selects, so the
  verify-dashboard `select` command does not change them; dispatch a change event with `eval`.
