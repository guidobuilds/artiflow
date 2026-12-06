---
title: Use tabs in a document
description: Split one Doc into named tabs, switch between them, reorder them and delete one without losing the rest.
quadrant: how-to
reader: user
sidebar:
  order: 4
next:
  link: /docs/guides/pending-sections/
  label: Fill a pending section
---

A tab is a separate part of one Doc. A Doc starts with one tab, and you add more to carry a document
and its appendix, two languages, or two chapters without publishing separate artifacts.

## Prerequisites

- A Doc in your library, opened in the editor.
- Edit access: the owner, or an account the instance gives edit access. A reader sees the tabs
  without the actions.

## Steps

1. Open the Doc. The tab switcher sits above the page and shows the tab you are on.
2. Choose the tab name to open the list and switch tabs. The address keeps `?tab=<id>`, so a link you
   copy opens the same tab.
3. Choose **New tab**. The new tab opens as **Untitled tab** (or **Untitled tab 2**) and asks for a
   name. A tab name is up to 120 characters.
4. Rename a tab from its actions menu: choose **Rename**, or double-click the tab.
5. Reorder tabs with **Move up** and **Move down** in the same menu.
6. To keep the list on screen instead of a pill, turn on **Show on page**. The switch is below the
   list and the choice is remembered in this browser.
7. Delete a tab from its actions menu with **Delete**, then **Delete tab** in the confirmation. The
   confirmation reads: the tab, its document and its saved revisions are deleted for good.

## What a tab keeps

- **Its own draft and published version.** Each tab publishes separately, so one tab can be ahead of
  another, and a comment or a suggestion belongs to the tab it was made on.
- **Its own name.** The first tab is `main` and shows **Main** until you rename it.
- **Its own revisions.** Deleting a tab removes the revisions that only that tab published; the
  artifact, the other tabs and their revisions stay.

Two rules protect the list: the main tab cannot be deleted, and a Doc keeps at least one tab. The
delete action is disabled, with that reason, when either rule applies.

## Verify it worked

- [ ] The tab switcher lists the new tab with the name you gave it.
- [ ] Switching tabs changes the text, and the address shows a different `?tab=` value.
- [ ] Copying the address and opening it in a new tab lands on the same tab.
- [ ] The version badge for each tab matches that tab's own history.

## Troubleshooting

| Symptom                                                          | Likely cause                                  | Fix                                                                     |
| ---------------------------------------------------------------- | --------------------------------------------- | ----------------------------------------------------------------------- |
| **Delete** is disabled with "The main tab cannot be deleted."    | You are on the first tab                      | Rename or use another tab; the main tab always stays                    |
| **Delete** is disabled with "A document keeps at least one tab." | This is the only tab                          | Add a tab first, or delete the whole artifact                           |
| An old link opens **Main**                                       | The tab in the link no longer exists          | The editor falls back to the main tab; choose the tab from the switcher |
| A tab shows older text than another                              | Each tab publishes on its own                 | Ask the agent to publish the tab you are looking at                     |
| **Export** downloads one tab                                     | **Export** always works on the tab you are on | Switch to the tab you need, then export                                 |

## Related

- [Fill a pending section](/docs/guides/pending-sections/) covers the placeholder blocks inside a tab.
- [Review a suggested edit](/docs/guides/suggestions/) decides a proposal for the current tab.
- [Edit a document in the browser](/docs/guides/edit-document/) covers autosave and conflicts.
