---
title: Canvas
description: What a Design is, how its self-contained scene is shaped, what a person can do on the canvas, and what it does not do yet.
---

A canvas is a **Design**: one self-contained artifact that gathers the proposals of a piece of work.
A Design owns its pages and the HTML of every artboard, so opening it never depends on another
artifact. An agent publishes the scene, and a person opens it in the dashboard to move between pages,
work with artboards, and edit what is inside them. A [Page](/docs/concepts/artifacts/) and a Markdown
document are the other outputs; a [deck](/docs/artifacts/deck/) is the frame-and-node scene presented
as slides.

## The concepts

A Design is built from four things, and each one contains the next:

- **Design** — the artifact. It has a name, an owner, revisions and one scene.
- **Page** — a canvas inside the Design. Every Design has at least one page, created by default, and a
  page groups the artboards that belong together.
- **Artboard** — an HTML view with a rectangle on its page. Web, mobile or anything else: the artboard
  carries its own HTML, so the Design holds it end to end.
- **Element** — anything inside an artboard: a heading, a card, a button, a row. Elements are edited
  one by one, without leaving the canvas.

A Design can also hold notes and canvas-level nodes beside its artboards. They are placed on a page, not
inside an artboard.

## What a scene looks like

A scene is versioned JSON. Format 2 requires the pages a design shows, and an artboard carries its
own document instead of pointing at another artifact:

```json
{
  "formatVersion": 2,
  "pages": [
    { "id": "flow", "name": "Booking flow" },
    { "id": "explore", "name": "Exploration" }
  ],
  "frames": [
    {
      "id": "pick-time",
      "name": "Pick a time",
      "page": "flow",
      "x": 0,
      "y": 0,
      "w": 390,
      "h": 844,
      "mode": "fluid",
      "html": "<!doctype html><html><body><h1>Pick a time</h1></body></html>"
    },
    {
      "id": "confirm",
      "name": "Confirm",
      "page": "flow",
      "x": 470,
      "y": 0,
      "w": 390,
      "h": 844,
      "mode": "fluid",
      "isInteractive": true,
      "html": "<!doctype html><html><body><button>Pay the deposit</button></body></html>"
    }
  ]
}
```

- `mode` is `fixed` (the artboard draws at the width it was authored with) or `fluid` (it reflows at
  the viewport the person picks — 390 or 1280 — inside the same frame box). Nothing is scaled as an
  image.
- `page` names the page the artboard belongs to. A frame without `page` falls under the first page, and
  the editor writes the explicit page the moment the artboard moves.
- `isInteractive` marks an artboard whose controls really work. It is a mark, not a gate: Play stays
  available on every artboard, and the flag only names the intent for the rest of the system.
- A frame may still hold `nodes` instead of `html`. That is the older, node-based frame, and it keeps
  working: it is drawn from its geometry and has no editable document inside.

The scene is validated on the way in, so a bad document is refused with a named reason instead of being
drawn wrong. Unknown properties on a frame are preserved rather than dropped, so a scene written by a
newer client survives a reader that does not know that property yet.

## What travels in a revision

An artboard's HTML belongs to the Design's revision. Three limits keep a scene publishable: **1 MiB per
artboard**, **8 MiB of HTML across the scene**, and the **16 MiB** revision cap. See
[limits](/docs/reference/limits/).

Because the HTML is inline, the bytes a person sees are the bytes that were published. There is no second
artifact to consult, and no permission that has to be re-checked against a source page: the Design's own
access rules cover everything it holds.

## Designs created before format 2

An older Design points its artboards at a page with a `source` (an artifact id and a pinned revision). The
first time such a Design is opened, it is migrated: the HTML of the pinned revision is copied into the
Design, the artboard is unlinked, and a default page is created for frames that had none. The copy runs
with the permissions of the person who opens it, so a source that cannot be read refuses the migration
instead of writing a partial Design. The original page is not deleted: it stays as its own artifact.

Historical revisions keep reading as they were published. Nothing is rewritten in place.

## What a person can do on the canvas

Open a Design from the dashboard and the canvas fills the window. The top bar holds the artiflow mark
(back to the library), the document name and its save state; the name opens the document menu with
Share, Open in viewer, Reload from server and Delete.

**Move between pages.** The pages panel is the only list of pages. It marks the active page and creates
one; rename, reorder and removal live behind that page's own actions button, never for a page that holds
content and never for the last page of a design. A single `Canvas actions` disclosure keeps the rest out
of the way: locking the active artboard, choosing the page a selection moves to, and the layers of the
artboard and of the canvas. Alignment guides are a view menu beside the `?` button, and the kind a design
carries is separate from whether it is shown.

**Select something inside an artboard.** Move the pointer over an artboard and the element under it is
outlined; click and it stays selected with corner handles, while a floating bar offers the actions that
apply to that element. The layer tree lists the same document by nesting, and the two selections follow
each other. Zoom and pan move the outline, the handles and the bar with the artboard.

**Change what the element looks like.** The element inspector edits:

- **Text** — the content of a text element, and the typography it inherits from the artboard;
- **Size** — width and height;
- **Layout** — direction, alignment, gap and padding, for elements that lay out their children;
- **Appearance** — fill, opacity, corner radius, borders (uniform or per side) and a shadow;
- **Export** — a PNG of the selection or of the whole artboard at 1× or 2×.

**Retype text where it sits.** Double-click a text element and edit it in place, with a floating format
bar for weight, colour, links, lists and alignment.

**Add pieces.** A second bar adds a text element, a rectangle, a link over the selection, or wraps the
selection in a stack (flex) or a grid. A new piece is selected as soon as it exists.

**Reorder.** Drag a layer row over another to place it before, after or inside it, or move the selected
element among its siblings with Alt+↑ and Alt+↓. Guardrails keep a move inside what the document can
express: no cycles, no reparenting into a form field or an editable subtree, and a bounded depth.

**Use the artboard.** An artboard is a running page. _Interact_ hands the pointer and the keyboard to it,
so its buttons, inputs and scripts behave like the published page; _Back to editing_ returns the pointer
to the canvas without reloading the document.

**Focus and Play.** The same document is looked at in three modes. **Canvas** places and compares
artboards. **Focus** fills the view with one artboard at 390 or 1280 without the canvas chrome. **Play**
runs one artboard at a time and follows the connections the design declares, with no editing tools,
notes or guides. The mode travels in the viewer URL:

```
/artifact/<design-id>?frame=<frame-id>&view=focus&width=390
/artifact/<design-id>?frame=<frame-id>&view=play&width=1280
/artifact/<design-id>?page=<page-id>
```

`view` accepts `focus` or `play`, `width` accepts `390` or `1280`, `frame` is a frame id of that Design,
`page` is one of its page ids, and `revision` pins a version. A `frame`, `page` or `revision` the
artifact no longer holds is named as missing on its own page, and nothing else is drawn in its place.

## How an interior edit is saved

An interior edit becomes a typed operation against one artboard, never a rewritten document: change a
style, replace the text or its markup, rename a block, insert a piece (text, stack, grid, rectangle or
link), duplicate it, remove it, or move an element into a parent at an index. Each operation names the
element by the path identity the editor reports, and one serializer in the domain applies the batch to the
stored HTML, so the bytes in the draft are the bytes the editor would produce for those operations. The
same vocabulary is what an agent uses to edit an element instead of rewriting the whole artboard:
`scene_apply` takes one `edit_artboard` operation with the frame, the digest of the HTML the edit was
computed from and the same batch of element operations, and the editor and the agent go through one
implementation in the domain, so the bytes cannot drift between them. It is one operation inside the
atomic envelope, so it shares the base sequence, the idempotency key and the publication step of every
other scene write, and its refusals are typed: a different digest answers `stale_artboard` with the
current one, an element operation that fails answers `invalid_artboard_operation` with the artboard
reason, its index and the node it named, and a locked artboard answers `frame_locked`. A batch that
changes no byte reports the same digest and leaves the stored HTML exactly as it was.

The write goes to the artboard rather than the whole scene — `PUT /api/artifacts/<id>/frames/<frame>/html`
with the operations, the draft **sequence** and the **digest of the HTML** the edit was computed from. The
server applies it only when both still match: a newer sequence or a different digest answers a conflict,
and nothing is overwritten. The save state in the top bar says **Saved**, **Saving**, **Not saved** or
**Conflict**. A request that has not answered after four seconds is reported, and before retrying the
editor asks the server for the stored digest: an edit that landed despite the timeout is adopted instead of
applied twice.

Saving an interior edit does not reload the artboard, so the selection, the caret and the scroll of the
document stay where the person left them. A conflict or a reload from the server reads the HTML back from
the draft and keeps the selected element when it still exists.

## How a save is confirmed

A save writes the draft first and publishes a snapshot afterwards, so the two can end differently. The
response of `PUT /api/artifacts/<id>/scene` and of the document save reports both: the **sequence** the
draft was stored at, the **published sequence**, and a `publish` field that says `published` when this save
landed a snapshot, `pending` when the snapshot is not due yet, and `failed` when the draft was stored but
the snapshot could not be written. A save whose draft was stored answers **200** even when the publish
failed: the viewer keeps showing the last published revision, and the top bar says **Draft saved · publish
failed** with a retry that publishes the stored draft without saving it twice.

Every save carries a `requestId` that names the operation. Retrying with the same `requestId` is answered
from the stored operation — no duplicate, no false conflict — and retries the pending publication. A
different `requestId` against an older sequence is a real conflict and still refuses. The same identity
rule governs interior artboard edits through their `opId`.

Bytes written for a snapshot that never got recorded are dropped, so storage never keeps an object that no
revision points to. A snapshot that loses a race to another writer is reported as published when that
writer's revision already covers the draft.

## What the editor document calls an artboard

