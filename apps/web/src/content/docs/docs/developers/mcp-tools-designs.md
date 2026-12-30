---
title: MCP tools for Designs and Decks
description: Arguments, replies and refusals of scene_outline, scene_read, scene_system, scene_apply and asset_upload.
quadrant: reference
reader: developer
next:
  link: /docs/developers/scene-format/
  label: Design and Deck scene format
---

## Scene tools

A `canvas` or `deck` artifact renders a **scene**: versioned JSON. A `deck` scene is frames with nodes,
ordered as slides. A `canvas` scene in format 2 adds **pages**, and each artboard frame carries its own
`html` and `mode` instead of pointing at another artifact, so the scene holds the whole Design. Both
shapes keep the **canvas level**: the loose nodes that belong to no frame and paint on the page itself.
The scene shape, limits and validation rules are in [Design and Deck scene format](/docs/developers/scene-format/).

A new Design is created through `artifact_generation_start`, the required primary creation path for a
new Doc or Design; its pending canvas reservations are delivered through `scene_apply`
`add_frame` on the same artifact. A deck, an imported canvas or a legacy whole-canvas revision arrives
as artifact bytes (`artifact_write` or `artifact_commit` with `kind: "canvas"` or `kind: "deck"` and
the scene JSON as its content), and the three tools below work on the current draft of that artifact. `scene_apply` is the only writer. Any other artifact kind refuses with `wrong_kind` /
`artifact_is_not_a_canvas` and its `kind`, and stored bytes that are not a valid scene refuse every scene
read with `invalid_scene`, the failing `path` and the engine's reason (`malformed_scene`,
`unknown_node_type`, `duplicate_id`, `unsupported_property`, `too_deep`,
`node_limit`, `frame_limit`, `missing_format_version` or `unsupported_format_version`).

### `scene_outline`: the frame index

Input `{ artifactId }`. Returns the pages and frames with their bounds, never the node bodies or the HTML, plus the loose-node count:

```json
{
  "artifactId": "6f1c3f2e-8f4a-4a1d-9d0e-6b0f3a2c9d11",
  "revisionId": "0b7d9c31-2a4e-4d6f-8a19-3c5e7f2b1d84",
  "seq": 4,
  "formatVersion": 2,
  "frameCount": 1,
  "looseNodeCount": 0,
  "pageCount": 1,
  "pages": [{ "id": "flow", "name": "Booking flow", "frameCount": 1, "noteCount": 0 }],
  "frames": [
    {
      "id": "pick-time",
      "name": "Pick a time",
      "nodeCount": 0,
      "htmlBytes": 2528,
      "bbox": { "x": 0, "y": 0, "w": 390, "h": 844 }
    }
  ],
  "guides": null
}
```

An artboard whose HTML travels inside the scene adds `htmlBytes`, the size of that HTML, and never
its body; `scene_read` is what delivers the HTML itself. `bbox` is the union of the frame's node
boxes in scene coordinates, so an empty frame or an inline artboard reports its own rectangle. `looseNodeCount` is how many nodes sit on the canvas level, the ones that belong to no frame;
the frame entries are unchanged by their presence. The frame ids it returns are what `scene_read`
accepts; `seq` is the sequence `scene_apply` takes as `baseSeq`.

### `scene_read`: one frame, or the canvas level

| Field             | Type    | Required | Rules                                                                                 |
| ----------------- | ------- | -------- | ------------------------------------------------------------------------------------- |
| `artifactId`      | string  | yes      | 1 to 100 characters                                                                   |
| `frameId`         | string  | no       | 1 to 200 characters; omit it to read the loose nodes                                  |
| `nodeIds`         | array   | no       | 1 to 200 node ids; omitted reads every node                                           |
| `includeHtml`     | boolean | no       | `false` omits an inline artboard's HTML; `true` delivers it even past the read window |
| `includeElements` | boolean | no       | Reads the elements inside an inline artboard, for `edit_artboard`                     |
| `elementId`       | string  | no       | 1 to 200 characters; narrows the read to one element                                  |

