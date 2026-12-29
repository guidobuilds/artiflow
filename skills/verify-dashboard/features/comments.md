---
routes: ["/edit/$artifactId", "/view/$artifactId"]
---

# Comments

Comments let an owner open a thread anchored to a passage, read its replies, reply to it and start a
new one from the composer or by picking an element in the viewer.

## Sub-features

- `comments-visibility` shows or hides the comment rail and the resolved threads.
- `comments-count` reports the open thread count in the top bar.
- `comments-open` opens a thread from its margin marker and shows its quoted text.
- `comments-reply` adds a reply to an open thread.
- `comments-composer` starts a new comment from the composer.
- `comments-element-pick` starts a comment on a page element from the HTML viewer.
- `comments-doc-panel` opens the comments panel of a Doc, with **Resolved N**, **Unread** and
  **More actions**.
- `comments-doc-people` mentions and assigns people in a Doc from `@`, **Mention** and **Unassigned**.

## How to get to it (user POV)

- Open a document; the `Comments` group in the top bar shows the open count.
- Choose a margin marker (`Open thread by <author>`) to open the thread.
- Choose `Show comments` or `Hide comments` in the rail to toggle visibility.
- Choose `Show resolved comments` to include resolved threads.
- Select text in the editor and choose `Comment` in the `Selection actions` toolbar, or press
  `Ctrl+Alt+M` (`Cmd+Alt+M` on macOS).
- Type a reply in the open thread, or a new comment in the composer.
- In the HTML viewer choose `Comment on an element (C)` and pick an element in the page.

## Driving it with verify-dashboard

Preconditions:

- Doctor reports `ok` and the driver is signed in as the owner.
- `Release notes` exists with its seeded comment thread, and its id is resolved with
  `node scripts/verify-dashboard.mjs id "Release notes"`.

- **Reveal the rail.** Show comments before loading the document. Run
  `node scripts/verify-dashboard.mjs goto /edit/<Release notes id>`, then
  `node scripts/verify-dashboard.mjs eval --expr 'localStorage.setItem("artiflow:comments-visible","shown")'`,
  then `node scripts/verify-dashboard.mjs goto /edit/<Release notes id>` again. The `Comments` group
  in the top bar shows `1 open`.
- **Open the seeded thread.** Run
  `node scripts/verify-dashboard.mjs click --role button --name "Open thread by e2e owner"`. A region
  named `Comment thread` appears and contains `Seed thread from the e2e pass` and
  `The first paragraph seeds an e2e comment.`
- **Reply.** Run
  `node scripts/verify-dashboard.mjs fill --placeholder "Reply…" --value "Verified from the map."`
  then `node scripts/verify-dashboard.mjs click --selector 'form.comment-thread-reply-form button[type=submit]'`.
  The thread shows the new reply after it saves.
- **Select text.** With the comment rail hidden (see Gotchas), run
  `node scripts/verify-dashboard.mjs select --text "seeds an e2e comment"`. A
  `Selection actions` toolbar appears with `Bold`, `Italic`, `Strikethrough`, `Inline code` and
  `Comment`; `eval --expr "window.getSelection().toString()"` returns the selected text.
- **Start a comment.** Run
  `node scripts/verify-dashboard.mjs click --selector '.selection-bubble button:has-text("Comment")'`.
  A `New comment` heading appears, a blockquote repeats the selected text, and the textbox named
  `New comment` carries the placeholder `Write a comment…` with the buttons `Cancel` and `Comment`
  (disabled until text).
- **Submit the comment.** Run
  `node scripts/verify-dashboard.mjs fill --placeholder "Write a comment…" --value "New thread from verification"`
  and `node scripts/verify-dashboard.mjs click --selector 'form.comment-thread-draft button[type=submit]'`.
  The new thread appears in the rail and the `Comments` group count goes up.
- **Repeated text.** On a disposable published Doc containing `Una palabra y otra palabra.`, run
  `node scripts/verify-dashboard.mjs select --text palabra --occurrence 2`. Start and submit a comment
  as above. Only the second `palabra` should have a `.comment-marker`. Reload and check again.
