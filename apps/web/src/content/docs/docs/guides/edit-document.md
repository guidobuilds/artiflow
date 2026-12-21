---
title: Edit a document in the browser
description: Change a Doc in the Artiflow editor, follow autosave and live collaboration, use Docs v2 blocks and tables, and recover from a save conflict.
quadrant: how-to
reader: user
sidebar:
  order: 2
next:
  link: /docs/guides/comment/
  label: Comment on an artifact
---

A **Doc** opens in the dashboard editor. A Docs v2 document uses the structured editor described
first; a legacy Markdown document keeps the previous editor, described under **Legacy Markdown
editor**. The save states, collaboration and conflict rules apply to both.

## Prerequisites

- A Doc in your library. To create one, see
  [Create an artifact with your agent](/docs/guides/create-with-agent/).
- Edit access. The owner and an account invited with **Can edit** can change it. A **Can comment**
  account cannot change the draft but can comment and, in a Docs v2 document, propose suggestions in
  **Suggesting** mode. A **Can view** account reads the document only.

## Edit a Docs v2 document

1. Open the library and choose **Open** on the Doc, or click its card. The Docs v2 editor opens on the
   document, with the mode buttons **Editing**, **Suggesting** and **Viewing** in the top bar.
2. Stay in **Editing** to change the draft. The save indicator reads `Saving…` and returns to `Saved`
   when the draft and the published revision agree. The connection indicator reads `Connected`; if the
   connection drops it reads `Offline`, the save state reads `Unsaved changes`, and **Reconnect**
   appears.
3. Write in the page. Paragraphs are created as you type; **Insert** in the tools bar, `/` at the
   start of a line or a block selection opens the block menu: Text, headings, Quote, Bullet list,
   Numbered list, Task list, Callout, Toggle, Date, Mention, Local select, Code block, Mermaid
   diagram, Math block, Table, Index, Image and Divider. Select text to format it, add links or
   comment on it.
4. Open **Toggle side panel** for the tab list, the heading **Outline**, the insertable **Index** and
   **Search and replace**. Choose **Add tab**, rename, duplicate, move, delete or recover a tab from
   the **Deleted tabs** list. Choose a heading to jump to it, move its section, or insert a reference.
   Choose the index levels and scope, then **Insert index**. For search, type `Search text`, move with
   **Previous match** and **Next match**, or fill `Replace with` and choose **Replace all** (protected
   blocks are skipped; **Undo** reverts the whole replacement).
5. For a table, select a cell and choose **Table actions** to insert or move rows and columns, merge
   or split cells, set column widths or copy the table as Markdown or TSV. Choose **Table data** to set
   a column's label, type, formula and aggregation, add filters or sorting, paste TSV and edit values;
   calculation errors appear in the panel.
6. For an image, choose **Insert image** and pick **Image file**, **Image URL** or **Authorized
   asset**, then set its alt text, caption, link, width and alignment in the image settings panel.
   Use the image handle to resize it, **Copy image link**, **Download image** or **Replace image**.
7. Switch to **Suggesting** to propose edits without changing the draft. Typing in Suggesting mode
   creates a proposal that is sent when you pause; review proposals in **Show suggestions** and see
   [Review a suggested edit](/docs/guides/suggestions/).
8. Select one or more blocks and use **Block selection actions** to duplicate or delete them, or
   choose **Protect from MCP edits** / **Unprotect from MCP edits**. Protection blocks direct agent
   edits; it is recorded in **Version history**.
9. Check the result in a second tab or browser. Both sessions share the document, show the other
   cursor and selection in its own colour, and list the people and the agent session in **Document
   activity**. When an agent writes, choose **Follow** to keep its target in view; click in the editor
   to stop following.
10. Choose **Publish** in the top bar to freeze the current tab as a new published revision. Choose
    **History** to open **Version history**; choose **Save version** to name a snapshot, filter by
    history type, tab, channel or search text, or restore at document, tab, section, block or cell
    scope. See [Restore an earlier revision](/docs/guides/restore-revision/).