The document the editor reads and sends back names each inline artboard by its content: `htmlDigest` is the
SHA-256 of the HTML the draft holds. `source.revisionId` names a real revision — the one the viewer shows —
and never a content digest, so two revisions with the same HTML stay different revisions and a digest
change is not mistaken for a new one. Interior edits compare and rebind against `htmlDigest`, which is why
saving the HTML of an artboard refreshes the artboard without reusing a digest as an identity.

## How a design saved in the first format becomes the current one

A Design saved before artboards carried their own HTML stays readable exactly as it was: opening it,
reading it from MCP or saving it back never converts it, never moves its sequence and never reads the
artifacts its old frames point at. Reading is not a migration.

The conversion is an explicit step of its own: `POST /api/artifacts/<id>/scene/migrate` copies the pinned
HTML of every old frame into the scene, adds the default page and answers the new sequence and
`migrated: true`. It records one `replace_scene`, takes a single sequence step and is safe to repeat: a
second call answers `migrated: false` with the same sequence and writes nothing. When a frame's source
cannot be read it refuses with `migration_refused` and a typed `reason` (`source_not_readable`,
`source_wrong_kind`, `source_revision_missing`, ...) plus the `frameId`, and leaves the draft exactly as
it was.

## How a page connects to another screen

Artboards run sealed: they have scripts and nothing else — no network, no same-origin access, no top
navigation. They reach another screen with one message to the container:

```html
<script>
  parent.postMessage(
    {
      channel: "artiflow-play",
      version: 1,
      kind: "navigate",
      frame: "<frame-id of the destination artboard>",
      state: { plan: "pro" },
    },
    "*",
  );
</script>
```

The container accepts the message only when it arrives in Play, from the artboard being played, with the
expected channel, version and kind; when `frame` is another artboard of the **same** Design; and when
`state`, if present, is a JSON object of at most 2048 characters. Navigation never depends on the order of
the frames on the canvas: it is the connection the page declares, or nothing.

The destination receives the decision the flow carried:

```js
window.addEventListener("message", (event) => {
  const data = event.data;
  if (data === null || typeof data !== "object") return;
  if (data.channel !== "artiflow-play" || data.kind !== "enter") return;
  document.querySelector("#plan").textContent = data.state?.plan ?? "free";
});
```

That is the whole state contract: a screen that needs to remember something either owns it (the whole
flow lives in one artboard) or passes it on in the navigation message. There is no per-screen store.

## How it is served

The Design is served into the same sandboxed frame as an HTML artifact, and each artboard is a sealed
`data:` document inside it. Artboards keep the document policy a standalone page applies
(`default-src 'none'`, no framing, no eval), so they cannot reach the network even though a `data:`
document inherits no policy from its parent. A page that pulls images or scripts from a URL therefore
draws them as missing inside a Design.

The document itself never reaches the network, keeps no storage and loads no external font or script.

## What it does not do yet

- **Elements do not move between artboards.** Inheritance and reuse across frames is designed for, not
  built. An artboard is still the unit that is added, moved or removed.
- **Comments anchor to an artboard, not yet to an element inside it.** A thread carries the artboard and
  a point, and follows it when it moves; a thread whose artboard is gone is listed as orphaned instead of
  drawn at a stale position.
- **Export is composed in the browser.** The PNG of a selection or an artboard is drawn from the HTML the
  artboard already holds. An artboard that pulls images or styles from a URL is refused with the
  offending address, because a remote image would make the canvas unusable; a web font that is not
  embedded falls back to the next family the artboard declares.
- **No bundle format.** A Design is one scene with inline HTML, not a folder of files. The versioned
  format leaves room for a bundle later without breaking what is published today.
- **An artboard is one document.** A prototype that needs shared state across screens should be authored
  as one artboard, with the screens inside it.

## Reading and writing it as an agent

`scene_outline` returns the pages and frames with their ids and bounds; `scene_read` returns one frame,
including the metadata of its inline HTML and, when asked, the HTML itself. Both read the current draft
when there is one, so an agent sees what it just changed.

An inline artboard is a document, so `scene_read` also answers its element tree when asked with
`includeElements`: the node ids the element operations address, each with its tag, text, attributes and
content digest, and `elementId` narrows the same read to one subtree. The tree carries no geometry,
because a box belongs to the browser that laid the document out and not to the stored HTML; what a write
needs is the identity of the element and the digest of the whole artboard, which the same read answers as
`htmlSha256`.

`scene_apply` is the write tool: a batch of id-addressed operations against a base sequence, atomic, and
its answer carries the absolute box of every frame or node the batch touched plus any violation the final
validation found. It also answers `url`, the link that opens the Design. `edit_artboard` is how it edits
what is inside an artboard instead of rewriting its HTML, with the same operations the editor performs on
an element.

An artboard is created by adding a frame with `html` and `mode` on a page that already exists.
`add_frame`, `update_frame` and `replace_scene` all accept `isInteractive`. Reading a Design that was
published in format 1 keeps working, so an agent does not have to know when an artifact was created.