- **Edit before a comment.** Comment on `como` in `Hola guido como estas?`. Place the caret immediately
  before `como` and type `caffa `, including the space. Before reloading, check that `como` still has
  the marker, the marker lacks `comment-marker-stale`, and clicking it opens the original thread in
  the margin. Reload and verify the same placement.
- **Doc panel.** On a disposable Doc shared with one more account, choose `Show comments`. A panel
  headed `Comments` says `No open comments`. Select text and choose `New comment`: the composer says
  `On this text`, repeats the quote and has the focus.
- **Doc mention and assign.** Type `Please check @`. A list named `People` opens at the cursor. Type
  part of a name and press Enter: the text shows `@Name`, never a code. Open the combobox
  `Mention someone`, search in `Find a person` and choose: the focus returns to the text. Open
  `Assign comment` and choose a person. On a phone the sheet opens with `Find a person` focused and
  stays above the keyboard. `Ctrl+Enter` or `Cmd+Enter` sends; Enter adds a line.
- **Doc discard.** Type in the composer and press Escape: `Discard comment?` appears with
  `Keep writing` focused. Escape again keeps the text.
- **Doc resolve and delete.** Choose `Resolve thread by <author>`: the thread leaves the list, the
  focus moves to the next thread and `Resolved 1` appears. `More actions for the comment by <author>`
  holds `Edit`, `Copy link` and `Delete`, and Delete asks inside the card.
- **Element pick.** From the HTML viewer (see [viewer.md](./viewer.md)) choose
  `Comment on an element (C)` and pick an element inside the page. The composer opens anchored to the
  picked element.
- **Proof.** Run `node scripts/verify-dashboard.mjs aria comments-thread-open` and
  `node scripts/verify-dashboard.mjs shot comments-thread-open`.

## Gotchas

- Without `artiflow:comments-visible = shown` the rail stays hidden and the margin markers do not
  exist; set it, then reload.
- Toggling visibility is per browser profile, not per artifact, and the profile lives in
  `.runtime/verify/profile` for this driver.
- The reply and composer fields carry screen-reader labels (`Reply to <author>`, `New comment`), so
  the role name is not the placeholder. Target them with `--placeholder`, or by the label name.
- `select` drags the mouse across the text, so the text must be on screen and not covered. With the
  comment rail shown, the margin marker over already-anchored text swallows the pointer and the drag
  selects nothing; hide comments first (`localStorage` key `artiflow:comments-visible` set to
  `hidden`) or select text that has no thread on it.
- `select` takes `--occurrence N` for text that appears more than once and names how many occurrences
  it found when the one asked for is out of range; `--selector` narrows the search root.
- Two buttons on screen say `Comment`, and the rail toggle `Show comments` / `Hide comments` matches
  `--name "Comment"` too because accessible names match as substrings and the driver clicks the
  first match: the rail toggle can win and collapse the rail. Use the selectors in the recipes above
  for the selection-toolbar action and the composer submit, and the same for `Reply`, which also
  matches the rail pill `Open thread by <author>`.
- A new comment is written against the last published revision: while the passage lives only in the
  draft, the server answers `400 invalid_anchor` and the composer shows the alert `The source changed.
Select the text again; your comment is kept here.` Publishing waits for a quiet window of 10
  minutes (or 100 pending operations), so comment on text that is already published, or wait for the
  publish first.
- The composer's textbox has the screen-reader label `New comment`, so target it by `--placeholder`
  or by that label rather than by the placeholder text.
- The composer only exists while a draft is open: select text in the editor or pick an element in the
  viewer first. There is no empty composer on a fresh page.
- A comment anchored to a passage needs the passage rendered in the editor; the seeded paragraph is in
  `Release notes`, so a different document has no anchor to open.
- Comments written during a proof are real data. Delete them or run the proof against `Scratch doc`.
