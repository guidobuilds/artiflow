---
title: Decks
description: What a deck artifact is, how to move through its slides and present it, and what it does not do yet.
quadrant: reference
reader: user
sidebar:
  order: 6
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

## Open and play a deck

Opening a Deck from the library goes to the deck screen, not an editor. It shows one slide on the
stage under the shared 52px top bar. The title menu offers **Rename** to the owner, **Copy link to
this artifact**, **Export** (blocked as **Not available for this type yet**), **Reload**,
**Shortcuts** and **Delete**. The owner also sees **Share**; the version button opens the version
history, and an old version adds **Back to the current version**.

The stage fits the slide automatically before its first paint, at every width and while a panel is
open. On a phone the open panel becomes a sheet over the lower part of the screen and the slide
refits into the space above it.

- The floating tools bar at the bottom holds **Previous slide** (`←`), the counter (for example
  `1 / 3`), **Next slide** (`→`) and **Add comment** (`C`). At the first or last slide the arrow is
  grey and explains **This is the first one** or **This is the last one**. A single-slide deck shows
  `1 / 1` with both arrows grey.
- **Slides** at the bottom left opens the read-only list of slides in deck order, numbered with their
  real names. Selecting a row moves to that slide and closes the list; the arrow keys, Home and End
  move through the list, and Escape closes it and returns focus to **Slides**.
- The zoom dock at the bottom right holds **Zoom out** (`⌘−`), the percentage (**Back to 100%**),
  **Zoom in** (`⌘+`) and **Fit to screen** (`1`). Zoom runs from 50% to 150% in 10-point steps, only
  multiplies the automatic fit, and resets to 100% when a Deck opens. An open panel keeps only the
  percentage button. Zooming in enlarges the slide inside a scrollable area; the frame keeps its own
  proportions and comment pins stay on their positions.
- **Play** in the top bar, or `P`, fills the screen with the slide: the top bar turns its Play button
  into the X **Exit**, and the normal bottom bar and docks stay out of the way. The tools bar keeps
  **Previous slide** (`←`), the counter, **Next slide** (`→`), **Full screen** (`F`, **Leave full
  screen** while on) and **Add comment** (`C`). In full screen the bars fade after a moment without
  activity and come back on a move, a key or a touch; on the last slide they stay. `Esc` leaves full
  screen first and then Play, and the browser exits native fullscreen by itself. A Deck with nothing
  to show greys **Play** with **Nothing to show yet**.
- `?` or **Shortcuts** in the title menu lists only the keys that work for your role and the current
  slide. Arrow keys and shortcuts pause while you type, while a menu or dialog is open, and while a
  comment draft is waiting to be sent or cancelled. Changing slide is blocked until you send or
  cancel the draft, with **Send or cancel your comment first** on the arrows.

![A deck on its deck screen, showing one slide with Previous slide, the slide counter 1 / 4 and Next slide.](../../../../assets/docs/deck.png)

## Versions

The version button in the top bar shows and hides **Version history**, which starts hidden and always
shows in an older version. Choosing an older one opens it read-only; the version button reads
**Viewing version N. Open the history** with **Back to the current version** beside it, and the owner
can choose **Restore version N** in the panel to publish it again as a new version. A Deck with two or
more publications also offers **Compare version N with the current one** in the version list, which
shows two revisions side by side, titled with the version number and date and `vN, current`.

## Comments

Comments on a Deck anchor to a slide, a node on that slide, a point inside a node, or an element inside
an HTML slide. Numbered pins open their threads, where you can reply, resolve and reopen. A reader sees
the threads without the comment actions.

**Add comment** (or `C`) starts picking on a normal slide and opens a notice that reads **Click where
you want to comment**. On an HTML slide you pick an element inside the slide. Your comment opens a
composer next to the point; sending or cancelling returns focus to **Add comment** when focus would
otherwise be lost. While the comment permission is loading the action is grey with **One moment**; on
an old version it reads **Go back to the current version to comment**. A reader never sees it.

## The public link

A public link does not open the deck screen. It renders the deck in the shared read-only shell, one
slide at a time: **Play** opens Play, the bottom bar carries **Previous slide**, the counter and
**Next slide** as plain links, the left dock lists the **Slides** and the right dock zooms from 50% to
150%. It stays read-only and never shows comments, whatever the **Show comments to visitors** option
says.

## What it does not do yet

- **No editor screen.** An agent edits a Deck by operation; a person presents it.
- **No file export.** There is no PDF or image export for a Deck; present it in the app.
- **No transitions, templates or speaker notes.** Slides are frames, nothing more.
- **No editing in the public viewer.** A visitor moves between slides and nothing else.
- **No pan tool.** When you zoom past the fitted size you scroll the slide; there is no drag-to-pan.

## Related

- [Designs](/docs/artifacts/canvas/) are the canvas form of the same scene.
- [Create an artifact with your agent](/docs/guides/create-with-agent/) shows how to ask for a Deck.
- [Publish a public link](/docs/guides/public-link/) covers visitors and turning a link off.
