---
routes: ["/edit/$artifactId"]
---

# Document editor

The editor opens a structured Doc for its owner: it loads the stored content, saves edits through the
live document session, exposes the published version, switches between the document's tabs and shows
the comment rail.

## Sub-features

- `editor-load` loads the stored document text into the editor and names the artifact in the top bar.
- `editor-autosave` saves edits and reports `Unsaved`, `Saving`, `Saved` or `Live`.
- `editor-version-menu` shows the published version, or `Unpublished`, from the title menu.
- `editor-pages` switches between the document's pages through the page switcher.
- `editor-markdown-handoff` sends a Markdown artifact opened in the viewer to the editor.
- `editor-share` reaches the Share window from the `Share` button or the title menu; only the owner has it.
- `editor-agent-announcement` shows the blinking Agent cursor on the block an agent announced it is about to write.
- `editor-doc-presence` shows the people in the current tab as header avatars and the MCP generation session as a floating bottom pill with Follow, without a presence row pushing the document.
- `editor-doc-follow` offers Follow for the active agent target, marks that block without focusing it, and cancels following on editor interaction.
- `editor-doc-concurrent-selection` keeps the local selection anchored by content when another session inserts text before it.
- `editor-doc-outline` lists every heading (H1–H6) with the active section in a floating, collapsible outline grouped by tab, without shifting the page; below 1280 px, or below 1544 px beside the open comments panel, it starts folded so it never needs the left margin, and `Show outline` opens it as an overlay.
- `editor-doc-mobile` gives the text a 20 px touch margin, keeps the tabs dock, contextual block actions and outline toggle in a reserved 60 px bottom strip that never covers text, keeps 96 px of permanent stage bottom clearance so the last line scrolls clear of a notification, reserves an extra strip above the dock while the agent pill is visible, and lifts notifications by the visual viewport keyboard inset without resizing the scroller.
- `editor-doc-toolbar-overflow` keeps every formatting action reachable on narrow screens: an overflow button (`Show more formatting` / `Show earlier formatting`) scrolls the pill and keyboard focus brings any control into view.
- `editor-doc-code-toolbar` gives a code block the shared language dropdown, Wrap and # toggles and an icon-only Copy button with the `Copied code.` / `Copy failed.` status, including its focus, read-only and narrow states.
- `editor-doc-mermaid-preview` renders Mermaid flowchart and sequence blocks in edit preview, keeps source in edit mode, shows visible endpoint legend fallback for dense/ambiguous labels, and reports error-only line and column messages.
- `editor-doc-outline-index` moves complete sections from a heading block menu, jumps to headings, inserts a table of contents with levels and scope, adjusts it in contextual settings, and inserts a stable internal reference to any tab from Insert or slash.
- `editor-doc-people-menu` opens one list of people and dates from `@`, **Insert** or slash at the cursor, filters it with the typed letters, inserts with Enter or Tab as one Undo step, keeps the typed text on Escape and shows loading, error, no match and nobody-else notes.
- `editor-doc-insert-dismissal` closes the Insert block menu on an outside press, another toolbar control or Escape, keeps the outside click's caret and focus, returns Escape focus to Insert, resets the search query and keeps trigger toggling and insertion single, including at touch widths.
- `editor-doc-image-options` places the selected image's options in a compact floating bar above the image or below the figure, pins it inside the scroller over a tall image only when neither fits, keeps text still, opens alt text, caption, link and width on demand in Details with a usable minimum height or a scrollable fallback on the larger side of the bar over the image, resyncs untouched drafts on resize and remote edits while preserving dirty drafts, puts Open full size, Copy image link and Download image in More, reports copy and download feedback in the toast, keeps focus, touch sizes and separate comment permissions, adapts alignment and Details at narrow widths, and clips placement to the visual viewport.
- `editor-doc-chrome` docks tabs at the bottom left and zoom at the bottom right, keeps the document menu beside the auto-sized title on desktop and mobile, renders comments and suggestions as icon buttons with counters, keeps Share and Publish only for owner and editor, and offers one mode selector with descriptions and a check mark (compact on mobile, beside the toolbar).
- `editor-doc-find` opens a floating find and replace box with ⌘F or Ctrl+F, traverses matches, toggles case sensitivity, replaces the current match or all matches and skips protected blocks.
- `editor-doc-tabs` creates, renames, reorders, duplicates, deletes and recovers tabs; a deleted tab returns from the Deleted tabs list.
- `editor-doc-replace` searches and replaces every unlocked block in the tab, skips protected blocks and reverts the whole replacement with one undo.
- `editor-doc-permissions` keeps every side-panel mutation disabled for a read-only reader and refuses tab mutations over HTTP.
- `editor-doc-history` opens **Version history** on a Docs document and lists automatic versions, published revisions and block protection changes with actor and channel.
- `editor-doc-feedback` shows missing-step hints above Link, Lists and indentation and Comment controls, routes task outcomes to the shared notification tones without moving the document, keeps suggestion activity in the header and offers F8 for the newest error notification.
- `editor-doc-link` places a link editor beside the selected text without moving the document, highlights the target, handles create, edit and multiple-link states, validates destinations, applies or removes links in one undo step, and keeps the right focus and selection through Apply, Remove, Cancel, Escape, outside press, composition, remote edits and permission or mode changes.
- `editor-doc-suggestions` lists Docs suggestions with views grouped by block, section, category, author or intervention, author and channel, original, proposed and current previews, divergence notices and atomic accept, reject and own withdraw decisions.
- `editor-doc-version-name` saves a named version of every Docs tab without changing its content.
- `editor-doc-publish` publishes the current Docs tab as a new revision and reports it in the
  version history.
