---
title: Edit a document in the browser
description: Change a Doc in the Artiflow editor, follow autosave and live collaboration, use Docs blocks and tables, and recover from a save conflict.
quadrant: how-to
reader: user
sidebar:
  order: 2
next:
  link: /docs/guides/comment/
  label: Comment on an artifact
---

A **Doc** opens in the structured dashboard editor. There is one editor for every Doc; the save
states, collaboration and conflict rules below apply to all of them.

## Prerequisites

- A Doc in your library. To create one, see
  [Create an artifact with your agent](/docs/guides/create-with-agent/).
- Edit access. The owner and an account invited with **Can edit** can change it. A **Can comment**
  account cannot change the draft but can comment and propose suggestions in **Suggesting** mode. A **Can view** account reads the document only.

## Edit a Docs document

1. Open the library and choose **Open** on the Doc, or click its card. The Docs editor opens on the
   document, with one mode selector at the right of the tools bar (`Mode: Editing`) that lists
   **Editing**, **Suggesting** and **Viewing** with what each one does.
2. Stay in **Editing** to change the draft. The save indicator next to the title reads `Saving…` and
   returns to `Saved` when the draft and the published revision agree. If the connection drops it
   reads `Offline`, the save state reads `Unsaved changes`, and **Reconnect** appears. People in the
   tab appear as avatars in the header; when an agent writes, a floating pill at the bottom names the
   section and offers **Follow**. Comments and suggestions are icon buttons with their open counts
   next to the avatars, and **Publish** and **Share** appear for the owner and editors only.
3. Write in the page. Paragraphs are created as you type; **Insert** in the tools bar, `/` at the
   start of a line or a block selection opens the block menu: Text, headings, Quote, Bullet list,
   Numbered list, Task list, Callout, Toggle, Date, Mention, Local select, Code block, Mermaid
   diagram, Math block, Table, Table of contents, Reference to section, Image and Divider. Select text
   to format it, add links or comment on it.
4. The floating **Outline** at the left lists every heading (H1–H6) with the active section marked;
   choose a heading to jump to it, and collapse the outline without moving the page. When there are
   fewer than 200 px free on the left (for example on a tablet) the outline starts folded and
   **Show outline** opens it over the page without moving the text. The folded button stays in the
   corner of the panel: the left one, or the right one in narrow windows where the block actions
   reach the left edge. A long heading is cut with "…" and shows in full on hover. Resizing the window across that
   width folds or restores it on its own, while collapsing or opening it by hand keeps your choice.
   When the Doc has more than one tab the outline groups headings by tab. On a phone the text keeps
   a 20 px margin, the formatting bar scrolls with **Show more formatting**, and the **Tabs** button,
   the outline toggle and the block actions sit in a bottom strip that never covers the page; while
   an agent is writing, its floating pill takes its own space above that strip. Choose the **Tabs**
   button at the bottom left
   to switch tabs; each row's menu renames, duplicates, moves or deletes it, and **Deleted tabs**
   offers **Recover**. Choose the zoom control at the bottom right (or ⌘−, ⌘+, ⌘0) to change the page
   size between 80 % and 160 %. Press ⌘F or Ctrl+F for the floating find and replace box: type
   `Search text`, move with **Previous match** and **Next match**, toggle **Case sensitive**, or fill
   `Replace with` and choose **Replace** for the current match or **Replace all** (protected blocks are
   skipped and **Undo** reverts the replacement). **Insert** offers **Table of contents** (every
   heading level across the whole document) and **Reference to section**; select a table of contents
   to adjust its levels or scope in its contextual settings, and use the heading's block menu for
   **Move section up** or **Move section down**.
5. For a table, select a cell and choose **Table actions** to insert or move rows and columns, merge
   or split cells, set column widths or copy the table as Markdown or TSV. Choose **Table data** to set
   a column's label, type, formula and aggregation, add filters or sorting, paste TSV and edit values;
   calculation errors appear in the panel.
6. For an image, choose **Insert image** and pick **Image file**, **Image URL** or **Authorized
   asset**, then set its alt text, caption, link, width and alignment in the floating image bar:
   **Details** holds alt text, caption, link and width, and the bar aligns, opens, copies the link,
   downloads, replaces or removes the image. Use the image handle to resize it. For a table, choose
   **Table** in **Insert** and pick rows and columns from the grid or type the exact size.
