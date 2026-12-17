---
title: Deck artifacts
description: How a deck uses the scene format, how slides map to frames, and how the deck screen and the public viewer present the published scene.
quadrant: explanation
reader: contributor
sidebar:
  order: 7
next:
  link: /docs/internals/development/
  label: Development setup
---

A deck is a scene whose frames are slides. It shares the format, the MCP tools and the renderer with a
Design, but it has no editing surface: the deck screen presents the published scene one slide at a
time. The difference is the kind, not a second format.

## Scene and kind

`KIND_CAPABILITIES.deck` in `packages/domain/src/kinds.ts` sets `viewer: "scene"`, `agentWrite:
"replace-document"`, `titleSource: "frame-name"` and `appEdit: false`. `presentsSlides(kind)` is true
only when the kind declares the `slide-point` anchor, which is the deck row, beside `artboard-point`
for the HTML slides it holds.

A deck is created with `artifact_write` and `kind: "deck"`, or through the HTTP `POST /api/v1/artifacts`
with the same kind. The bytes are a scene document, so the validation in `writeArtifact` runs
`readScene` before storage, exactly as it does for a Design. The frames array is the slide order: the
first frame is slide 1, the second is slide 2, and so on.

## The write path

An agent changes a deck with the same scene tools:

- `scene_outline` lists the frames that are slides.
- `scene_read` reads one slide, or the canvas-level nodes when no frame is named.
- `scene_apply` applies frame and node operations and publishes the batch as it applies.

The implementation is `packages/mcp-server/src/scene-tools.ts`, backed by
`apps/api/src/domain/scene/use-case.ts`. `sceneApply` passes `publishNow: true` to
`applyOperationsAndFreeze`, so an applied slide operation is visible in the viewer without a separate
publish call.

The HTTP surface is `POST /api/v1/artifacts/:id/scene/apply` in `apps/api/src/routes/v1/scene.ts`. It
parses the same `sceneApplyInput` schema as the tool and calls `sceneApplyOf` with
`authorKind: "agent"`. The outline and read routes are `GET .../scene/outline` and `GET .../scene/read`.

A deck has no `document_apply` path. There is no Markdown draft for slides and no tag or block model.

## The deck screen

`/deck/<artifactId>` is `DeckPage` in `apps/dashboard/src/deck/DeckPage.tsx`. It loads the published
scene with `getPublishedScene` from `apps/dashboard/src/canvas/scene-api.ts`, which calls
`GET /api/artifacts/:id/published` in `apps/api/src/routes/scene.ts`. That route requires a session or a
bearer token, checks the read predicate, verifies the kind is a scene and returns the scene with an
`access` value of `edit`, `comment` or `view`.

The screen uses the published scene, not the draft. It renders one slide through `DeckSlide` and fits
it with `presentScaleOf` from `apps/dashboard/src/canvas/canvas-present.ts`.

The slide helpers in `apps/dashboard/src/deck/deck-slides.ts` keep the URL and the slide in sync:
`deckSlideIndex` finds the slide for a frame id and falls back to the first slide, `deckSlideOf`
returns it, and `deckStepOf` finds the previous or next slide. A frame id that does not exist falls
back to the first slide.

The controls are **Previous slide**, **Next slide**, **Play**, **Full screen** and **Add comment**.
The left and right arrow keys move between slides, `P` opens Play, `F` toggles full screen inside Play
and `C` starts a comment. Play fills the window with the slide; **Full screen** uses the Fullscreen
API on the stage and the X **Exit** or `Esc` leaves Play. The counter reads `3 / 12` for the current
index and the total.

`VersionHistoryPanel`, fed by `useVersionHistory`, lists published revisions. A pinned revision is loaded with
`getPublishedScene(artifactId, revision)`, shown read-only, and a restore from the owner appends a new
revision. `SceneComments` adds slide comments; the anchor kind is `slide-point`, and an HTML slide also accepts
`artboard-point`.

## The public link

A public link always goes to the server-rendered `/share/<token>` route, not to the deck screen. The
route in `apps/api/src/routes/sharing.ts` reads the pinned revision if the link has one, otherwise the
current revision, and calls `sceneView`. Because `presentsSlides(kind)` is true, `sceneView` renders
the scene as slides with the deck controller inside the public shell: the left dock lists the
**Slides** and the bottom bar renders **Previous slide**, the counter and **Next slide** as plain
links.

The link is read-only. A public link never shows comment actions on a scene, and
`publicCommentsPlan` does not expose comments for a scene, whatever the **Show comments to visitors** option says.
The same metadata poll as every viewer applies: the server-rendered page polls
`/share/<token>?meta=1` every 8 seconds and reloads when the revision number or SHA-256 changes. A
pinned link does not poll.

## What a deck does not do

- **No editing surface.** `appEdit: false` sends a deck to `/deck/<id>`, and `openSurfaceOf` maps the
  kind to `deck`, never to `canvas` or the editor. An agent edits the scene; a person presents it.
- **No slide-specific format.** Slides are frames. The scene caps, the page model and the design
  system are the scene caps and models described in [Design artifacts](/docs/internals/designs/).
- **No deck export route.** The export route in `apps/api/src/routes/export.ts` serves a document
  export for a Markdown document; a deck has no equivalent in the current code.

## Related

- [Decks](/docs/artifacts/deck/) for the reader-facing presentation.
- [Design artifacts](/docs/internals/designs/) for the scene format and the save model.
- [Artifact model](/docs/internals/artifact-model/) for `/artifact/<id>` and public link URLs.
- [MCP tool reference](/docs/api/mcp-tools/) for the exact `scene_apply` fields.