- `editor-doc-history-filters` narrows the Docs history by **History type**, **History tab**, **History channel** and **Search history**.
- `editor-doc-granular-restore` restores a Docs version at document, tab, block, section or cell scope as a new automatic version while keeping compatible later edits, comments anchored to surviving content, current permissions and current protections; expired protections are not restored and there is no visual comparison.
- `editor-doc-protection-history` records protect and unprotect changes with the authenticated user, channel, time, tab, block and action.
- `editor-export-formats` offers Markdown, Word, standalone HTML, plain text and PDF from the title menu for the current tab.
- `library-import-document` imports Markdown, TXT, sanitized HTML or CSV into a new Doc from the library **New** menu.

## How to get to it (user POV)

- Open a document from the library, or go to `/edit/<artifactId>`.
- Open `/view/<artifactId>` for a Markdown artifact and let it hand off to the editor.
- Type in the document body; the status in the top bar moves from `Unsaved` to `Saved`.
- Choose the document menu next to the title (`…`) for Rename, Copy link, Find and replace, Keyboard shortcuts, Export, Read full screen, Reload and Delete.
- Choose the Tabs button at the bottom left to switch tabs, and the zoom control at the bottom right to zoom.
- On a Docs document, choose **History** in the top bar to open **Version history**, save a named version, filter entries and restore a scope.
- On a Docs document, choose **Publish** in the top bar to freeze the current tab as a published revision.
- On a Docs document, choose **Show suggestions** beside the comments control to open the **Suggestions** panel, group the list and accept, reject or withdraw suggestions.
- Select an image in a Docs document to open the floating `Image settings` bar beside it; **Details** edits alt text, caption, link and width and **More** offers open, copy link and download.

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
  `node scripts/verify-dashboard.mjs mcp call document_read --args '{"artifactId":"<Scratch doc id>"}'`,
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
- **Docs presence and follow.** With the instance started, run `node scripts/verify-dashboard.mjs token --resource mcp --scope "artifacts:read artifacts:write"`, create a format 2 document with `node scripts/verify-dashboard.mjs mcp call artifact_generation_start --args '{"title":"<title>","kind":"markdown","outline":[{"label":"Introduction"}],"idempotencyKey":"<unique key>"}'`,
  resolve `<Presence doc id>`, and set an intent with `node scripts/verify-dashboard.mjs mcp call artifact_generation_update --args '{"artifactId":"<Presence doc id>","idempotencyKey":"<unique key>","mutation":{"kind":"intent","intent":{"label":"<label>","reservationId":"<reservation id>"}}}'`.
  Run `node scripts/verify-dashboard.mjs goto /edit/<Presence doc id>`, then
  `node scripts/verify-dashboard.mjs wait --selector '[data-testid="doc-presence"]'` and
  `node scripts/verify-dashboard.mjs wait --selector '[data-agent-target="true"]'`. The signed-in person
  appears as an avatar in the header (`button "Comments"` and friends sit beside it), the floating bottom
  pill (`[data-testid="doc-presence-mcp"]`) shows `Agent is writing <label>` with the `Follow` button,
  the accessible `People in this tab` list keeps each person and their selection state, and the target
  block carries `data-agent-target="true"` without taking focus.
  Run `node scripts/verify-dashboard.mjs click --role button --name "Follow"`: the button becomes
  `Stop following`; click `.doc-editor-shell` and the button returns to `Follow`. Reload with
  `node scripts/verify-dashboard.mjs goto /edit/<Presence doc id>` and the same presence, save and target
  state returns. Capture `node scripts/verify-dashboard.mjs aria doc-presence-ui` and
  `node scripts/verify-dashboard.mjs shot doc-presence-ui`.