Element reads refuse with `not_an_artboard`, `invalid_element_id` or `element_not_in_artboard`.

With a `frameId`, one frame comes back:

```json
{
  "artifactId": "6f1c3f2e-8f4a-4a1d-9d0e-6b0f3a2c9d11",
  "revisionId": "0b7d9c31-2a4e-4d6f-8a19-3c5e7f2b1d84",
  "seq": 4,
  "frame": {
    "id": "checkout",
    "name": "Checkout",
    "x": 0,
    "y": 0,
    "w": 375,
    "h": 812,
    "bbox": { "x": 24, "y": 32, "w": 327, "h": 168 },
    "nodeCount": 1,
    "nodes": [{ "id": "title", "type": "text", "x": 24, "y": 32, "w": 200, "h": 32, "text": "Checkout" }]
  }
}
```

An inline artboard frame (a v2 Design) answers metadata instead of nodes, because its HTML can be up
to 1 MiB: `mode`, `htmlSha256` (the sha256 hex of the HTML) and `htmlBytes`, plus `html` itself. The
HTML comes with the frame only when it fits the 65,536-byte read window; `includeHtml: true` delivers
it anyway and `includeHtml: false` always omits it, so an agent can inspect a proposal without paying
for its body and then ask for the bytes. Nothing else is read: an inline artboard never resolves a
source artifact.

A v1 artboard frame answers its reference and its resolved state instead of nodes: `source` is
`{ artifactId, revisionId, mode }`, and `sourceState` adds the pinned `revisionNumber`, `status`
(`ready`, `unavailable`, `missing` or `not_html`) and the latest `currentRevisionId` /
`currentRevisionNumber` of the source page, so an agent can tell whether the proposal it is looking
at is the newest one without a second guess. A state the reader cannot resolve never fails the read:
the frame comes back with the source it stores and `status: "unavailable"`.

Without a `frameId`, the canvas level comes back as `canvas`, the same envelope the frame read uses:

```json
{
  "artifactId": "6f1c3f2e-8f4a-4a1d-9d0e-6b0f3a2c9d11",
  "revisionId": "0b7d9c31-2a4e-4d6f-8a19-3c5e7f2b1d84",
  "seq": 4,
  "canvas": {
    "nodeCount": 1,
    "nodes": [{ "id": "badge", "type": "rect", "x": 320, "y": 24, "w": 40, "h": 40, "fill": "#f59f00" }]
  }
}
```

`scene_outline` also reports `pageCount`, the `pages` entries with their frame and note counts, and
the `guides` spec (or `null`), so one read tells you how a Design is organized. The canvas level has
no id, name, geometry or `bbox`, because a loose node sits at scene coordinates with nothing around
it. `nodeIds` narrows both replies; an id the chosen level does not hold is `unknown_node`
/ `node_not_in_frame` or `node_not_in_scene` with its `nodeId`.

Node geometry is relative to its frame and `bbox` is absolute; a loose node's geometry is already
absolute scene geometry. One read returns at most **200 nodes** and **65,536 bytes** of frame or canvas
JSON; a wider request refuses with `too_large` / `read_window_exceeds_the_node_cap`
(`{ maxNodes, requestedNodes }`) or `read_window_exceeds_the_byte_cap` (`{ maxBytes, observedBytes }`)
instead of truncating. An absent frame id is `unknown_frame` / `frame_not_in_scene`.

### `scene_system`: tokens and reusable components

Input `{ artifactId }`. Answers the Design's shared system, and who uses it, so a change to the common
definition can be judged before it is made:

```json
{
  "artifactId": "6f1c3f2e-8f4a-4a1d-9d0e-6b0f3a2c9d11",
  "revisionId": "0b7d9c31-2a4e-4d6f-8a19-3c5e7f2b1d84",
  "seq": 4,
  "formatVersion": 1,
  "tokens": [{ "id": "primary", "kind": "color", "name": "Primary", "value": "#ff6a2b" }],
  "css": ":root{--af-color-primary:#ff6a2b}",
  "components": [
    {
      "id": "card",
      "name": "Card",
      "entries": [{ "selector": "#card-title", "textHint": "", "style": { "color": { "token": "primary" } } }],
      "usedBy": [{ "frameId": "checkout", "frameName": "Checkout" }]
    }
  ],
  "dangling": []
}
```

