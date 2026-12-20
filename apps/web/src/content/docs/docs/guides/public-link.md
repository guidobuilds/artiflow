---
title: Publish a public link
description: Create a read-only link for an artifact, choose the version it shows, renew it and turn it off again.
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

- The artifact is yours: only the owner creates, renews or turns off its link.
- A decision about what the link shows: the latest publication, or one version that stays fixed.

## Steps

1. Open **Share…** from the library row menu, or choose **Share** in the top bar in any artifact view.
2. Find the public link row. While it is off, it reads **No public link** and carries a **Create public
   link** button.
3. Open **Link options** under the row and choose one:
   - **Follow the latest publication** keeps the link on the current version.
   - **Stay on one version** pins it. Choose the version from the select.
4. Choose **Create public link**. The URL is copied to the clipboard and the toast reads **Link
   copied**. While the window stays open, **Copy public link** copies it again. The server keeps only
   the hash of the token, so a new window cannot copy an existing address again: choose **Renew link**
   to get a new one.
5. Send the URL. If the clipboard refuses, the address appears in a selectable field under the row.
6. Optionally tick **Show comments to visitors** for a Page or a Doc. It is off by default. A Design or
   a Deck has no such option, and a pinned link never shows comments whatever the option says.
7. In **Link options**, **Renew link** replaces a link you lost; confirm **The current address stops
   working for everyone who has it.** and choose **Renew**.
8. To stop sharing, choose **Turn off this link**, confirm **It stops working right away for everyone
   who has it.** and choose **Turn off**. The row returns to **No public link** and the old URL stops
   resolving.

![The Share window after the link is active: the row reads Anyone with the link can view, Show comments to visitors is ticked, and Link options is expanded, showing This link follows the latest publication and Renew link.](../../../../assets/docs/share-public-link.png)

## What a visitor gets

- A Page, a Doc, a Design or a Deck rendered read-only in the shared shell: the **artiflow** logo, the
  title menu, the **You can view** status, the version as a plain fact (`v1`, `v2` and so on),
  **Sign in** and **Play** (**Read full screen** on a Doc). There is no way back to the app and no
  version history.
- Play and navigation follow the type. A Doc reads full screen; a Page plays with **Reload page**;
  a Design plays one screen at a time with **Restart from the first screen**, **Phone width** and
  **Desktop width**; a Deck steps with **Previous slide** and **Next slide**. The bottom left dock
  opens **Shortcuts** on a Page and **Pages and layers** or **Slides** on a Design or a Deck, and the
  right dock zooms from 50% to 150%. Everything except zoom and full screen works as plain links, so
  the content stays readable with JavaScript off.
- With **Show comments to visitors** on, a Page or a Doc also shows its existing threads read-only in
  the **Comments** panel, with names but no email addresses. Visitors can never post, edit or
  resolve.
- A live Doc link follows the document's saved draft, including pending edits and human corrections to
  delivered text, with pending placeholders and their labels removed. While an agent generation
  session owns the view, public generation shows delivered sections by default: a human correction to
  a delivered block appears live, splitting a delivered paragraph keeps both halves live, while a human
  note inside a never-delivered placeholder and independent new blocks stay out
  until an authorized publication after the session closes. The optional generation flag only turns
  the live script and generation endpoints off; the safe projection still applies. A pinned link shows
  the pinned version, with a banner that says so. It does not follow newer publications or the draft
  and never shows comments.
- The shell follows the theme stored in the browser. A Design or a Deck stage cannot read that
  storage inside its sandbox, so it follows the system's light or dark preference instead.

A public link does not expire on its own. It stops when the owner turns it off or renews it, or when
the artifact is deleted. A turned-off or renewed link answers the screen **This link was turned off**,
with a **Sign in** action. An unknown token, a deleted artifact or a pinned version that no longer exists
answers the shared **This artifact doesn’t exist** screen. Copies that someone already opened
elsewhere are not recalled.

## Embedding

An owner or an invited person can request the artifact alone, without the bar, the comments and the
title menu, by adding `?embed=1` to the artifact link. A public link ignores the parameter and shows
the public page.

## Verify it worked

- [ ] The row reads **Anyone with the link can view** and the toast said **Link copied**.
- [ ] Opening the URL in a private window shows the artifact without signing in.
- [ ] The visitor has no **Share…**, **Delete…**, edit or comment control.
- [ ] After **Turn off this link**, the same URL shows **This link was turned off**.

## Troubleshooting

| Symptom                                        | Likely cause                                                                                    | Fix                                                                             |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| The old URL shows **This link was turned off** | The link was turned off or renewed                                                              | Create or renew a link, and send the new URL                                    |
| The URL shows **This artifact doesn’t exist**  | The token is unknown, the artifact was deleted, or its pinned version is gone                   | Create a new link, or ask the owner to restore or share it                      |
| The URL was lost                               | The server stores only the hash, so the address is shown only when created                      | Choose **Renew link** in **Link options** to get a new one                      |
| The link shows an older version                | The link is pinned to one version                                                               | Create a link that follows the latest publication                               |
| Comments are missing from the link             | **Show comments to visitors** is off, the link is pinned, or the artifact is a Design or a Deck | Turn the option on, unpin the link, or accept that scene links have no comments |

## Related

- [Share with a person](/docs/guides/invite-people/) invites an account instead of opening a link.
- [How it works](/docs/use/how-it-works/) explains what a visitor can and cannot see.
- [Delete an artifact](/docs/guides/delete-artifact/) removes the artifact and every link to it.