- **Docs outline, table of contents and references.** Precondition: the fixture is a Doc with at least two sibling
  headings. Open it at `/edit/<id>` and wait for `nav[aria-label='Outline']`. The outline lists the
  headings as `button "Go to section: <title>"` with `aria-current="location"` on the active one; click
  `button "Collapse outline"` and the outline disappears while the stage keeps its position
  (`eval --expr "document.querySelector('.doc-stage').getBoundingClientRect().left"` stays the same).
  Use `button "Show outline"` to reopen it: it sits in the same corner as the panel, left above 960 px and
  right from 681 to 960 px. A heading too long for the panel ends in `…`, the panel never scrolls
  sideways, and hovering that entry shows the full title in a `tooltip`. At a 1024 px viewport the outline starts folded and opening it
  keeps the stage left edge unchanged; resizing 1280 → 1024 → 1280 folds and restores it automatically,
  while an explicit collapse or open keeps its state across the same resize. Choose `button "Insert"` and click `Table of contents`: a
  nested list of references appears in `.doc-editor-shell` with every level and the whole document,
  survives a reload, and selecting it opens `region "Table of contents settings"` with
  `checkbox "Include level <n>"` and `combobox "Index scope"` that rebuild it. Place the caret in a
  paragraph, choose `Insert` then `Reference to section`, and pick a heading in `dialog "Reference to
section"`: the block gains an inline reference with `data-ref-target` pointing at the heading node
  id, and clicking the reference jumps to that heading. In a heading's block menu choose
  `menuitem "Move section down"` and the complete section moves while keeping its nested subsections.
- **Docs Insert menu dismissal.** In a Doc, place the caret in a paragraph and choose
  `button "Insert"`: `menu "Insert block"` opens with `textbox "Find a block"` focused and Insert
  reports `aria-expanded="true"`. Fill `Heading 2` in the search, then click a different paragraph:
  the menu closes, `aria-expanded` returns to `false`, the click places a collapsed caret and focus in
  that paragraph rather than on Insert, and reopening Insert shows an empty search. Choose
  `button "Alignment"` while Insert is open: one click closes Insert and opens `menu "Alignment"`.
  Reopen Insert, filter `Heading 2` and press Escape: the menu closes and focus is on
  `button "Insert"`. Press Enter to reopen it with empty search, choose `menuitem "Heading 2"`, and
  confirm one heading is inserted, focus returns to the editor and a reload keeps exactly one H2.
  In Suggesting mode the disabled Insert trigger (`aria-disabled="true"`) opens no menu. At 390 px and
  360 px touch-width viewports, open Insert, filter `Heading 2`, then tap a paragraph outside: the menu
  fits inside the viewport, closes on the first tap and leaves the caret in the tapped paragraph.
- **Docs tabs duplicate and recovery.** Open the floating tabs button `button "Tabs"` at the bottom
  left. Choose `button "Tab actions: Main"` and `menuitem "Duplicate tab: Main"`; the URL moves to
  `?tab=main-copy` with a fresh copy whose block ids differ from Main. Open `button "Tab actions:
<label>"`, choose `menuitem "Rename tab: <label>"`, fill `Rename tab` and press Enter, then choose
  `menuitem "Delete tab: <label>"`. Open `button "Deleted tabs"`: `button "Recover tab: <label>"`
  restores the tab and its content, and a reload keeps it. `button "Add tab"` creates an empty tab.
- **Docs search, replace and undo.** Protect one block from the block menu or protection endpoint,
  then press ⌘F or Ctrl+F and wait for `dialog "Find and replace"`. Fill `Search text` and
  `Replace with`. The status line reports `1 match in protected blocks is skipped when replacing.`
  when one locked match exists; `button "Replace all"` changes the unlocked blocks only and reports
  how many were skipped, `button "Replace"` replaces only the current match, **Case sensitive**
  narrows the matches, **Previous match** and **Next match** traverse them, and one click on `Undo`
  restores every replacement. Escape closes the box. Reload to confirm the committed state.
