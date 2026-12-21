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
2. The panel lists versions newest first, with **Current version** on the live one. Choose **View
   version N** to read an older one; the editor opens it read-only, with **Back to the current
   version** in the top bar.
3. Choose the restore action on that version, labelled **Restore version N**.
4. Confirm **Restore version N as a new version?**. With unsaved edits the question adds **This
   discards your unsaved local edits.**. In a live session it adds **Everyone editing this document
   sees it immediately.**
5. The content is appended as a new version. Earlier versions stay in the list.

### Restore a Docs v2 version

1. Open the Doc in the editor and choose **History** in the top bar to open **Version history**.
2. Type a **Version name** and choose **Save version** to keep a named snapshot of every tab. Every
   edit also records an automatic version with its actor and channel.
3. Filter the list by **History type** (named versions, automatic versions or protection changes),
   **History tab**, **History channel** or the **Search history** box.
4. Choose **Restore document**, **Restore tab**, **Restore block**, **Restore section** or **Restore
   cell** on a version. Restoring a block, section or cell copies only that scope, so compatible later
   edits elsewhere stay in place.
5. The restore appears as a new automatic version. Comments anchored to surviving content stay
   attached, and current permissions and block protections are kept: an old protection that was removed
   is never restored. The history panel records protection changes with the person and channel that
   made them.

The Docs v2 history has no visual comparison. Agents use `document_v2_history`,
`document_v2_version_create` and `document_v2_restore` for the same versions, filters, granular
restores and idempotent replays.

Automatic Docs v2 versions are retained per document: the newest 100 automatic versions are kept by
default (`ARTIFLOW_DOC_V2_HISTORY_AUTOMATIC_LIMIT`, `1` to `5000`), ordered newest first by creation
time with the version id as a deterministic tie-breaker. Named versions always stay, and an automatic
version referenced by `restoredFromVersionId` of a kept version also stays so restore provenance is not
broken. Retention runs atomically with each edit and named version save; the oldest unreferenced
automatic versions are removed, so they can no longer be restored and answer `version_not_found`.
Pruning never changes draft content, permissions, block protections, protection history or published
revisions.

### Restore a Page

1. Open the Page in the viewer and choose the version button in the top bar to show **Version
   history**, then choose an older version (**View version N**).
2. The page opens the older version read-only; the version button reads **Viewing version N. Open the
   history** and **Back to the current version** appears beside it.
3. Choose **Restore version N** in **Version history**. The Page is published again as a new version
   and the viewer returns to it.

### Restore a Design or a Deck

1. Open the Design on its canvas, or the Deck on its deck screen, and choose the version button in the
   top bar to show **Version history**.
2. Choose an older version (**View version N**). The canvas or deck opens it read-only; the version
   button reads **Viewing version N. Open the history** with **Back to the current version** beside
   it.
3. Choose **Restore version N** in **Version history**. The content is published again as a new
   version.

A Design with unpublished draft changes refuses the restore so it cannot discard them. Publish or reset
the draft first, then restore.

![The Doc editor with the Version history panel open, listing v1 as the current version.](../../../../assets/docs/doc-version-history.png)

## Compare two versions

A Design or a Deck with at least two publications offers **Compare version N with the current one**
in **Version history**. The comparison page shows the two revisions side by side, titled with the
version number and date and `vN, current`, with **Previous** and **Next** between the slides or
artboards. The top bar keeps **Back to the current version**, which leaves the comparison.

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
