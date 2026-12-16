---
title: Edit a document in the browser
description: Change a Doc in the Artiflow editor, follow autosave, collaborate live and recover from a save conflict.
quadrant: how-to
reader: user
sidebar:
  order: 2
next:
  link: /docs/guides/comment/
  label: Comment on an artifact
---

A **Doc** opens in a rich-text editor in the dashboard. This guide covers typing, the save states,
live collaboration and what to do when the document moved on without you.

## Prerequisites

- A Doc in your library. To create one, see
  [Create an artifact with your agent](/docs/guides/create-with-agent/).
- Edit access. The owner and an account invited with **Can edit** can change it; a **Can view** or **Can comment** account sees **You can view** or **You can view and comment** in the status window instead of the save state.

## Steps

1. Open the library and choose **Open** on the Doc, or click its card. The editor opens on the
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

![The Doc editor with the floating tools bar, the Tabs button and the comments panel next to the text.](../../../../assets/docs/doc-editor.png)

## Verify it worked

- [ ] The status button reads **Saved and published**.
- [ ] The version button reads `vN`, one number higher than before you started.
- [ ] Reloading the page shows your text.
- [ ] A second session sees your edit within a moment, without a reload.

## Troubleshooting

| Symptom                                                                                                                     | Likely cause                                              | Fix                                                                                          |
| --------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| **You can view** appears in the status window                                                                               | You are reading a Doc shared with you as **Can view**     | Ask the owner to change your role to **Can comment** or **Can edit**                         |
| **Someone changed the same part** appears in the status window and saving stops                                             | Another session or the agent saved a newer revision first | Reload the page, then make the edit again on the current revision                            |
| **Live collaboration is unavailable right now. Your edits are still saved automatically.**                                  | The live session could not connect                        | Keep editing; autosave still runs                                                            |
| **Live collaboration was refused for this document. Your edits are saved automatically only if your permissions allow it.** | The session was refused, for example after access changed | Stop editing and reload; if it persists, ask the owner about your access                     |
| A change disappeared after closing the tab                                                                                  | The last edit was never confirmed                         | Reopen the Doc and make the change again; the browser warns before leaving with unsaved work |

## What you cannot change here

- **The title, the type and access.** The editor has no title field; the owner can choose **Rename**
  in the title menu. Choose **Share** in the top bar to open access for an owner.
- **A Page's HTML.** Pages have no browser editor; the agent publishes a new revision.
- **The revision history.** You can restore a version, not delete one.

## Related

- [Comment on an artifact](/docs/guides/comment/) covers selections, replies and resolving.
- [Use tabs in a document](/docs/guides/tabs/) splits one Doc into separate tabs.
- [Restore an earlier revision](/docs/guides/restore-revision/) undoes a bad save.
- [Export a document](/docs/guides/export/) downloads the current draft.