- **Docs read-only permissions.** Sign in as an invited `reader` and open the same document. The
  editor has `aria-readonly="true"` and the **Insert** trigger is disabled; opening `button "Tabs"`
  shows `button "Add tab"`, `button "Tab actions: Main"` actions disabled, and
  `POST /api/artifacts/<id>/tabs/<tab>/duplicate`, `GET /api/artifacts/<id>/tabs/trash` and
  `DELETE /api/artifacts/<id>/tabs/<tab>` answer 403.
- **Docs history panel and named version.** Seed the synthetic format 2 fixture with
  `node --env-file=.env.local scripts/seed-doc-fixture.mjs` and resolve it with
  `node scripts/verify-dashboard.mjs id "Synthetic Docs"`. Run
  `node scripts/verify-dashboard.mjs goto /edit/<Synthetic Docs id>`, then
  `node scripts/verify-dashboard.mjs click --role button --name "History"`. Wait for
  `[data-doc-history]`; the panel is titled `Version history`. Fill the name with
  `node scripts/verify-dashboard.mjs fill --selector "#doc-version-name" --value "Verify D7"` and
  choose `node scripts/verify-dashboard.mjs click --role button --name "Save version"`. The list shows
  `Named version: Verify D7`. Capture
  `node scripts/verify-dashboard.mjs aria editor-doc-history` and
  `node scripts/verify-dashboard.mjs shot editor-doc-history`.
- **Docs history filters and restore.** In the open panel set the type filter with
  `node scripts/verify-dashboard.mjs eval --expr "(() => { const s = document.querySelector('select[aria-label=\'History type\']'); s.value = 'named'; s.dispatchEvent(new Event('change', { bubbles: true })); })()"`
  and confirm the list keeps `Named version: Verify D7` and hides automatic versions; set it back to
  `all`. Click a paragraph in `.doc-editor-shell`, then choose
  `node scripts/verify-dashboard.mjs click --role button --name "Restore selected block from Verify D7"`.
  The panel lists a new `Restored version`, and a reload
  (`node scripts/verify-dashboard.mjs goto /edit/<Synthetic Docs id>`) keeps the restored text and
  the named version. Re-run `node --env-file=.env.local scripts/seed-doc-fixture.mjs` to restore the
  fixture. Protection changes appear as `Protected block` or `Unprotected block` entries with the
  actor and channel; changing protection from the block actions menu or the protection route logs the
  event.
- **Docs suggestions and grouped review.** With the instance started, run `node --env-file=.env.local scripts/seed-doc-fixture.mjs` and resolve `Synthetic Docs` with `node scripts/verify-dashboard.mjs id "Synthetic Docs"`. Create a text suggestion on the second paragraph with `node scripts/verify-dashboard.mjs mcp call document_suggest --args '{"artifactId":"<Synthetic Docs id>","tabId":"main","intervention":"verify-d5","ops":[{"op":"replace_range","target":{"nodeId":"n_00000000000000000000000000000002"},"start":0,"end":9,"content":[{"type":"text","text":"Revised"}]}]}'`. Run `node scripts/verify-dashboard.mjs goto /edit/<Synthetic Docs id>` and `node scripts/verify-dashboard.mjs click --role button --name "Show suggestions"`. Wait for `[data-doc-suggestions]`: the panel shows `Revised paragraph for Docs verification.` as Proposed, `Synthetic paragraph for Docs verification.` as Original and the author as `e2e owner (MCP)`. Choose `Intervention` in `Group suggestions by`, click `button "Accept group Intervention verify-d5"`, and the editor paragraph becomes `Revised paragraph for Docs verification.`; a reload keeps it and `mcp call document_suggestions` with `status` `accepted` lists the suggestion. Capture `node scripts/verify-dashboard.mjs aria doc-suggestions-open` and `node scripts/verify-dashboard.mjs shot doc-suggestions-open`. Re-run `seed-doc-fixture.mjs` to restore the fixture.
- **Docs export formats.** Open a Docs document, click `button "Menu: <title>"` next to the title, choose `Export` and
  confirm the submenu lists `Markdown`, `Word document (.docx)`, `HTML document (.html)`,
  `Plain text (.txt)` and `PDF`; fetch `/api/artifacts/<id>/export?format=html&tabId=main` and confirm
  the standalone HTML opens offline with embedded styles and no external asset reference. Abort
  `/export?format=pdf` and choose `PDF`: an error notification reads `The PDF could not be created.` with a `Try again` action.