`kind` is `color`, `font-size` or `spacing`, and each value keeps the range every element override
already has: a colour the sandbox accepts, a font size from 6 to 200, a spacing from 0 to 96. `css` is
the declaration the sandbox script injects in every artboard of the Design, so a source page that opts
into `var(--af-color-primary)` follows the system; a page that does not is styled only where a component
or an element override names a token. `usedBy` is the usage registry: the artboards of this scene that
bound each component, by `frameId` and name. `dangling` lists artboards that name a component the system
no longer declares; they render as if it applied nothing. A Design with no system answers `tokens: []`,
`components: []`, `dangling: []` and `css: ""`, and any artifact kind that is not a canvas refuses with
`wrong_kind`.

### `scene_apply`: one atomic batch of operations

| Field            | Type    | Required | Rules                                                                       |
| ---------------- | ------- | -------- | --------------------------------------------------------------------------- |
| `artifactId`     | string  | yes      | 1 to 100 characters                                                         |
| `baseSeq`        | integer | yes      | >= 0, must equal the sequence you read                                      |
| `idempotencyKey` | string  | yes      | 1 to 100 characters; the same key applies once                              |
| `ops`            | array   | yes      | 1 to 50 operations, applied in order                                        |
| `generation`     | object  | no       | optional progressive generation block: `{ sessionId, nextIntent?, close? }` |

Each operation is one of:

| Op                    | Fields                                                                                                                                                                                                                                   |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `add_frame`           | `frame` with `id`, `name`, `x`, `y`, `w`, `h` and either `nodes` or `html` + `mode`, optional `page`, `locked` and `delivery`                                                                                                            |
| `update_frame`        | `id`, and `props` with any of `name`, `x`, `y`, `w`, `h`, `html`, `mode`, `page`, `locked`, `delivery`                                                                                                                                   |
| `edit_artboard`       | `frameId`, `htmlDigest` (64 hex characters, the digest of the artboard HTML you read) and `ops`, element edits whose `kind` is `patch`, `content`, `tag`, `insert`, `duplicate`, `remove` or `move`                                      |
| `remove_frame`        | `id`                                                                                                                                                                                                                                     |
| `reorder_frame`       | `id`, and `index` in the global frame order (`0` is first, the last index the last in `scene_outline.frames`); moves a frame with nodes or HTML, including a locked one, keeps its geometry, metadata and page, and reorders deck slides |
| `add_node`            | `frameId`, and `node` with `id`, `type`, `x`, `y`, `w`, `h` and its fields                                                                                                                                                               |
| `update_node`         | `id`, and `props` with any node property except `id`                                                                                                                                                                                     |
| `move_node`           | `id`, `x`, `y`, optional `w` and `h`                                                                                                                                                                                                     |
| `reorder_node`        | `id`, and `index` inside its frame (`0` is the back, the last index the front)                                                                                                                                                           |
| `remove_node`         | `id`                                                                                                                                                                                                                                     |
| `add_canvas_node`     | `node` with `id`, `type`, `x`, `y`, `w`, `h` and its fields, added to the canvas level                                                                                                                                                   |
| `update_canvas_node`  | `id`, and `props` with any node property except `id`, plus `page` and `annotation`                                                                                                                                                       |
| `move_canvas_node`    | `id`, `x`, `y`, optional `w` and `h`                                                                                                                                                                                                     |
| `reorder_canvas_node` | `id`, and `index` on the canvas level (`0` is the back, the last index the front)                                                                                                                                                        |
| `remove_canvas_node`  | `id`                                                                                                                                                                                                                                     |
| `add_page`            | `page` with `id` and `name`, appended to the design pages                                                                                                                                                                                |
| `update_page`         | `id`, and `props` with `name`                                                                                                                                                                                                            |
| `remove_page`         | `id`; refuses with `page_not_empty` while a frame or note still belongs to it, and with `last_page` for the last page of a v2 Design                                                                                                     |
| `reorder_page`        | `id`, and `index` in the page order (`0` is first)                                                                                                                                                                                       |
| `set_system`          | `system` with `tokens` and `components`, or `null` to remove it                                                                                                                                                                          |
| `set_scene_delivery`  | `delivery` with `startFrameId` and `notes`, or `null` to remove it                                                                                                                                                                       |
| `apply_component`     | `frameId` of an artboard, and `componentId` of a component the scene declares                                                                                                                                                            |
| `remove_component`    | `frameId`, and the `componentId` to unbind from that artboard                                                                                                                                                                            |
| `replace_scene`       | `scene`: the escape hatch that replaces the whole scene, which must keep the document format version                                                                                                                                     |

