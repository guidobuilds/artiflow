---
title: Deck
description: What a deck artifact is, how its slides work, how it is presented, and what it does not do yet.
quadrant: reference
reader: user
sidebar:
  order: 4
next:
  link: /docs/guides/editing/
  label: Edit and revise
---

A deck is a versioned scene of frames and nodes with an order and a way to present it: the frames are
slides, in array order. It is the shape a [canvas](/docs/artifacts/canvas/) used before artboards started
carrying their own HTML, and it stays its own format: a deck slide holds nodes, an inline artboard, or
both. A signed-in open goes to `/deck/<artifactId>`, one slide at a time, and keeps `?frame=` and
`?revision=`. A pinned revision opens read-only, and the Revisions menu switches and restores versions as
it does on a [canvas](/docs/artifacts/canvas/). A public link and an embed stay on the viewer.

## What is different from a canvas

- **One slide at a time, with a counter.** The viewer shows `3 / 12` and nothing else competes for the
  screen.
- **Navigation built for presenting.** Forward and back with the arrow keys, page up and down, space and
  shift-space, by clicking the controls, or by opening `?frame=<slide-id>`. The index strip exists but
  starts hidden behind a toggle, because a presentation is not a workspace.
- **No zoom or pan.** A slide is meant to fit the screen; scaling is automatic. A canvas keeps both.
- **Comments use the slide anchor.** A thread carries the slide, the node and a point normalized inside
  that node, so a pin follows the node when it moves.

## What a deck shares with a canvas

The scene format and its validator, the image lane and its one-origin policy, the sandbox, the
operation log, the draft and the published snapshot, and the agent tools: a deck is published and
edited by the same `scene_apply` / `scene_outline` / `scene_read` path a canvas uses.

## What it does not do yet

- **No editor screen.** A person can present a deck and an agent can edit it by operation, but the
  dashboard screen for editing a deck is not there.
- **No file export, and none planned.** A deck is presented in the app. If you need a file, print from
  presentation mode with the browser; there is no PDF pipeline behind it.
- **No transitions, templates or speaker notes.** Slides are frames, nothing more.