- **Mobile layout and dock clearance.** Set the viewport to 390 px (and 360 px): the first paragraph
  starts at a 20 px left margin, the toolbar and compact mode selector share the row below the
  header, the title menu sits beside the truncated title, and tapping a block shows `Insert block
below` and `Block actions: <label>` in the bottom strip. With a paragraph focused in `Text` style,
  the formatting pill scrolls with `button "Show more formatting"` and `button "Show earlier
formatting"`; each click reveals the next controls (for example `Bold` fully inside the pill) and
  focusing a hidden control by keyboard scrolls it into view. Scroll to the end: the stage keeps
  96 px of permanent bottom clearance so the last block stays clear of a notification card, the
  scroller height does not change when a card arrives, and the `Tabs` dock sits inside the 60 px
  reserved strip. Opening the title menu does not repeat `Show suggestions`, `Show comments` or
  `New comment`. When an agent session is live the bottom pill sits above that strip and the
  scroller ends above the pill, so neither the last line nor the caret is covered; notifications
  sit above the pill. A reduced visual viewport (for example the on-screen keyboard) lifts the
  notification region by the hidden visual height without resizing the scroller, and leaving the
  editor removes the viewport offset.
- **Library import.** In the library choose `New` and confirm `Import document` is offered. Dispatch a
  `.md` or `.csv` file through the hidden `Import document file` input with `eval`, and confirm the
  browser opens `/edit/<new id>` with the imported text or table and the library lists the new Doc.
