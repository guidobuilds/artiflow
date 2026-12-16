---
title: Pages
description: What an HTML page artifact is for, what its viewer offers, and what the sandbox stops a page from doing.
quadrant: reference
reader: user
sidebar:
  order: 2
next:
  link: /docs/artifacts/markdown/
  label: Docs
---

A **Page** is one self-contained HTML document. Markup, styles and scripts travel in the file, so the
page needs nothing else to render. It is the default artifact type: ask an agent for a page and it
publishes one unless you ask for another type.

## When to choose a Page

Choose a Page when the result is one screen and the content is visual: a report, a dashboard, a
pricing comparison, a one-page explainer. A Page works well for charts and layouts drawn with inline
SVG or CSS.

Choose a [Doc](/docs/artifacts/markdown/) instead when people will edit the text in the browser, and a
[Design](/docs/artifacts/canvas/) when the work has several screens.

## In the viewer

A Page opens in the viewer, not in an editor, with the shared 52 px top bar:

- On the left: the back link, the title menu, the status button and the version button. The version
  button reads `v1`, `v2` and so on and moves when your agent publishes.
- On the right: **Play**, which opens Play and gives the page the whole window; then the **Comments**
  button and, for the owner, **Share**. `P` opens Play, `F` toggles full screen inside it, and `Esc`
  leaves full screen first and then Play; the X **Exit** in the top bar leaves Play at once. An old
  `?view=focus` link opens Play.
- The title menu: **Rename**, **Copy link to this artifact**, **Export** (blocked as **Not available
  for this type yet**), **Reload**, **Shortcuts** and **Delete**. Only the owner sees **Rename**,
  **Delete** and the **Share** button.

The page fills the stage below the top bar, and three bars float over it:

- The bottom bar carries **Reload page (R)** and, for the owner, editor and commenter, **Add comment
  (C)** after a separator. In Play it puts **Full screen (F)** between them, so a viewer keeps
  **Reload page** and **Full screen** with no comment action. **Reload page** loads the same version
  again: scripts and scroll start over, and a comment that is being written keeps its text.
- The bottom left dock carries **Shortcuts (?)**, which opens the shortcuts window: **Reload page**,
  **Add comment**, **Zoom out**, **Zoom in**, **Fit to screen**, **Play**, **Full screen** and **Close
  or exit**.
- The bottom right dock carries the zoom: **Zoom out (⌘−)**, the current percentage (**Back to
  100%**), **Zoom in (⌘+)** and **Fit to screen (1)**. The page runs from 80% to 160% in 10% steps
  and scales the frame itself, so the bars never change size. The zoom is stored apart from a Doc's
  zoom. With a panel open the dock keeps only the percentage, and on a narrow screen the dock is
  hidden. Both docks and the zoom keys stay out of the way during Play, and in full screen the top
  bar and tools bar fade after a moment without activity and come back on a move, a key or a touch.
  Leaving Play keeps the zoom, the reload counter, a draft and an open panel as they were.

A page whose stored HTML has nothing to show (no text, and only styles or the comment bridge) shows
**Nothing here yet** with **Or ask your agent to make it.** for an owner or editor and **It shows up
here as soon as someone adds it.** for anyone else. While the page loads, the frame, the top bar
with the title **Page** and the bottom bar are already there with the skeleton column.

The status button opens a window with the role message (**You can view** or **You can view and
comment**), loading, offline and newer-version notices. A newer published version waiting for a comment
to finish shows there instead of under the bar.

The version button shows and hides **Version history**, which lists the published versions and starts
hidden. Choosing an older one opens it read-only; the version button then reads **Viewing version N.
Open the history** and **Back to the current version** appears beside it. The owner can choose
**Restore version N** in the panel to publish that content again as a new version. **Version history**
stays open in that version; the next open shows the current version again.

## Comments on a page

A comment on a Page attaches to the element you click, or to the point you click. The pin follows the
element when the layout moves it. When the element's text or appearance changes, the thread stays and
is marked **Element changed**. You can reply, resolve and reopen a thread, and see resolved threads
with **Show resolved comments**.

Comment bodies are capped at 4000 characters and a quoted selection at 2000.

## The public link

A public link renders the same page in the same sandbox, inside the shared read-only shell: the
**artiflow** logo, the title menu, **You can view**, the version as a fact, **Sign in** and **Play**,
with **Reload page** in the bottom bar, **Shortcuts** in the left dock and zoom from 50% to 150% in the
right dock. There is no link back to the app and no version history. Visitors cannot comment, edit,
see the version history or learn who else has access.

If the owner turns on **Show comments to visitors**, visitors see the existing threads read-only in
the **Comments** panel, with names but no email addresses. The option is off by default, and a link
that is pinned to one version never shows comments.

## Updating a page

There is no editor for a Page in the dashboard. Ask your agent to publish a new revision with the same
title; the artifact keeps its history and gains a version.

An open page notices a new revision within about eight seconds and reloads. If you are typing a
comment when the new version lands, the page waits: it says **A newer version is published. It will
load after this comment is sent or cancelled.** and reloads once you post or cancel.

If a comment is sent on an older revision, the server refuses it: the page keeps the typed text,
drops the old pin, loads the new version and turns on choosing a place with **The page changed.
Click where you want to comment**. Click the new place to reopen the box with the text and send it.
`Esc` discards the kept text. If the new version cannot load, or cannot take comments, the box stays
open with the text and the error or reason.

## What it does not do yet

- **No in-browser editing.** The source changes only when an agent publishes a new revision.
- **No network.** A page cannot call an API, load a CDN script or stylesheet, fetch a web font, show a
  remote image or read browser storage. A page that depends on one of those renders incomplete.
- **No forms or popups.** Form submission and opening a new window are blocked.
- **No file export.** To keep a copy, print the page from the browser.

## Related

- [Docs](/docs/artifacts/markdown/) are the type to choose when people edit the text.
- [Comment on an artifact](/docs/guides/comment/) walks through a thread from start to resolve.
- [Publish a public link](/docs/guides/public-link/) covers visitors and turning a link off.