An artboard is either a frame with `nodes` or an artboard whose HTML travels inside the scene
(`html`, a non-empty UTF-8 document, plus `mode`: `fixed` or `fluid`), never both. `html` and `mode`
are accepted only by a v2 scene: on a v1 scene they refuse with `legacy_format`; a frame that names
both `html` and `nodes` refuses with `artboard_html_conflict`; an empty or ill-formed `html` refuses
with `invalid_artboard_html`; one artboard over 1 MiB refuses with `artboard_html_too_large` and a
scene whose HTML passes 8 MiB with `artboard_total_too_large`. `props.page` moves an artboard between
pages, and `apply_component` on an inline artboard stores the html digest in its overrides.

Node types and their extra fields are `rect` (`fill`, optional `radius`), `text` (`text`, optional
`style`), `image` (`assetId`) and `path` (`d`, optional `fill`, `stroke`, `strokeWidth`). Geometry is
relative to the frame origin, a node may sit outside its frame at any coordinate, and a batch applies
in order. The `_node` operations address a node inside one frame; the `_canvas_node` operations address a
loose node on the canvas level, whose geometry is scene coordinates and whose order is the canvas
painting order. The five canvas operations are the only way to create, move, restack or delete that
level.

Pages, frame locking, annotations, delivery marks, guides and the design system are described in
[Design and Deck scene format](/docs/developers/scene-format/).

While a frame is `locked`, `scene_apply` refuses any change to its name, geometry, `page`, `source`,
`html`, `mode`, node set or node order, node properties or `overrides`, and removing it, with
`frame_locked`. That covers `edit_artboard` on its HTML and `props.page` moving it to another page.
`delivery`, `isInteractive`, `locked` and `reorder_frame` stay allowed, and unlocking and editing or
moving take separate batches.

```json
{
  "artifactId": "6f1c3f2e-8f4a-4a1d-9d0e-6b0f3a2c9d11",
  "baseSeq": 4,
  "idempotencyKey": "checkout-move-card-1",
  "ops": [
    { "op": "update_node", "id": "title", "props": { "text": "Checkout, faster" } },
    { "op": "move_node", "id": "card", "x": 24, "y": 720 }
  ]
}
```

```json
{
  "artifactId": "6f1c3f2e-8f4a-4a1d-9d0e-6b0f3a2c9d11",
  "baseSeq": 4,
  "seq": 5,
  "applied": 2,
  "replayed": false,
  "publish": "published",
  "publishFailure": null,
  "published": true,
  "revisionId": "5c2b9a17-6d4e-4f0a-8b31-2f7d61c4e9a2",
  "publishedSeq": 5,
  "boxes": [
    { "id": "title", "frameId": "checkout", "x": 24, "y": 32, "w": 200, "h": 32 },
    { "id": "card", "frameId": "checkout", "x": 24, "y": 720, "w": 327, "h": 120 }
  ],
  "violations": []
}
```

