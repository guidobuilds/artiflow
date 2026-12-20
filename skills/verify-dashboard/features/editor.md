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
- `editor-doc-v2-presence` lists the people in the current tab and the MCP generation session separately from the document save status.
- `editor-doc-v2-follow` offers Follow for the active agent target, marks that block without focusing it, and cancels following on editor interaction.
- `editor-doc-v2-concurrent-selection` keeps the local selection anchored by content when another session inserts text before it.
- `editor-docv2-side-panel` shows one-level tabs, the automatic heading outline and the per-tab context beside a Docs v2 document.
- `editor-docv2-outline-index` moves complete sections, jumps to headings, inserts a nested index with levels and scope, and inserts a stable internal reference.
- `editor-docv2-tabs` creates, renames, reorders, duplicates, deletes and recovers tabs; a deleted tab returns from the Deleted tabs list.
- `editor-docv2-replace` searches and replaces every unlocked block in the tab, skips protected blocks and reverts the whole replacement with one undo.
- `editor-docv2-permissions` keeps every side-panel mutation disabled for a read-only reader and refuses tab mutations over HTTP.

## How to get to it (user POV)

- Open a document from the library, or go to `/edit/<artifactId>`.
- Open `/view/<artifactId>` for a Markdown artifact and let it hand off to the editor.
- Type in the document body; the status in the top bar moves from `Unsaved` to `Saved`.
- Choose the artifact title in the top bar for the version menu and `Share…`.
- Choose a page in the page switcher to change pages.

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
- **Docs v2 presence and follow.** With the instance started and `ARTIFLOW_DOC_V2_NEW_DOCS=1` for the
  controlled Docs v2 path, run `node scripts/verify-dashboard.mjs token --resource mcp --scope "artifacts:read artifacts:write"`, create a format 2 document with `node scripts/verify-dashboard.mjs mcp call artifact_generation_start --args '{"title":"<title>","kind":"markdown","outline":[{"label":"Introduction"}],"idempotencyKey":"<unique key>"}'`,
  resolve `<Presence doc id>`, and set an intent with `node scripts/verify-dashboard.mjs mcp call artifact_generation_update --args '{"artifactId":"<Presence doc id>","idempotencyKey":"<unique key>","mutation":{"kind":"intent","intent":{"label":"<label>","reservationId":"<reservation id>"}}}'`.
  Run `node scripts/verify-dashboard.mjs goto /edit/<Presence doc id>`, then
  `node scripts/verify-dashboard.mjs wait --selector '[data-testid="docv2-presence"]'` and
  `node scripts/verify-dashboard.mjs wait --selector '[data-agent-target="true"]'`. The `Document activity`
  region shows the signed-in person, `Save: Saved`, the MCP session status as `Agent is writing <label>`
  and the `Follow` button, and the target block carries `data-agent-target="true"` without taking focus.
  Run `node scripts/verify-dashboard.mjs click --role button --name "Follow"`: the button becomes
  `Stop following`; click `.docv2-editor-content` and the button returns to `Follow`. Reload with
  `node scripts/verify-dashboard.mjs goto /edit/<Presence doc id>` and the same presence, save and target
  state returns. Capture `node scripts/verify-dashboard.mjs aria doc-v2-presence-ui` and
  `node scripts/verify-dashboard.mjs shot doc-v2-presence-ui`.
- **Docs v2 side panel, outline, index and references.** Precondition: the API runs with
  `ARTIFLOW_DOC_V2_NEW_DOCS=1` and the fixture is a Docs v2 document with at least two sibling
  headings. Open it at `/edit/<id>` and wait for `aside[aria-label='Document side panel']`. The
  `Tabs` region lists the tabs, the `Outline` region lists each heading and
  `button "Move section down: <heading>"` reorders the complete section while keeping its nested
  subsections. Check the box `Include level 1` to narrow the index, choose `Index scope` and click
  `button "Insert index"`: a nested list of references appears in `.docv2-editor-content`, survives a
  reload. Place the caret in a
  paragraph and click `button "Insert reference: <heading>"`; the block gains an inline reference with
  `data-ref-target` pointing at the heading node id. Clicking the reference jumps to that heading.
- **Docs v2 tabs duplicate and recovery.** In the side panel click `button "Duplicate tab: Main"`; the
  URL moves to `?tab=main-copy` with a fresh copy whose block ids differ from Main. Use
  `button "Rename tab: <label>"`, fill `Rename tab` and press Enter, then click
  `button "Delete tab: <label>"`. The `Deleted tabs` list offers `button "Recover tab: <label>"`;
  clicking it restores the tab and its content, and a reload keeps it. `Add tab` creates an empty Docs
  v2 tab.
- **Docs v2 search, replace and undo.** Protect one block from the block menu or protection endpoint,
  then fill `Search text` and `Replace with`. The status line reports how many matches are skipped in
  protected blocks; `button "Replace all"` changes the unlocked blocks only, and one click on
  `Undo` restores every replacement. Reload to confirm the committed state.
- **Docs v2 read-only permissions.** Sign in as an invited `reader` and open the same document. The
  panel stays visible, `Add tab`, `Insert index`, `Replace all`, `Move section down` and
  `Duplicate tab` are disabled, the editor has `aria-readonly="true"`, and
  `POST /api/artifacts/<id>/tabs/<tab>/duplicate`, `GET /api/artifacts/<id>/tabs/trash` and
  `DELETE /api/artifacts/<id>/tabs/<tab>` answer 403.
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
- Docs v2 presence needs a format 2 document with a current revision; a plain legacy Markdown artifact shows
  the earlier editor instead. The two-session, MCP and permission path is also covered by
  `node --env-file=.env.local --test test/doc-v2-d3-presence-browser.integration.test.ts`.
