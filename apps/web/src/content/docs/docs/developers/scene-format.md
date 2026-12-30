---
title: Design and Deck scene format
description: The scene JSON behind Designs and Decks, covering frames, nodes, pages, delivery marks, the design system and limits.
quadrant: reference
reader: developer
next:
  link: /docs/developers/page-sandbox/
  label: Page sandbox
---

A Design (kind `canvas`) and a Deck (kind `deck`) store a scene: versioned JSON. A Deck scene is frames
with nodes, ordered as slides. A format 2 Design scene adds pages, and each artboard frame carries its
own `html` and `mode`, so the scene holds the whole Design. Both shapes keep the canvas level: loose
nodes that belong to no frame. The tools that read and write it are in
[MCP tools for Designs and Decks](/docs/developers/mcp-tools-designs/).

## Frames and nodes

A frame has `id`, `name`, `x`, `y`, `w`, `h` and either `nodes` or `html` plus `mode` (`fixed` or
`fluid`), never both. `html` and `mode` exist only in a format 2 Design. Node types are `rect`
(`fill`, optional `radius`), `text` (`text`, optional `style`), `image` (`assetId`) and `path` (`d`,
optional `fill`, `stroke`, `strokeWidth`). Node geometry is relative to its frame; a loose node uses
scene coordinates.

## Layer names in artboard HTML

An element inside a format 2 artboard's `html` may carry an optional `data-artiflow-name` attribute.
It sets the layer name that **Pages and layers** shows for that element and takes priority over names
derived from the element's accessible label and visible content. The limit is 80 characters; a longer
value is shortened. The attribute does not change what people see on the artboard, its layout or its
behavior.

## Limits

A scene holds at most 200 frames and 2,000 nodes. One artboard's HTML is at most 1 MiB and all
artboard HTML together at most 8 MiB. A stored scene that does not validate refuses every read with
`invalid_scene`, the failing `path` and the reason.

## Organization, handoff and design system

A Design organizes its artboards into **pages** and carries workspace annotations that never
reach the prototype:

- A frame takes an optional `page`, the id of a declared `pages` entry, and an optional `locked`.
  While `locked` is true, the engine compares every locked frame of the base scene with the final
  one: a changed name, position, size, `page`, `source`, `html`, `mode`, node set or node order,
  any native node property, its `overrides`, or a missing frame refuses **the whole batch** with
  `frame_locked` naming the frame, writes nothing, and applies to any batch including
  `replace_scene`, the canvas save and every HTTP or MCP path that uses the engine. `delivery`,
  `isInteractive`, `locked` and `reorder_frame` are not protected changes. The page is compared by
  effective page: equal raw `page` values (including both naming none, so a page reorder or adding
  the first page leaves a frame unchanged) are always equal, and stamping the first page explicitly
  on a frame that had none is not a change. Unlocking is
  explicit: `update_frame` with `locked: false` is accepted, but changing the frame or its nodes
  needs a later batch: the same batch that unlocks and edits or moves is refused. A `replace_scene`
  that copies the document without touching the locked frame is accepted. Content with no `page`
  belongs to the first declared page, so a design without `pages`
  behaves as a single surface, and `remove_page` refuses with `page_not_empty` while the first page
  still holds that implicit content.
- A canvas-level node takes an optional `page` and an optional `annotation`: `kind` is `title` or
  `note`, and `targets` lists the frame ids the annotation explains. A `title` always targets at
  least two artboards; a `note` may target any number, including none. Annotations are hidden in
  Play, and they are never allowed inside a frame. Removing a frame a title explains
  refuses with `invalid_annotation` until the title is retargeted, so the batch never prunes targets
  silently.
- An **artboard** frame takes an optional `isInteractive` boolean that declares the artboard meant to
  be used, not only looked at. It is a mark and never a gate: an absent flag reads as `false`, the
  viewer still offers Play on every artboard, and the flag only drives the `Interactive` mark on the
  artboard bar. It exists on v2 artboard frames only, so `isInteractive` on a node frame or a value
  that is not a boolean refuses with `invalid_interactivity` and its `frameId`, and a v1 scene never
  carries one. Nothing is migrated: `scene_read` answers the flag on the frames that declare it and
  an absent flag stays absent instead of being written back as `false`.
- A Design records what a handoff carries: a frame takes an optional `delivery` of `approved` or
  `exploratory`, and the scene takes an optional `delivery` with `startFrameId` (the frame a
  reviewer opens first, which must name a marked frame of the same scene) and `notes`, at most 2000
  characters. `set_scene_delivery` stores the handoff or removes it with `null`, and
  `update_frame` with `props.delivery` marks one frame or clears it with `null`. A scene delivery
  naming a frame the scene does not hold refuses with `invalid_delivery` and its `frameId`, and one
  naming a frame with no mark, or clearing the mark of the start frame, refuses with
  `delivery_start_frame_unmarked` and its `frameId`, so no batch ever leaves a dangling start frame
  and a start is never silently replaced by another proposal. A frame with no mark is undecided: `scene_outline`
  answers `delivery` on the frames that declare one and, once the design marks a delivery, the
  handoff with its start frame, notes, the tally of approved, exploratory and undecided frames and
  `summary`, the same portable, deterministic text an export embeds, so a textual client can
  restate the delivery without the scene JSON. A design that never marks a delivery keeps exactly
  the reply it answered before. Exporting the copy is an editor action outside MCP:
  `GET /api/artifacts/:id/delivery` answers the manifest and the summary as JSON and
  `?format=html` downloads the sealed copy, both refusing a reader with `forbidden`.
- The scene takes an optional `guides` spec: `kind` (`columns`, `rows` or `grid`), `count` (1 to 24),
  optional `gutter`, `margin` and `color`. Guides are an overlay for the viewer only; they never
  change node geometry and never appear in Play or an export.
- The Design carries an optional **design system**: `tokens` (at most 60) and `components` (at most
  24). A token is `{ id, kind, name, value }` with `kind` `color`, `font-size` or `spacing`, a slug id
  and a value inside the range element overrides already allow, so no arbitrary CSS and no URL ever enters the sandbox. A component is `{ id, name, entries }` with at most 20 entries, each an element
  locator (`selector` or `textHint`) and the same style fields an override carries. `set_system`
  replaces the whole system or removes it with `null`, `apply_component` binds one component to an
  artboard frame and `remove_component` unbinds it; a frame that is not an artboard refuses with
  `invalid_source`. A token inside a style is written `{ "token": "<id>" }` and resolves when the
  artboard renders, so changing a token reaches every proposal that references it while the source
  HTML and its revisions stay untouched. A component is a preset applied inside the sandbox, never
  shared markup: an element edit stored on one proposal wins over the preset for the style properties
  it sets and keeps the rest of the preset for that element, which is how a local adjustment survives a
  change to the common definition while the common definition still updates everything the local edit
  does not fix. Removing a token strips the references it leaves behind, the way removing a component
  unbinds its instances. An entry that names a token the system no longer declares applies nothing for
  that field instead of guessing a value.