`boxes` carries the absolute box of every node the batch touched, in scene order, so the result can be
judged without pixels. Every box names the `frameId` it sits in, so a loose canvas node is reported in no
box at all: it has no frame, and its geometry is already absolute scene geometry. Read the canvas level
with `scene_read` and no `frameId` to see the loose nodes a batch added or changed. `violations` is the
scene engine's report on the final scene and is empty today, because a batch that would leave an invalid
scene refuses instead of being applied.

The failure contract is the one `document_apply` has: `concurrent_edit` with `currentSeq` for a stale
`baseSeq`, and `invalid_operation` with `opIndex`, `currentSeq` and the named reason, the scene unchanged.
The named reasons are `unknown_frame`, `unknown_node`, `invalid_arguments`, `non_finite_number`,
`non_positive_size` and the scene validation reasons listed above. The same `idempotencyKey` replays the
same `seq` once. A batch publishes as it applies, so the person sees the change at once: `publish` is
`published`, `revisionId` names the revision the viewer serves and `publishedSeq` equals `seq`. A batch
whose snapshot could not be written answers `failed` with `publishFailure`, and the change stays saved in
the draft without being visible. `pending` appears only while a person's own edits are not yet frozen. A
replay applies nothing and answers the revision the batch already published. The answer also carries
`url`, the absolute link that opens the Design, so a textual client can open what the batch reports.

A live artboard is created or repinned through this tool: `add_frame` or `update_frame` with
`source: { artifactId, revisionId, mode }` (`mode` is `fixed` or `fluid`; `source: null` clears it).
The reference belongs to the frame and no user, so pointing at a page grants nobody access: the
Design revalidates read access every time it is opened. Publishing a newer revision of the page does
not change the artboard; repinning is one explicit `update_frame` for that frame alone.

## Assets

A scene node of type `image` carries an `assetId` and no bytes: the picture is uploaded once, stored by
its digest and referenced from as many artifacts as need it. `asset_upload` is the only tool that stores
it.

### `asset_upload`: store one raster image

| Field           | Type   | Required | Rules                                                                     |
| --------------- | ------ | -------- | ------------------------------------------------------------------------- |
| `artifactId`    | string | yes      | canonical lowercase UUID of an artifact you own                           |
| `contentType`   | string | yes      | 1 to 200 characters; `image/png`, `image/jpeg`, `image/webp`, `image/gif` |
| `contentBase64` | string | yes      | the image bytes, base64                                                   |

```json
{
  "artifactId": "6f1c3f2e-8f4a-4a1d-9d0e-6b0f3a2c9d11",
  "contentType": "image/png",
  "contentBase64": "iVBORw0KGgoAAAANSUhEUgAAASwAAAEsCAYAAAB5fY51AAAAAXNSR0IArs4c6QAAIABJ..."
}
```

```json
{
  "sha256": "9a3f5c1d7e0b2468ac9f1e3d5b7c20468a0e2f4b6d8c0a2e4f6b8d0c2e4a6f8b",
  "sizeBytes": 18432,
  "contentType": "image/png"
}
```

The reply's `sha256` is the digest a scene's `image` node names as its `assetId`, so the same picture is
stored once however many nodes point at it. The server decodes and hashes the bytes itself: re-sending
identical bytes answers the same digest and stores no second object. Content types are trimmed and
lowercased; **svg is refused on purpose** with `unsupported_content_type` / `content_type_not_raster`,
because it is a document that can carry script. The payload is capped at **1,569,792 raw bytes**
(1,533 KiB), the most a 2 MiB MCP request body can carry once base64 and the envelope are counted,
and a bigger image is `too_large` with `{ maxBytes, maxEncodedChars, encodedChars }`: downscale it rather
than send it. A failed store is `artifact_unavailable` / `asset_storage_failed`; an `artifactId` that is
not a canonical UUID is `invalid_artifact_id`, and a missing, foreign or deleted one is `not_found` or
`gone`.

Before an element edit, read the `howto` topic `artboard-editing`; before a token or component change, read `design-system`.