7. Switch to **Suggesting** to propose edits without changing the draft. Typing in Suggesting mode
   creates a proposal that is sent when you pause; review proposals in **Show suggestions** and see
   [Review a suggested edit](/docs/guides/suggestions/).
8. Select one or more blocks and use **Selected blocks** to duplicate or delete them, or choose
   **Protect from MCP edits** / **Unprotect**. Protection blocks direct agent
   edits; it is recorded in **Version history**.
9. Check the result in a second tab or browser. Both sessions share the document, show the other
   cursor and selection in its own colour, and list the people and the agent session in **Document
   activity**. When an agent writes, choose **Follow** to keep its target in view; click in the editor
   to stop following.
10. Choose **Publish** in the top bar to freeze the current tab as a new published revision. Choose
    **History** to open **Version history**; choose **Save version** to name a snapshot, filter by
    history type, tab, channel or search text, or restore at document, tab, section, block or cell
    scope. See [Restore an earlier revision](/docs/guides/restore-revision/).

![The Doc editor with the floating outline on the left, the Mode selector in the tools bar and the Tabs button at the bottom left.](../../../../assets/docs/doc-editor.png)

## Verify it worked

- [ ] The save indicator reads **Saved**.
- [ ] The version button reads `vN`, one number higher than before you started.
- [ ] Reloading the page shows your text.
- [ ] A second session sees your edit within a moment, without a reload.
- [ ] **Publish** reports the new version and **History** lists it.

## Troubleshooting

| Symptom                                                                                                                     | Likely cause                                                                                      | Fix                                                                                           |
| --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| **You can view** appears in the status window                                                                               | You are reading a Doc shared with you as **Can view**                                             | Ask the owner to change your role to **Can comment** or **Can edit**                          |
| **Someone changed the same part** appears in the status window and saving stops                                             | Another session or the agent saved a newer revision first                                         | Reload the page, then make the edit again on the current revision                             |
| `Conflict` in the Docs save status                                                                                          | Two sessions changed the same content and neither version was overwritten                         | Keep your version in this tab or load the server version from the conflict panel              |
| `Error` in the Docs save status                                                                                             | The last change could not be saved                                                                | Read the notice, retry the change and reload if it persists                                   |
| **Live collaboration is unavailable right now. Your edits are still saved automatically.**                                  | The live session could not connect                                                                | Keep editing; autosave still runs                                                             |
| **Live collaboration was refused for this document. Your edits are saved automatically only if your permissions allow it.** | The session was refused, for example after access changed                                         | Stop editing and reload; if it persists, ask the owner about your access                      |
| A change disappeared after closing the tab                                                                                  | The last edit was never confirmed                                                                 | Reopen the Doc and make the change again; the browser warns before leaving with unsaved work  |
| A table formula shows a calculation error                                                                                   | The formula references an empty or non-numeric cell, divides by zero or has an invalid column key | Open **Table data**, check the column type and formula error, then fix the reference or value |

## What you cannot change here

- **The artifact type.** The editor has no type switch; the type is fixed at creation. Any other
  artifact kind opened in the editor shows that the document type is not supported.
- **Sharing and publishing without permission.** Those controls are left out for commenters and
  readers, so only the owner and editors see **Publish** and **Share**.
- **A Page's HTML.** Pages have no browser editor; the agent publishes a new revision.
- **The revision history.** You can restore a version, not delete one.
- **Protection from an agent channel.** Only a signed-in owner or editor changes block protection from
  the dashboard; an agent cannot protect or unprotect blocks.

## Related

- [Docs](/docs/artifacts/markdown/) lists the blocks, tables, formulas, diagrams, math, images and permissions.
- [Comment on an artifact](/docs/guides/comment/) covers selections, replies and resolving.
- [Use tabs in a document](/docs/guides/tabs/) splits one Doc into separate tabs.
- [Restore an earlier revision](/docs/guides/restore-revision/) undoes a bad save.
- [Export a document](/docs/guides/export/) downloads the current draft.