- **Docs Mermaid labels and legend.** With the instance started, run `node --env-file=.env.local scripts/seed-doc-fixture.mjs`, resolve `Synthetic Docs`, open `/edit/<Synthetic Docs id>`, click the last paragraph and choose `button "Insert"` then `menuitem "Mermaid diagram"`. Fill the Mermaid source with a titled graph, including dense parallel labels, wide CJK/emoji/Cyrillic labels, long wrapped duplicate names with whitespace normalization, FE0F/ZWJ emoji grapheme names, unbroken CJK rectangle/cylinder names and long diamond/circle/stadium names, click `button "Mermaid diagram view"`, and confirm `.doc-mermaid-block svg[role='img']` is visible with every source label present, inline labels clear of nodes/title/other labels/edge lines, and fallback rows showing key, visible endpoints and full labels inside the viewBox. Switch the mode menu to `menuitemradio "Viewing"` after a live source edit and confirm the latest source renders; then switch back to Editing, enter invalid source, click diagram view, confirm the error-only line/column alert has no source or tokens, fix in source mode and confirm the diagram returns. Capture `aria` and `shot` evidence (`editor-mermaid-preview`), reload to confirm persistence, and re-run `seed-doc-fixture.mjs` to restore the fixture.
- **Docs code block toolbar.** With the instance started, run `node --env-file=.env.local scripts/seed-doc-fixture.mjs`, resolve `Synthetic Docs` with `node scripts/verify-dashboard.mjs id "Synthetic Docs"`, and open `/edit/<Synthetic Docs id>`. Click the first paragraph, choose `button "Insert"` and `menuitem "Code block"`, wait for `.doc-code-toolbar`, then open `combobox "Code language"` and choose `option "Python"`: the trigger reads `Python` and a reload keeps it. `button "Toggle line wrap"` and `button "Toggle line numbers"` toggle `aria-pressed` and the block's `data-wrap` / `data-line-numbers`. `button "Copy code"` is icon-only and copies the raw source, showing `Copied code.` for three seconds; focusing it shows the `Copy code` tooltip. At 390 px the toolbar is 57 px high with 44 px controls, the language menu opens as `dialog "Code language"` with 44 px rows, and the copy status floats above the copy button without covering code. Capture `node scripts/verify-dashboard.mjs aria editor-doc-code-toolbar` and `node scripts/verify-dashboard.mjs shot editor-doc-code-toolbar`. Re-run `seed-doc-fixture.mjs` to restore the fixture.
- **Docs feedback hints and notifications.** Open `Release notes` and place a collapsed caret in the first paragraph. Record the document top with `node scripts/verify-dashboard.mjs eval --expr "document.querySelector('.doc-editor-body').getBoundingClientRect().top"`. Click `button "Link"`: the `.doc-hint` element reads `Select some text before adding a link.`, the caret stays in the paragraph, and the recorded top is unchanged. Click `button "Dismiss hint"` and the hint closes without moving focus. Press Cmd+K or Ctrl+K with the collapsed caret: the same hint returns on Link; press Escape to close it. Choose `button "Lists and indentation"` and `menuitem "Indent"`: the hint reads `Place the cursor in a list item to indent it.` above that control. Fill `Document title` with an empty value and press Enter: an alert card `[data-toast-tone="error"]` reads `Enter a title to save.` with a `Dismiss notification` button. `node scripts/verify-dashboard.mjs eval --expr "document.querySelector('[data-toast-tone="error"]').getAttribute('role') ?? document.querySelector('[data-toast-live="alert"]').getAttribute('role')"` reports `alert`, the document top stays unchanged, and pressing F8 focuses `Dismiss notification` (a card with a `Try again` action focuses that action first). Press Escape on the card: it closes and focus returns to the document. Restore the title and choose Publish with no new text: a status card reads `No unpublished changes to publish.`. In Suggesting mode, typing shows `Suggestion pending` in `[data-testid="doc-suggestion-status"]`, then `Suggestion sent`, with no notification card and one polite announcement. Capture `node scripts/verify-dashboard.mjs aria editor-doc-feedback` and `node scripts/verify-dashboard.mjs shot editor-doc-feedback`.
- **Docs link editor.** Open `Release notes`, select a word in the first paragraph and choose `button "Link"`: `dialog "Link editor"` opens beside the selection with `textbox "Link URL"` focused, the selected text carries `.doc-link-target`, and the document top, paragraph rect and scroller scrollTop stay unchanged. Fill `example.com` and press Enter: the link applies, focus returns to the editor with the text selected, and a reload keeps the normalized `https://example.com` link. Reopen it on the link: `textbox "Link URL"` is prefilled and selected, `button "Open link"` and `button "Remove link"` sit in the second row, and Cancel leaves the link unchanged. Select two links with words between: the dialog shows `Multiple links`, Cancel keeps both links, and Apply followed by one Undo restores both links and the plain words. Fill `foo` and choose `button "Apply link"`: the field keeps `foo`, focus and `aria-invalid="true"`, and `#doc-link-error` reads `Enter a valid link or a section such as #getting-started.`; `#missing` reports Section not found. Escape with `dialog "Find and replace"` open closes only the link editor, and an outside press in the text closes it without moving the caret back. At 390 px touch width the input is 16 px, controls are at least 44 px high, and the panel stays above a keyboard-shrunk visual viewport.
- **Docs image options.** Precondition: a Doc with an image is open at `/edit/<id>`; insert one with
  `button "Image"` and a PNG if needed. Click the image's `.doc-image-frame`: `toolbar "Image settings"`
  appears `12px` above the frame with height `40`, paragraph tops do not move, focus stays in the editor,
  and `dialog "Image details"` is closed. `button "Align image right"` presses and keeps focus; reload
  keeps `data-alignment="right"`. `button "Image details"` opens `dialog "Image details"` with
  `textbox "Image alt text"` focused; edit alt text, caption, link and `Image width`, use
  `button "Apply image details"` and `button "Apply width"`, reload to confirm the figure and width, and
  press Escape to return focus to `button "Image details"`. `button "More image actions"` lists
  `Open full size`, `Copy image link` and `Download image`; copying shows `Image link copied.` in the toast
  region with no `.doc-notice`, and Escape returns focus to More. Scroll so the image top is inside the
  scroller: the bar moves below the figure; scroll a tall image through the scroller: the bar pins `8px`
  inside its top and covers at most the bar height; scroll the image fully away: the bar is hidden while
  the image stays selected. Shift+Tab from the editor reaches More, Left and Right wrap, Escape returns to
  the editor. At 390px touch and 820px touch the bar is `52px` high, fields are `16px` text and `44px`
  high, menu rows are `44px` high, and 390px collapses alignment to `button "Image alignment: <alignment>"`
  and Details to an icon. A commenter sees enabled `button "Comment on image"`, which opens `textbox "New comment"`;
  a reader sees it disabled with `You cannot comment on this document`; both see disabled Align, Replace,
  Remove and Details fields with the viewing reason, and More still works. Delete the image or restore the
  fixture afterwards.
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
- Docs presence needs a format 2 Doc with a current revision; any other artifact kind shows the
  generic unsupported document type message instead. The two-session, MCP and permission path is also covered by
  `NODE_ENV=development bun --env-file=.env.local test --timeout 120000 ./test/doc-d3-presence-browser.integration.test.ts`.
- The Docs history panel is a right overlay; close it with **Close version history** before clicking
  editor blocks that fall under it. Named versions and restores mutate the synthetic fixture, so
  re-run `seed-doc-fixture.mjs` afterwards. The filter selects are native HTML selects, so the
  verify-dashboard `select` command does not change them; dispatch a change event with `eval`.
