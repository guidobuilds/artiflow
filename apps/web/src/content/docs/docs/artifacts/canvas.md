---
title: Canvas
description: What a Design is, how its self-contained scene is shaped, what a person can do on the canvas, and what it does not do yet.
quadrant: reference
reader: user
sidebar:
  order: 3
next:
  link: /docs/artifacts/deck/
  label: Deck
---

A canvas is a **Design**: one self-contained artifact that gathers the proposals of a piece of work.
A Design owns its pages and the HTML of every artboard, so opening it never depends on another
artifact. An agent publishes the scene, and a person opens it in the dashboard to move between pages,
work with artboards, and edit what is inside them. A [Page](/docs/use/how-it-works/) and a Markdown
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
[limits](/docs/api/limits/).

Because the HTML is inline, the bytes a person sees are the bytes that were published. There is no second
artifact to consult, and no permission that has to be re-checked against a source page: the Design's own
access rules cover everything it holds.

## One format only

A scene has exactly one format, the one described above: artboards carry their own HTML and every frame
belongs to a page. Reading, writing, saving from the editor and applying operations all speak that format.

A scene saved in the retired first format, where an artboard pointed at another artifact with a `source`,
is refused instead of converted: the read answers `unsupported_format_version` and nothing is written, so a
refusal never moves a sequence, never rewrites a draft and never reads a foreign artifact. Historical
revisions keep reading as they were published.

That format is gone from the product, not kept beside the current one: there is no read-time conversion, no
migration endpoint and no compatibility flag. A Design still stored in it is handled by the operator once,
outside the product, and the decision about that data happens before the retirement is deployed.

## What a person can do on the canvas

Open a Design from the dashboard and the canvas fills the window. The top bar holds the artiflow mark
(back to the library), the document name and its save state; the name opens the document menu with
Share, Open in viewer, Reload from server and Delete.

**Which actions you see.** Share and Delete follow the capabilities the server reports for that Design in
its own detail, never the ownership of a row in a list. An owner keeps both actions however old their
Design is and wherever it falls in the library; a reader of a Design shared with them sees the viewer
actions only. When the capability cannot be determined — the detail did not load, or it arrived without
capabilities — the canvas offers neither action and stays a read-only surface, so nothing is offered that
the server would refuse. The server checks stay in place whatever the interface shows: the delete route
still answers `404` to anyone who is not the owner.

**Reading a Design shared with you.** Whoever can only read a Design opens the same canvas at the same
address, showing the published version instead of the draft. The pages, the layers and the stage are
there to look around and select; everything that would change the Design is not: no inspector, no element
or text bar, no drag or resize, no page menu, no save state. The arrow keys and Page Up / Page Down step
from one artboard to the next, and `?` lists the shortcuts. A canvas that does not exist or is not shared
with you shows a notice with a way back to the library.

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
notes or guides. Focus and Play open over the canvas, so leaving them keeps the camera, the page and the
selection. The mode travels in the URL, and the canvas reads the same parameters as the viewer:

```
/canvas/<design-id>?frame=<frame-id>&view=focus&width=390
/canvas/<design-id>?frame=<frame-id>&view=play&width=1280
/canvas/<design-id>?page=<page-id>
```

`view` accepts `focus` or `play`, `width` accepts `390` or `1280`, `frame` is a frame id of that Design,
`page` is one of its page ids, and `revision` pins a version. A signed-in `/artifact/<design-id>` link
carries these parameters over to `/canvas`; an embed and a public link stay on the viewer. A frame or
page the Design no longer holds is ignored and the canvas opens as usual; a revision it does not hold
shows a notice.

**Versions.** The Revisions menu in the top bar lists the published versions. A pinned version opens
read-only, with a banner and a way back to the current one, and survives a reload. Someone who can edit
the Design can restore a pinned version: its content is published again as a new version.

**Comments on the scene.** Threads anchored to a node, to a point inside an artboard or to a slide show
as numbered pins, the same pins and numbers as the viewer. A pin opens its thread. Whoever can comment
places pins, replies and resolves; a reader sees the threads without those actions.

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

## How an artboard preview is loaded

Every artboard on a page runs: the editor asks the server for the sealed page of each one and mounts it in a
sandboxed frame. What it asks for is identified by the content the artboard shows, not by the save sequence
of the scene — the design, the frame, the digest of its HTML, its overrides and the shared design system. A
save that changes none of these leaves every preview alone: moving an artboard, selecting it or zooming asks
for nothing and restarts no frame, so the scroll, the caret and whatever a running page kept stay where they
were.

A change that does touch the content — the HTML of an artboard, its overrides or the shared design system —
asks again, and only for the artboards whose identity changed. A change that arrives in the middle of a
drag, a resize or a zoom waits for the gesture to end and is applied then, so it is not lost. Two frames
that need the same content at the same moment share one request, and a page opened again reuses the preview
it already loaded instead of asking twice.

