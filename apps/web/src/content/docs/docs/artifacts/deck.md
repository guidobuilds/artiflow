---
title: Decks
description: What a deck artifact is, how to move through its slides and present it, and what it does not do yet.
quadrant: reference
reader: user
sidebar:
  order: 5
next:
  link: /docs/guides/create-with-agent/
  label: Create an artifact with your agent
---

A **Deck** is a sequence of slides. Each slide is a frame in the same scene format a
[Design](/docs/artifacts/canvas/) uses, and the order of the frames is the order of the slides. A Deck
is made for presenting, one slide at a time.

## When to choose a Deck

Choose a Deck when the result is a presentation: a pitch, a walkthrough, a sequence of screens that
should fill the view. Choose a [Design](/docs/artifacts/canvas/) when you need to edit and compare
several artboards on a canvas, and a [Page](/docs/artifacts/pages/) for one screen.

## Present a deck

Opening a Deck from the library goes to the deck screen, not an editor. It shows one slide against the
rest of the window.

- The counter reads `3 / 12`.
- **Previous** and **Next** move one slide, and so do the left and right arrow keys.
- **Present** opens the slide fullscreen. **Exit presentation** leaves it. There is no zoom or pan: a
  slide scales to fit the screen.

![A deck on its deck screen, showing one slide with Previous, the slide counter 1 / 4 and Next.](../../../../assets/docs/deck.png)

## Versions

The **Revisions** menu switches to an earlier published version. A pinned version opens read-only with
a banner and **Back to current**, and the owner can choose **Restore** to publish it again as a new
version. A Deck with two or more publications also offers **Compare**, which shows two revisions side
by side with **A** and **B** labels.

## Comments

Comments on a Deck anchor to a slide, a node on that slide, or a point inside a node. Numbered pins
open their threads, where you can reply, resolve and reopen. A reader sees the threads without the
comment actions.

## The public link

A public link does not open the deck screen. It renders the deck in the viewer, one slide at a time,
with **Back**, **Forward**, a **Slides** list and a counter. It stays read-only and never shows
comments, whatever the **Show comments** option says.

## What it does not do yet

- **No editor screen.** An agent edits a Deck by operation; a person presents it.
- **No file export.** There is no PDF or image export for a Deck; present it in the app.
- **No transitions, templates or speaker notes.** Slides are frames, nothing more.
- **No editing in the public viewer.** A visitor moves between slides and nothing else.

## Related

- [Designs](/docs/artifacts/canvas/) are the canvas form of the same scene.
- [Create an artifact with your agent](/docs/guides/create-with-agent/) shows how to ask for a Deck.
- [Publish a public link](/docs/guides/public-link/) covers visitors and revocation.
