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

A Page opens in the viewer, not in an editor. The bar above the page carries:

- The title and the version badge, `v1`, `v2` and so on. The badge moves when your agent publishes.
- **Focus**, which gives the page the whole window. The `F` key toggles it and `Esc` leaves it. The
  public link offers the same control.
- **Comment**, which switches the page into comment mode. Press `C` instead of the button if you
  prefer.
- The document menu on the title: **Share…**, **Rename** and **Delete…**. Only the owner sees the
  actions the server allows.

Below the bar, **Revisions** lists the published versions. Choosing an older one shows it read-only
with a **Viewing revision N** banner, **Back to current** and, for the owner, **Restore**. The next
open shows the current version again.

## Comments on a page

A comment on a Page attaches to the element you click, or to the point you click. The pin follows the
element when the layout moves it. When the element's text or appearance changes, the thread stays and
is marked **Element changed**. You can reply, resolve and reopen a thread, and see resolved threads
with **Show resolved**.

Comment bodies are capped at 4000 characters and a quoted selection at 2000.

## The public link

A public link renders the same page in the same sandbox, behind a bar that carries the brand and
**Focus** only: no title, no version and no link back to the app. Visitors cannot comment, edit, see
the version history or learn who else has access.

If the owner turns on **Show comments**, visitors see the existing threads read-only, with names but
no email addresses. The option is off by default, and a link that is pinned to one version never shows
comments.

## Updating a page

There is no editor for a Page in the dashboard. Ask your agent to publish a new revision with the same
title; the artifact keeps its history and gains a version.

An open page notices a new revision within about eight seconds and reloads. If you are typing a
comment when the new version lands, the page waits: it says **A newer version is published. It will
load after this comment is sent or cancelled.** and reloads once you post or cancel.

## What it does not do yet

- **No in-browser editing.** The source changes only when an agent publishes a new revision.
- **No network.** A page cannot call an API, load a CDN script or stylesheet, fetch a web font, show a
  remote image or read browser storage. A page that depends on one of those renders incomplete.
- **No forms or popups.** Form submission and opening a new window are blocked.
- **No file export.** To keep a copy, print the page from the browser.

## Related

- [Docs](/docs/artifacts/markdown/) are the type to choose when people edit the text.
- [Comment on an artifact](/docs/guides/comment/) walks through a thread from start to resolve.
- [Publish a public link](/docs/guides/public-link/) covers visitors and revocation.
