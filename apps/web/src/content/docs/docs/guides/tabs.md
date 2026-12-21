---
title: Use tabs in a document
description: Split one Doc into named tabs, switch between them, duplicate or recover them, and delete one without losing the rest.
quadrant: how-to
reader: user
sidebar:
  order: 4
next:
  link: /docs/guides/pending-sections/
  label: Fill a pending section
---

A tab is a separate part of one Doc. A Doc starts with one tab, and you add more to carry a document
and its appendix, two languages, or two chapters without publishing separate artifacts. Docs v2 and
legacy Markdown Docs share the rules below; the controls differ.

## Prerequisites

- A Doc in your library, opened in the editor.
- Edit access: the owner, or an account the instance gives edit access. A reader sees the tabs
  without the actions.

## Docs v2 tabs

1. Open the Docs v2 document and choose **Toggle side panel** in the top bar. The **Tabs** region lists
   the tabs of the document.
2. Choose a tab name to switch to it. The address keeps `?tab=<id>`, so a link you copy opens the same
   tab. Choose **Add tab** to create an empty tab.
3. Use the tab actions to rename, **Duplicate tab**, move it left or right, or delete it. A duplicated
   tab opens as a copy with fresh node ids and its own draft, so editing one copy never changes the
   other.
4. A deleted tab moves to the **Deleted tabs** list and can be restored with **Recover tab** while it
   is listed. The main tab and the last tab cannot be deleted.
5. Tabs are plain `main` plus a name; the tab id is a short lowercase slug such as `notas`. A copied
   address opens the same tab for anyone with access.

## Legacy Markdown tabs

1. Open the legacy Markdown Doc. The **Tabs** button sits at the bottom left and opens the list above
   it.
2. Choose the tab name in the list to switch tabs. The list stays open until you press **Tabs** again
   or press Esc; on a narrow screen it closes when you choose. The address keeps `?tab=<id>`, so a link
   you copy opens the same tab.
3. Choose **Add tab**. The new tab opens as **Untitled tab** (or **Untitled tab 2**) and asks for a
   name. A tab name is up to 120 characters.
4. Rename a tab from its actions menu: choose **Rename**, or double-click the tab.
5. Reorder tabs with **Move up** and **Move down** in the same menu.
6. Delete a tab from its actions menu with **Delete**, then **Delete tab** in the confirmation. The
   confirmation reads: the tab, its document and its saved revisions are deleted for good. The main
   tab and the last tab cannot be deleted.

## What a tab keeps

- **Its own draft and published version.** Each tab publishes separately, so one tab can be ahead of
  another, and a comment or a suggestion belongs to the tab it was made on.
- **Its own name.** The first tab is `main` and shows **Main** until you rename it.
- **Its own revisions.** Deleting a tab removes the revisions that only that tab published; the
  artifact, the other tabs and their revisions stay.
- **Its own scope in a public delivery.** A public link selects the tabs it includes; tabs added later
  are never added automatically, and a tab excluded from a link stays visible to collaborators with
  access to the Doc.

Two rules protect the list: the main tab cannot be deleted, and a Doc keeps at least one tab. The
delete action is disabled, with that reason, when either rule applies.

## Verify it worked

- [ ] The tab list shows the new tab with the name you gave it.
- [ ] Switching tabs changes the text, and the address shows a different `?tab=` value.
- [ ] Copying the address and opening it in a new tab lands on the same tab.
- [ ] The version badge or history for each tab matches that tab's own history.
- [ ] In Docs v2, a deleted tab appears under **Deleted tabs** and **Recover tab** restores it.

## Troubleshooting

| Symptom                                                          | Likely cause                                  | Fix                                                                                      |
| ---------------------------------------------------------------- | --------------------------------------------- | ---------------------------------------------------------------------------------------- |
| **Delete** is disabled with "The main tab cannot be deleted."    | You are on the first tab                      | Rename or use another tab; the main tab always stays                                     |
| **Delete** is disabled with "A document keeps at least one tab." | This is the only tab                          | Add a tab first, or delete the whole artifact                                            |
| An old link opens **Main**                                       | The tab in the link no longer exists          | The editor falls back to the main tab; choose the tab in the side panel or **Tabs** list |
| A tab shows older text than another                              | Each tab publishes on its own                 | Publish or ask the agent to publish the tab you are looking at                           |
| **Export** downloads one tab                                     | **Export** always works on the tab you are on | Switch to the tab you need, then export                                                  |

## Related

- [Docs v2](/docs/artifacts/docs-v2/) lists the side panel tabs, outline, index and search.
- [Fill a pending section](/docs/guides/pending-sections/) covers the placeholder blocks inside a tab.
- [Review a suggested edit](/docs/guides/suggestions/) decides a proposal for the current tab.
- [Edit a document in the browser](/docs/guides/edit-document/) covers autosave and conflicts.
