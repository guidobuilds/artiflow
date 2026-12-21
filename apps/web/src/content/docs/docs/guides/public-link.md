---
title: Publish a public link
description: Create a read-only link for an artifact, choose its tabs and whether it stays live or pinned, renew it and turn it off again.
quadrant: how-to
reader: user
sidebar:
  order: 9
next:
  link: /docs/guides/restore-revision/
  label: Restore an earlier revision
---

A public link opens one artifact without an account. It is read-only by design and downloads are off
by default. This guide creates a delivery for selected tabs, decides whether it stays live or pinned,
previews it as a recipient, and turns it off again.

## Prerequisites

- The artifact is yours: only the owner creates, renews, edits or turns off its deliveries.
- A decision about what the link shows: the latest saved content with a live notice, or one pinned
  version that keeps its title, resources and content fixed.

## Steps

1. Open **Share…** from the library row menu, or choose the artifact menu then **Share…** in an
   artifact view.
2. Find the public link row. While it is off, it reads **No public link** and carries a **Create public
   link** button. Choosing it opens the **New delivery** panel instead of publishing immediately.
3. Give the delivery an optional **Delivery name**.
4. Select the tabs under **Tabs in this delivery**. The current tab starts selected, and tabs added to
   the document later are never included automatically.
5. Choose **Live link** or **Pinned version**:
   - **Live link** follows the latest saved content and title and shows readers a live notice.
   - **Pinned version** keeps the captured title, selected tabs, resources and one version; choose the
     version under **Version the link stays on**. For a Doc with Docs v2 history, the list offers the
     current saved content and every named version; pinning a named version saves that snapshot for
     the delivery. Newer publications do not change it until you update it on purpose with **Update
     pinned version**.
6. Choose **Preview as recipient** to review the delivery through the public rendering path. The
   preview never creates a link and never shows pending private notes. **Allow downloads** is unchecked
   by default; enable it only when the recipient may download the same authorized projection.
7. Choose **Create link**. The URL is copied to the clipboard and the toast reads **Link copied**.
   **Copy public link** copies it again, including after closing and reopening the window in the same
   browser tab. The server keeps only the hash of the token, so another browser or a new window cannot
   recover an existing address: choose **Renew link** to get a new one.
8. Send the URL. If the clipboard refuses, the address appears in a selectable field under the row.
9. Optionally tick **Show comments to visitors** for a Page or a Doc. It is off by default. A Design or
   a Deck has no such option, and a pinned link never shows comments whatever the option says.
10. To manage more than one delivery, choose **Create another delivery**. The **Public deliveries**
    group lists each active delivery and whether it is **Live** or **Pinned v<n>**. Select one to
    **Edit delivery** (name, tabs, pinned update, follow latest content) or **Preview as recipient**.
    Adding a tab to an existing delivery asks for confirmation before widening its scope.
11. In **Link options**, **Renew link** replaces a link you lost; confirm **The current address stops
    working for everyone who has it.** and choose **Renew**. Rotation keeps the delivery's name, tabs,
    mode and downloads decision.
12. To stop sharing a delivery, choose **Turn off this link**, confirm **It stops working right away
    for everyone who has it.** and choose **Turn off**. The old URL stops resolving immediately.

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
- A Doc delivery lists only its authorized tabs in **Document tabs**, with the current tab marked
  `aria-current="page"`. Internal references to excluded tabs render as plain out-of-scope text, and
  the tab strip stays readable on narrow mobile viewports.
- With **Show comments to visitors** on, a Page or a Doc also shows its existing threads read-only in
  the **Comments** panel, with names but no email addresses. Comments from excluded tabs remain
  hidden. Visitors can never post, edit or resolve. Pinned links never show comments.
- A live Doc link shows the live notice, follows the document's saved draft, including pending edits
  and human corrections to delivered text, with pending placeholders and their labels removed. A
  pinned link shows the pinned notice, its captured title, resources and version; it does not follow
  newer publications, drafts or renames, and never shows comments. For a Docs v2 document, both modes
  render the shared reading model: Mermaid, math, task lists and formula totals show as rendered or
  computed values, images come only from assets authorized for the selected tabs, and internal
  references to excluded tabs become plain text.
- Downloads are off unless the owner enables **Allow downloads** for that delivery. When enabled, a
  Doc shows **Download** with Markdown, HTML, plain text, Word and PDF formats; downloads use the same
  authorized projection, tabs, pinned version and permissions as the page.
- The shell follows the theme stored in the browser. A Design or a Deck stage cannot read that
  storage inside its sandbox, so it follows the system's light or dark preference instead.

A public link does not expire on its own. It stops when the owner turns it off or renews it, or when
the artifact is deleted. A turned-off or renewed link answers the screen **This link was turned off**,
with a **Sign in** action. An unknown token, a deleted artifact or a pinned version that no longer exists
answers the shared **This artifact doesn’t exist** screen. Copies that someone already opened
elsewhere are not recalled, and a delivery never promises to prevent copying.

## Embedding

An owner or an invited person can request the artifact alone, without the bar, the comments and the
title menu, by adding `?embed=1` to the artifact link. A public link ignores the parameter and shows
the public page.

## Verify it worked

- [ ] The row reads **Anyone with the link can view** (or the delivery count) and the toast said
      **Link copied**.
- [ ] Opening the URL in a private window shows the artifact without signing in, with the live or
      pinned notice and only the selected tabs.
- [ ] The visitor has no **Share…**, **Delete…**, edit or comment control, and downloads return 404
      until **Allow downloads** is enabled.
- [ ] Renaming the document changes a live delivery but leaves a pinned delivery's title and content
      unchanged until **Update pinned version**.
- [ ] After **Turn off this link**, the same URL shows **This link was turned off**.

## Troubleshooting

| Symptom                                        | Likely cause                                                                                    | Fix                                                                             |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| The old URL shows **This link was turned off** | The link was turned off or renewed                                                              | Create or renew a link, and send the new URL                                    |
| The URL shows **This artifact doesn’t exist**  | The token is unknown, the artifact was deleted, or its pinned version is gone                   | Create a new link, or ask the owner to restore or share it                      |
| A tab or new tab is missing from the link      | The delivery only includes its explicitly selected tabs                                         | Edit the delivery and confirm the added tabs before saving                      |
| The URL was lost                               | The server stores only the hash, so the address is shown only when created                      | Choose **Renew link** in **Link options** to get a new one                      |
| The link shows an older version                | The link is pinned to one version                                                               | Update the pinned version on purpose, or choose **Follow latest content**       |
| Comments are missing from the link             | **Show comments to visitors** is off, the link is pinned, or the artifact is a Design or a Deck | Turn the option on, unpin the link, or accept that scene links have no comments |
| Downloads return 404                           | **Allow downloads** is off by default                                                           | Enable **Allow downloads** for that delivery                                    |

## Related

- [Share with a person](/docs/guides/invite-people/) invites an account instead of opening a link.
- [How it works](/docs/use/how-it-works/) explains what a visitor can and cannot see.
- [Delete an artifact](/docs/guides/delete-artifact/) removes the artifact and every link to it.