![The Doc editor with the floating tools bar, the Tabs button and the comments panel next to the text.](../../../../assets/docs/doc-editor.png)

## Legacy Markdown editor

1. Open the library and choose **Open** on the Doc, or click its card. The legacy editor opens on the
   document, not on a separate viewer.
2. Type in the page. The status button in the top bar reads **Saving** and then **Saved and
   published**. Autosave appends a revision about a second and a half after you stop typing.
3. Use the floating tools bar at the bottom for undo and redo, the text style menu (text, headings,
   quote, code block and divider), bold, italic, strikethrough, code, lists, links, images and
   tables. Select text to reveal the same actions in a floating menu over the selection, with
   **Comment on this** at the end. The zoom at the bottom right steps from 80% to 160%; **1** fits
   the column to the screen. The **Tabs** button at the bottom left lists the document tabs.
4. To check the result, open the same Doc in a second tab or browser. Both sessions share one
   document, the status reads **Saved and published**, the other cursor and selection appear in their
   own colour with the session's name, and the people icons in the top bar show who is here.
5. To see what changed, choose the version button, which reads `vN` and opens the history panel. To
   take a copy, open the title menu and choose **Export**. To answer a colleague, select text and
   choose **Comment on this** or use the comments button in the top bar.

## Verify it worked

- [ ] The save indicator or status button reads **Saved** or **Saved and published**.
- [ ] The version button reads `vN`, one number higher than before you started.
- [ ] Reloading the page shows your text.
- [ ] A second session sees your edit within a moment, without a reload.
- [ ] In Docs v2, **Publish** reports the new version and **History** lists it.

## Troubleshooting

| Symptom                                                                                                                     | Likely cause                                                                                      | Fix                                                                                           |
| --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| **You can view** appears in the status window                                                                               | You are reading a Doc shared with you as **Can view**                                             | Ask the owner to change your role to **Can comment** or **Can edit**                          |
| **Someone changed the same part** appears in the status window and saving stops                                             | Another session or the agent saved a newer revision first                                         | Reload the page, then make the edit again on the current revision                             |
| `Conflict` in the Docs v2 save status                                                                                       | Two sessions changed the same content and neither version was overwritten                         | Keep your version in this tab or load the server version from the conflict panel              |
| `Error` in the Docs v2 save status                                                                                          | The last change could not be saved                                                                | Read the notice, retry the change and reload if it persists                                   |
| **Live collaboration is unavailable right now. Your edits are still saved automatically.**                                  | The live session could not connect                                                                | Keep editing; autosave still runs                                                             |
| **Live collaboration was refused for this document. Your edits are saved automatically only if your permissions allow it.** | The session was refused, for example after access changed                                         | Stop editing and reload; if it persists, ask the owner about your access                      |
| A change disappeared after closing the tab                                                                                  | The last edit was never confirmed                                                                 | Reopen the Doc and make the change again; the browser warns before leaving with unsaved work  |
| A table formula shows a calculation error                                                                                   | The formula references an empty or non-numeric cell, divides by zero or has an invalid column key | Open **Table data**, check the column type and formula error, then fix the reference or value |

## What you cannot change here

- **The artifact type.** The editor has no type switch; the type is fixed at creation.
- **A Page's HTML.** Pages have no browser editor; the agent publishes a new revision.
- **The revision history.** You can restore a version, not delete one.
- **Protection from an agent channel.** Only a signed-in owner or editor changes block protection from
  the dashboard; an agent cannot protect or unprotect blocks.

## Related

- [Docs v2](/docs/artifacts/docs-v2/) lists the blocks, tables, formulas, diagrams, math, images and permissions.
- [Comment on an artifact](/docs/guides/comment/) covers selections, replies and resolving.
- [Use tabs in a document](/docs/guides/tabs/) splits one Doc into separate tabs.
- [Restore an earlier revision](/docs/guides/restore-revision/) undoes a bad save.
- [Export a document](/docs/guides/export/) downloads the current draft.
