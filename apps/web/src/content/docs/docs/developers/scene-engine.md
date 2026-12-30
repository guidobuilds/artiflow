---
title: Inside the Design and Deck engine
description: How scenes are stored, edited without conflicts, previewed and served, and how a Deck differs from a Design.
quadrant: explanation
reader: developer
next:
  link: /docs/developers/sandbox-engine/
  label: Inside the Page sandbox
---

A Design is a scene: a set of frames, called artboards, laid out on a canvas. Each artboard carries
its own HTML, so a scene stores every screen it shows. The agent path edits the scene through
`scene_outline`, `scene_read` and `scene_apply`; the dashboard edits the same scene through the canvas
autosave and a narrower artboard write.

Design and Deck are the two scene kinds. Everything up to [What differs in a Deck](#what-differs-in-a-deck)
applies to the shared format and to the Design canvas.

## The scene format

`packages/domain/src/scene/scene.ts` owns the format. `SCENE_FORMAT_VERSION` is 2, and the current shape is:

| Field           | Meaning                                                                                                                    |
| --------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `formatVersion` | The scene format version, currently 2.                                                                                     |
| `frames`        | The artboards: id, name, geometry, nodes, optional `html`, `mode`, `page`, `locked`, `overrides`, `delivery` and `source`. |
| `nodes`         | Canvas-level nodes outside any frame, such as notes and annotations.                                                       |
| `pages`         | Named groups of frames, so one Design can hold several screens.                                                            |
| `guides`        | Column, row or grid guides.                                                                                                |
| `system`        | The design system: colour, type and spacing tokens plus components.                                                        |
| `delivery`      | The handoff state: `startFrameId` and `notes`.                                                                             |

The caps in the same file protect the render and the viewer:

| Cap                  | Value                                                |
| -------------------- | ---------------------------------------------------- |
| Frames               | 200 (`SCENE_MAX_FRAMES`)                             |
| Nodes                | 2000 (`SCENE_MAX_NODES`)                             |
| Node depth           | 2 (`SCENE_MAX_DEPTH`)                                |
| Pages                | 40 (`SCENE_MAX_PAGES`)                               |
| Inline artboard HTML | 1 MiB per artboard (`SCENE_MAX_ARTBOARD_HTML_BYTES`) |
| Total artboard HTML  | 8 MiB (`SCENE_MAX_TOTAL_HTML_BYTES`)                 |
| Guides               | 24 (`SCENE_MAX_GUIDES`)                              |

An artboard frame carries its own `html` and `mode`, not a pointer to another artifact. A frame that
does refer to another artifact uses `source` with `artifactId`, `revisionId` and `mode`; the viewer
resolves it through `artboards.ts` and the source's access predicate. A deck uses the same format and
orders its frames as slides.

## The MCP write path

An agent creates a NEW Design (kind `"canvas"`) through `artifact_generation_start`, which creates the
artifact, its first revision and the progressive session; its pending canvas reservations are
delivered through `scene_apply` `add_frame`. A deck, an imported canvas or a legacy whole-canvas write
uses `artifact_write` with `kind: "canvas"` or `kind: "deck"`. The validation in `writeArtifact` runs
`readScene` before storage, so an unreadable scene is refused before a row exists. The first write
stores the scene JSON the writer sent; a later freeze writes the canonical scene JSON through
`sceneBytes`.

After creation the agent works with three tools. `apps/api/src/application/scene/read.ts` answers the two
reads and `apps/api/src/application/scene/deliver.ts` applies a batch:

- **`scene_outline`** returns the frame index for the current draft: id, name, node count, bounding
  box, delivery mark, pages, guides, scene version, loose node count and the handoff once delivery is
  marked.
- **`scene_read`** returns one frame, or the canvas-level nodes when `frameId` is omitted. `nodeIds`
  narrows either read, `includeHtml` returns the frame HTML, and `includeElements` returns the element
  tree of an inline artboard.
- **`scene_apply`** applies one batch of id-addressed operations. The input carries `baseSeq` and
  `idempotencyKey`; the operations include frame and node changes, page changes, `edit_artboard`,
  `set_scene_delivery`, `set_system`, `apply_component`, `remove_component` and `replace_scene`.

`scene_apply` publishes as it applies. The tool calls `deliverScene` in
`apps/api/src/application/scene/deliver.ts`, which passes `publishNow: true` to
`applyOperationsAndFreeze`. The reply reports the new `seq`, `applied`, `published`, `revisionId`,
`publishedSeq`, `publish`, the computed `boxes`, the `violations` and, when the batch changed frame
HTML, the `frames` list with each new `htmlSha256`.

The HTTP surface is `apps/api/src/routes/v1/scene.ts`: `GET /api/v1/artifacts/:id/scene/outline`,
`GET .../scene/read`, `GET .../scene/system` and `POST .../scene/apply`. Each route parses the same
Zod input from `packages/contracts/src/scene-operations.ts` and calls the same handlers from
`apps/api/src/application/scene/handlers.ts`, so an HTTP client and an MCP client cannot drift.

## How the dashboard opens a Design

`/canvas/<artifactId>` is `CanvasEditorPage` under `apps/dashboard/src/canvas/`. It reads the draft with
`getScene` from `apps/dashboard/src/canvas/scene-api.ts`, which calls `GET /api/artifacts/:id/scene` in
`apps/api/src/routes/scene.ts`. The response contains:

```json
{
  "kind": "canvas",
  "artifactId": "<uuid>",
  "seq": 12,
  "publishedSeq": 11,
  "revisionId": "<uuid>",
  "scene": { "formatVersion": 2, "frames": [] }
}
```

`parseSceneDraft` validates the shape and the scene. `useSceneSession` then constructs a
`SceneAutosave` in `apps/dashboard/src/canvas/scene-autosave.ts` and retains it per artifact, so
leaving the canvas and returning to it continues the same writer.

## When a canvas edit is written

A drag, a resize or a text gesture is transient until the pointer is released. `SceneGesture` paints
the moving targets directly, and the canvas holds the autosave through `hold()`. Releasing the pointer
calls `commitEdit`, which updates the scene once and releases the autosave. A cancelled gesture, or a
gesture that returns an element to where it started, writes nothing. Pan and zoom never write: the
camera is not part of the scene.

`SceneAutosave.change` marks the writer `unsaved` and schedules a flush after `AUTOSAVE_MS` (1500 ms).
When the flush runs, it sends `saveScene` with the full scene, the sequence the save is based on and a
`requestId`:

```text
PUT /api/artifacts/<artifactId>/scene
{ "scene": { ... }, "expectedSeq": 12, "requestId": "<uuid>" }
```

The route in `apps/api/src/routes/scene.ts` checks access and the request, and calls `editScene` in
`apps/api/src/application/scene/edit-scene.ts`. It validates the scene with `validateScene`, diffs it against
the open draft with `diffSceneOperations`, and calls `applyOperationsAndFreeze` with
`authorKind: "person"`. A sequence that no longer matches answers `409 concurrent_edit` with the
current sequence; nothing is overwritten. A person's save never needs a generation session and never
changes one.

## How a save is confirmed

The response of `PUT /api/artifacts/:id/scene` reports the draft and the publication separately:

| Field            | Meaning                                              |
| ---------------- | ---------------------------------------------------- |
| `seq`            | The draft sequence after the save.                   |
| `publishedSeq`   | The sequence the last published snapshot covers.     |
| `frozen`         | Whether this save wrote a snapshot.                  |
| `applied`        | How many operations the save applied.                |
| `revisionId`     | The revision the save produced, or the current head. |
| `publish`        | `published`, `pending` or `failed`.                  |
| `publishFailure` | The reason a publish failed, or `null`.              |

`parseSavedScene` reads the same fields, and `SceneAutosave.confirmed` updates the state. A save whose
draft was stored answers `200` even when the snapshot failed: the viewer keeps the last published
revision and the status window offers **Unpublished changes** with **Try again**, which calls
`flush(true)` so the stored draft is published without being saved again. `publish: "pending"` means the draft is ahead of the last
snapshot but the freeze threshold or interval has not been reached.

Every save carries a `requestId`. A retry with the same `requestId` is answered from
`documentOperations` with the stored result, so a timeout does not create a duplicate or a false
conflict. A different `requestId` against an older sequence is still a real conflict.

## How an interior edit is saved

An interior edit changes one artboard, not the whole scene. It is a batch of typed operations from
`packages/domain/src/scene/artboard-edits.ts`: patch a style, replace text or markup, change a tag, insert a
piece, duplicate, remove or move an element. Each operation names an element by the path identity the
editor reports.

The browser sends the batch to:

```text
PUT /api/artifacts/<artifactId>/frames/<frameId>/html
{ "ops": [...], "htmlDigest": "<sha256>", "expectedSeq": 12, "opId": "<uuid>" }
```

The route in `apps/api/src/routes/scene.ts` checks the scene kind, the editor permission and the current
revision, and rejects a batch that is not a valid artboard operation list or is over the artifact cap. Then
`editFrameHtml` in `apps/api/src/application/scene/edit-frame-html.ts`:

1. Opens the draft and refuses a frame that holds no HTML.
2. Answers a repeated `opId` with the stored result, and refuses a sequence that is not the current one.
3. Calls `editArtboardHtml` in `packages/domain/src/scene/artboard-frame-edit.ts`, which applies the batch to
   the stored HTML only when `htmlDigest` still matches.
4. Applies the result as one `update_frame` operation through `applyOperationsAndFreeze`, with the
   `opId` as the idempotency key.

A different digest answers `409 stale_artboard` with `currentHtmlDigest`; a newer sequence answers
`409 concurrent_edit` with `currentSeq`. A batch that changes no byte answers `applied: 0` and leaves
the HTML as it was.

The dashboard side is `sendInteriorWrite` in `apps/dashboard/src/canvas/interior-write.ts` and
`useInteriorWrites`. The request times out after `INTERIOR_WRITE_TIMEOUT_MS` (4000 ms). Before a retry,
the editor asks `GET .../frames/<frameId>/html?opId=<opId>` for the receipt: `seq` and `htmlDigest` are
the current draft head, while `opSeq` and `opHtmlDigest` are what the operation itself produced. If the
server recorded the operation as applied, the edit is adopted from the operation's own digest and
sequence instead of applied twice, so a later change by another editor still arrives through the next
scene read. A repeated `PUT` answers the recorded `seq` and `htmlDigest` with the current `headSeq`
beside them. The same `opId` is reused for the retry. The queue lives in
`apps/dashboard/src/canvas/interior-retention.ts`, so it survives a route change inside the tab.

## How an artboard preview is loaded

The dashboard loads every artboard that runs as a sealed page from
`GET /api/artifacts/:id/frames/:frameId/pick` (or the published variant,
`GET /api/artifacts/:id/published/frames/:frameId/pick`). `fetchArtboardPick` in
`apps/dashboard/src/canvas/artboard-source.ts` parses the reply: `html`, `htmlSha256`, `revisionId` and
a per-request `nonce`.

The preview identity is content based, not sequence based. `artboardPreviewKeyOf` in
`apps/dashboard/src/canvas/artboard-preview.ts` builds a key from:

- the design id and the frame id,
- the artboard HTML digest,
- the frame overrides,
- the design system signature,
- the pinned revision, when one is shown.

A save that changes none of those leaves every preview alone, so moving an artboard, selecting it or
zooming restarts no frame. A changed key asks only for the artboards whose identity changed. Two frames
that need the same content share one request through `createArtboardPreviewCache`, and an applied key is
retained. `previewScheduleOf` holds a new key while a gesture is active and applies it when the gesture
ends.

## What happens when the connection drops

The tab keeps its work. `SceneAutosave` keeps an uncertain attempt when a save may have landed but the
answer was a network error, a timeout or a 5xx. The attempt keeps the same `requestId`, the same body
and the sequence it was based on. `resolveUncertain` replays it before any later edit leaves. The
interior channel does the same through its `opId` receipt. `canvas-retention.ts` keeps the writer and
the interior channel alive across a route change, and `installUnloadWarning` asks the browser before
leaving while any edit is unconfirmed.

`scene-reconnect-coordinator.ts` decides what to do with a fresh server read:

- **Clean, newer head:** adopt it, unless a field or canvas text draft is still open. The newer head waits and is adopted when that draft ends.
- **Local work and a newer head:** pause saving and show the choice in the status window.
- **Retryable read failure:** keep the local scene and offer **Retry connection**.
- **Revoked permission:** report read-only; a retry does not turn a refusal into a lost edit.

The status window names the choice instead of a notice under the bar. **Keep in this tab** leaves the
local draft on screen without writing it. **Load from server** confirms first and replaces the canvas;
loading is the only path that discards, and it discards only after a valid read. **Reload** is the
explicit discard in the conflict state.

## How the viewer serves a Design

`sceneView` in `apps/api/src/viewer/views/scene.ts` renders the scene document, and `artifactView` in
`apps/api/src/viewer/artifact.ts` places it inside the sandboxed frame. The scene document itself
declares a content policy:

- `BASE_DOCUMENT_CSP` when the scene has no images:
  `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'`.
- `sceneDocumentCsp(origin)` when the scene has images, which adds `img-src <origin>`.
- When the scene has inline artboards, the policy gains `frame-src data:` and each artboard is a
  `data:` document inside the scene.

Artboards run sealed. The frame gets `script-src 'unsafe-inline'` and its own style, but no network
source. A remote font, image or script inside an artboard renders as missing. The server-rendered
viewer uses the same scene renderer for a Design and a Deck, so the public link and the bearer page
look the same.

## What the Design model does not do

- **No cross-frame elements.** An element belongs to one artboard; reuse across frames is not in the
  scene model.
- **No merge of concurrent scenes.** The newer head is adopted or the local work waits for a decision.
- **No network inside an artboard.** The scene document and the artboard documents both run under a
  no-network policy.
- **No deck editor.** The deck surface presents the published scene; the canvas is the editor for a
  Design.

## What differs in a Deck

A deck is a scene whose frames are slides. It shares the format, the MCP tools and the renderer with a
Design, but it has no editing surface: the deck screen presents the published scene one slide at a
time. The difference is the kind, not a second format.

### Scene and kind

`KIND_CAPABILITIES.deck` in `packages/domain/src/kinds.ts` sets `viewer: "scene"`, `agentWrite:
"replace-document"`, `titleSource: "frame-name"` and `appEdit: false`. `presentsSlides(kind)` is true
only when the kind declares the `slide-point` anchor, which is the deck row, beside `artboard-point`
for the HTML slides it holds.

A deck is created with `artifact_write` and `kind: "deck"`, or through the HTTP `POST /api/v1/artifacts`
with the same kind. The bytes are a scene document, so the validation in `writeArtifact` runs
`readScene` before storage, exactly as it does for a Design. The frames array is the slide order: the
first frame is slide 1, the second is slide 2, and so on.

### The write path

An agent changes a deck with the same scene tools:

- `scene_outline` lists the frames that are slides.
- `scene_read` reads one slide, or the canvas-level nodes when no frame is named.
- `scene_apply` applies frame and node operations and publishes the batch as it applies.

The implementation is `apps/api/src/application/scene/`. `deliverScene` passes `publishNow: true` to
`applyOperationsAndFreeze`, so an applied slide operation is visible in the viewer without a separate
publish call.

The HTTP surface is `POST /api/v1/artifacts/:id/scene/apply` in `apps/api/src/routes/v1/scene.ts`. It
parses the same `sceneApplyInput` schema as the tool and calls the same `deliver` handler with
`authorKind: "agent"`. The outline and read routes are `GET .../scene/outline` and `GET .../scene/read`.

A deck has no `document_apply` path. There is no Markdown draft for slides and no tag or block model.

### The deck screen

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

### The public link

A public link always goes to the server-rendered `/share/<token>` route, not to the deck screen. The
route in `apps/api/src/routes/sharing.ts` reads the pinned revision if the link has one, otherwise the
current revision, and calls `sceneView`. Because `presentsSlides(kind)` is true, `sceneView` renders
the scene as slides with the deck controller inside the public shell: the left dock lists the
**Slides** and the bottom bar renders **Previous slide**, the counter and **Next slide** as plain
links.

The link is read-only. A public link never shows comment actions on a scene, and
`publicCommentsPlan` does not expose comments for a scene, whatever the `showComments` value of the link says.
The same metadata poll as every viewer applies: the server-rendered page polls
`/share/<token>?meta=1` every 8 seconds and reloads when the revision number or SHA-256 changes. A
pinned link does not poll.

### What a deck does not do

- **No editing surface.** `appEdit: false` sends a deck to `/deck/<id>`, and `openSurfaceOf` maps the
  kind to `deck`, never to `canvas` or the editor. An agent edits the scene; a person presents it.
- **No slide-specific format.** Slides are frames. The scene caps, the page model and the design
  system are the scene caps and models described in [The scene format](#the-scene-format).
- **No deck export route.** The export route in `apps/api/src/routes/export.ts` serves Docs export; a
  deck has no equivalent in the current code.

## Related

- [Design and Deck scene format](/docs/developers/scene-format/) for the format as a reference.
- [MCP tools for Designs and Decks](/docs/developers/mcp-tools-designs/) for the exact `scene_apply` fields.
- [Inside the Docs engine](/docs/developers/docs-engine/) for the draft, operation and freeze engine a scene also uses.
- [Limits](/docs/developers/limits/) for the caps that apply to a scene write.