## When a canvas edit is written

A drag, a resize, a pan or a zoom keeps its transient state in memory: the element the person is moving is
painted directly, the editor root is not re-rendered on every pointer move and the scene is not serialized
again until the gesture ends. Releasing the pointer publishes the final scene once, which is the single
write the autosave sends and the single history entry that undo walks back over. A gesture that is
cancelled, or one that returns an element to where it started, writes nothing and leaves no entry. Pan and
zoom never write: the view is not part of the scene.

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

## What happens when the connection drops

A tab that loses its connection keeps its work. The scene and the artboard edits that are still waiting to
be confirmed stay in the editor's memory for as long as the tab is open, so a view that unmounts and mounts
again — going back to the library and returning, or a refetch that replaces the response — continues from
the same draft instead of starting over. Nothing is written to disk: reloading or closing the tab ends it,
which is why the browser asks before leaving while any of it is unconfirmed.

A read that fails with a network error or a 503 leaves the editor open with its changes and offers
**Retry**; the top bar names both channels, the scene and the artboard edits. Reconnecting to the same base
resumes what was pending: a save that never got an answer is sent again with the same `requestId` and the
same body, so the server answers from the stored operation, and an artboard edit asks for the receipt of its
`opId` before any later edit is sent. The attempt that may have landed is kept apart from what was typed
after it: the replay goes first, and only once it is confirmed does the later edit leave with an identity of
its own. A head that the replay itself advances is not mistaken for another writer's; a head someone else
advanced is still a conflict. Neither path adopts a head it did not write.

When the server has moved ahead, the editor adopts the newer scene by itself only while both channels are
clean. If there is local work, saving pauses and the top bar offers **Keep in this tab**, which leaves the
local draft on screen without writing it, or **Load from server**, which confirms first and replaces the
canvas. Loading is the only path that discards, and it discards only after a valid read: a read that fails
keeps the local scene and the pending artboard edits, and the queue is emptied only once the server version
has arrived. A permission that was revoked is reported as read-only, not as a connection problem, so a
retry never turns a refusal into a lost edit. There is no private copy of the draft, no merge and no forced
overwrite: the newer head is either adopted while nothing local is pending or left for the person to decide.
The publication state stays its own channel, so a publish that failed never blocks a reconnect.

## What the editor document calls an artboard

The editor reads and sends back the same scene the API and MCP read: an artboard frame carries its own
`html` and its `mode`, and never a pointer to another artifact. Its `overrides.htmlDigest` is the SHA-256 of
the HTML the draft holds, so two revisions with the same HTML stay different revisions and a digest change
is not mistaken for a new one. Interior edits compare and rebind against `htmlDigest`, which is why saving
the HTML of an artboard refreshes the artboard without reusing a digest as an identity.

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

## Comments on elements

A thread can sit on an element inside a live artboard, not only on the artboard frame. The anchor names
the frame, the element path, the element tag, the content digest the thread saw and a point inside the
element's box, and several threads can share one element at different points. The tag and digest are the
identity: a unique digest elsewhere is a move, the same tag on the path with another digest is a content
change, and a different tag on the path with no matching digest is a disappearance. The digest covers the
element's tag, role,
text and visual styles (color, background, border, radius, typography, opacity and the other declared
styles) and ignores geometry: the box, size (width, height and their minimums and maximums) and margins.
Moving, resizing or a reflow that only changes those values keeps the pin on the element with no notice;
editing its text or a visual style keeps the pin where it is and marks the thread **Element changed**
while it stays open. When the element disappears, the thread resolves itself only from a
complete reading whose digest matches the saved interior of the artboard: a read taken while the frame
is still loading, a partial read, a failed read or an unsaved local edit resolves nothing, two clients
that notice the same disappearance do not collide, and the thread stays in the history as resolved. The
same comment permissions and the same redaction as the artboard anchors apply, and the pin is drawn in
the editor and in the design viewer.

## What it does not do yet

- **Elements do not move between artboards.** Inheritance and reuse across frames is designed for, not
  built. An artboard is still the unit that is added, moved or removed.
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

A batch publishes as it applies, so the person opens the revision it froze at once: the answer reports
`publish` `published`, `publishedSeq` equal to `seq`, and the `revisionId` the viewer serves. A batch whose
draft was stored but whose snapshot could not be written reports `publish` `failed` with `publishFailure`,
and a replay answers the revision its batch already published instead of freezing another. A `pending`
publish belongs to a person's edits, which keep the schedule.

An artboard is created by adding a frame with `html` and `mode` on a page that already exists.
`add_frame`, `update_frame` and `replace_scene` all accept `isInteractive`. Reading a Design that was
published in format 1 keeps working, so an agent does not have to know when an artifact was created.
