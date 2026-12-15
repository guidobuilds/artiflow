---
title: Restore an earlier revision
description: Bring back an older version of a Page, Doc or Design, compare versions, and understand what a restore appends.
quadrant: how-to
reader: user
sidebar:
  order: 10
next:
  link: /docs/guides/delete-artifact/
  label: Delete an artifact
---

Every publish, autosave and earlier restore is a version in the artifact's history. Restoring brings an
older version back as a new version, so the change is visible and can itself be undone.

## Prerequisites

- The artifact is yours, or the instance gives your account edit access.
- The artifact has at least two versions.

## Steps

### Restore a Doc

1. Open the Doc in the editor and choose the version button in the top bar, which reads `vN`.
2. The panel lists versions newest first, with **Version N · current** on the live one. Choose **View
   version N** to read an older one; the editor opens it read-only, with **Back to current**.
3. Choose the restore action on that version, labelled **Restore version N**.
4. Confirm **Restore version N as a new version?**. With unsaved edits the question adds **This
   discards your unsaved local edits.**. In a live session it adds **Everyone editing this document
   sees it immediately.**
5. The content is appended as a new version. Earlier versions stay in the list.

### Restore a Page

1. Open the Page in the viewer and choose the version button in the top bar to show **Revisions**,
   then choose an older version.
2. The page shows the older version read-only with a **Viewing revision N** banner.
3. Choose **Restore**. The Page is published again as a new version and the viewer returns to it.

### Restore a Design or a Deck

1. Open the Design on its canvas, or the Deck on its deck screen, and choose the version button in the
   top bar to show **Revisions**.
2. Choose an older version. The canvas or deck opens it read-only with a banner.
3. Choose **Restore**. The content is published again as a new version.

A Design with unpublished draft changes refuses the restore so it cannot discard them. Publish or reset
the draft first, then restore.

![The Doc editor with the Version history panel open, listing Version 1 as current.](../../../../assets/docs/doc-version-history.png)

## Compare two versions

A Design or a Deck with at least two publications offers **Compare** on the pinned version's banner.
The comparison page shows the two revisions side by side, labelled **A** and **B**, with **Back to the
app**, which opens the artifact at the version B shows.

## Verify it worked

- [ ] The version button reads one number higher than the highest version before the restore.
- [ ] The viewer shows the older content.
- [ ] **Version history** still lists the version you restored from.
- [ ] The old version is marked with the date and number it always had.

## Troubleshooting

| Message                                                                                                                                           | Meaning                                                 | Fix                                                               |
| ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- | ----------------------------------------------------------------- |
| **This document changed since you opened it. Reload the page, then restore again.**                                                               | Another save landed after you opened the history        | Reload the Doc and restore from the current version               |
| **This document has edits that are not published yet. Restoring now would discard them, so nothing changed. Publish the document, then restore.** | The Doc has an unpublished draft                        | Let autosave publish, then restore                                |
| **This design has unpublished draft changes, so a restore would discard them. Publish or reset the draft first.**                                 | The Design has a draft ahead of the publication         | Publish the canvas, then restore                                  |
| **Someone published while you were deciding, so this restore was refused. You are being taken to the version that is current now.**               | A newer version won the race                            | Review the current version and restore again if you still want to |
| **That version is not in this artifact's history.**                                                                                               | The version was deleted, for example with its tab       | Pick a version the list still shows                               |
| **Restore** is not offered                                                                                                                        | You are reading the current version, or you cannot edit | Choose an older version; restore is for editors                   |
| **Compare** is missing                                                                                                                            | The artifact is a Page or a Doc, or has one publication | Compare is only for a Design or a Deck with two or more versions  |

## Related

- [How it works](/docs/use/how-it-works/) explains why a restore appends a version.
- [Edit a document in the browser](/docs/guides/edit-document/) covers autosave and conflicts.
- [Use tabs in a document](/docs/guides/tabs/) explains that each tab has its own revisions.
