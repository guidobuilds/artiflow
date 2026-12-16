---
title: Publish a public link
description: Create a read-only link for an artifact, choose the version it shows, rotate it and revoke it again.
quadrant: how-to
reader: user
sidebar:
  order: 9
next:
  link: /docs/guides/restore-revision/
  label: Restore an earlier revision
---

A public link opens one artifact without an account. It is read-only by design. This guide creates a
link, decides which version it shows, and turns it off again.

## Prerequisites

- The artifact is yours: only the owner creates, rotates or revokes its link.
- A decision about what the link shows: the latest publication, or one version that stays fixed.

## Steps

1. Open **Share…** from the library row menu, or choose **Share** in the top bar in any editor.
2. Find **Public link**. While it is off, the status reads **Off** and the dialog says **Only the
   people above can open it.**
3. Under **What the link shows**, choose one:
   - **Follow the latest publication** keeps the link on the current version.
   - **Stay on one version** pins it. Choose the version from the select, labelled **Version N · date**.
4. Choose **Create public link**. The URL appears once with **Copy URL** and the warning **This URL is
   shown once and is never stored. After you dismiss it, rotate the link to get a new one.**
5. Copy the URL and send it. Choose **Dismiss** when you are done; the dialog then shows a masked URL
   and the current setting.
6. Optionally tick **Show comments** for a Page or a Doc. It is off by default. A Design or a Deck has
   no such option, and a pinned link never shows comments whatever the option says.
7. To replace a link you lost, choose **Rotate link**, confirm **Rotate the link? The current URL stops
   working for everyone who has it.**, and copy the new URL.
8. To stop sharing, choose **Revoke link**. The status returns to **Off** and the old URL stops
   resolving.

![The Share dialog after Create public link: the status reads Anyone with it can read, the URL is shown once with Copy URL, and Rotate link and Revoke link sit below.](../../../../assets/docs/share-public-link.png)

## What a visitor gets

- A Page or a Doc rendered read-only, behind a bar that carries the brand and **Focus** only: no title,
  no version, no link back to the app.
- A Design or a Deck in the viewer, one screen or one slide at a time, with no editing tools.
- With **Show comments** on, a Page or a Doc also shows its existing threads read-only, with names but
  no email addresses. Visitors can never post, edit or resolve.
- A pinned link shows the pinned version, with a banner that says so. It does not follow newer
  publications and never shows comments.

A public link does not expire on its own. It stops when the owner revokes or rotates it, or when the
artifact is deleted. A revoked or rotated link answers the screen **This link was turned off**, with a
**Sign in** action. An unknown token, a deleted artifact or a pinned version that no longer exists
answers the shared **This artifact doesn’t exist** screen. Copies that someone already opened
elsewhere are not recalled.

## Embedding

An owner or an invited person can request the artifact alone, without the bar, the comments and the
document menu, by adding `?embed=1` to the artifact link. A public link ignores the parameter and shows
the public page.

## Verify it worked

- [ ] The dialog reads **Anyone with it can read** and shows the link was created.
- [ ] Opening the URL in a private window shows the artifact without signing in.
- [ ] The visitor has no **Share…**, **Delete…**, edit or comment control.
- [ ] After **Revoke link**, the same URL shows **This link was turned off**.

## Troubleshooting

| Symptom                                        | Likely cause                                                                        | Fix                                                                             |
| ---------------------------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| The old URL shows **This link was turned off** | The link was revoked or rotated                                                     | Create or rotate a link, and send the new URL                                   |
| The URL shows **This artifact doesn’t exist**  | The token is unknown, the artifact was deleted, or its pinned version is gone       | Create a new link, or ask the owner to restore or share it                      |
| The URL was lost                               | A link is shown only once when it is created                                        | Choose **Rotate link** to get a new one                                         |
| The link shows an older version                | The link is pinned to one version                                                   | Create a link that follows the latest publication                               |
| Comments are missing from the link             | **Show comments** is off, the link is pinned, or the artifact is a Design or a Deck | Turn the option on, unpin the link, or accept that scene links have no comments |

## Related

- [Share with a person](/docs/guides/invite-people/) invites an account instead of opening a link.
- [How it works](/docs/use/how-it-works/) explains what a visitor can and cannot see.
- [Delete an artifact](/docs/guides/delete-artifact/) removes the artifact and every link to it.
