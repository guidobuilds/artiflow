---
routes: ["/canvas/$artifactId"]
---

# Canvas editor

The canvas editor opens a Design as a stage of pages and artboards: the person can move artboards,
zoom and pan, edit the artboard contents and undo or redo a change, and the save state is reported in
the top bar.

## Sub-features

- `canvas-open` loads the Design's pages and artboards onto the stage with their previews.
- `canvas-zoom` changes the zoom level from the zoom controls and reports it in the level button.
- `canvas-move` moves an artboard by dragging its header and saves the new position.
- `canvas-undo` reverts the last edit from the Undo button or `Ctrl+Z`, and `Redo` reapplies it.
- `canvas-properties` opens and closes the floating Properties panel; it starts closed and follows the
  selection while it is open.
- `canvas-pages` lists the Design's pages and lets the person switch between them.
- `canvas-layers` lists the selected artboard's layers in **Pages and layers**, names each layer from its
  visible content, numbers repeated names, marks hidden layers, and selects, navigates or moves layers
  from the tree.
- `canvas-system` opens the Design system panel from the utilities toolbar.
- `canvas-agent-announcement` blinks the frame an agent announced it is about to edit and shows the Agent cursor, with no prose label.

## How to get to it (user POV)

- Open a Design from the library; it lands on `/canvas/<artifactId>`.
- Choose `Zoom in` or `Zoom out` in the `Canvas zoom` group.
- Drag an artboard by its header to move it on the stage.
- Choose `Undo` or `Redo` in the `Edit` toolbar, or press `Ctrl+Z`.
- Choose `Properties` at the top right of the canvas, or press `I` while the canvas has focus, to open
  or close the settings of whatever is selected.
- Choose a page in the `Design pages` list to switch pages.
- Choose **Pages and layers** at the bottom left, open the **Layers** section and choose a row in the
  `Element layers` tree to select that layer.

## Driving it with verify-dashboard

Preconditions:

- Doctor reports `ok` and the driver is signed in as the owner.
- The seeded `Canvas boards` Design exists with two artboards and one note; resolve its id with
  `node scripts/verify-dashboard.mjs id "Canvas boards"`.

- **Open the canvas.** Run `node scripts/verify-dashboard.mjs goto /canvas/<Canvas boards id>`. The
  ARIA snapshot shows the `Canvas zoom` group, the `Edit` toolbar, the `Design pages` list and the
  note `Note: A sticky note from the seed pass.`; the stage answers
  `eval --expr "document.querySelectorAll('[data-frame-id]').length"` with `2`.
- **Zoom.** Read the level, then zoom in:
  `node scripts/verify-dashboard.mjs text --role button --name "Zoom level"`, then
  `node scripts/verify-dashboard.mjs click --role button --name "Zoom in"`, then the text again. The
  percentage is higher; `Zoom out` brings it back.
- **Move an artboard.** Run
  `node scripts/verify-dashboard.mjs drag --selector ".canvas-frame[data-frame-id]" --dx 60 --dy 40`.
  The `Undo` button becomes enabled and `.artifact-status` reports `data-state` `unsaved`, then
  `saving` or `saved`.
- **Undo.** Run `node scripts/verify-dashboard.mjs click --role button --name "Undo"`. The artboard
  returns to its earlier position; `eval` on the frame's `getBoundingClientRect()` before and after
  proves the move.
- **Properties.** Open the canvas and run
  `node scripts/verify-dashboard.mjs click --role button --name "Select Artboard 1"`. The artboard is
  selected and `eval --expr "document.querySelectorAll('#canvas-properties').length"` answers `0`. Run
  `node scripts/verify-dashboard.mjs click --role button --name "Properties"`: the `Properties` region
  appears with the heading `Artboard 1`, and the `transform` of `.canvas-surface` is the same as
  before. Select `Artboard 2`: the same region changes its heading. Click the button again: the region
  goes away and the artboard stays selected.
- **Layer names and selection.** Open `Canvas boards` and run
  `node scripts/verify-dashboard.mjs click --role button --name "Pages and layers"`. Wait for
  `node scripts/verify-dashboard.mjs wait --role treeitem --name "Heading Board one"`. The
  `Element layers` tree lists `Artboard 1`, `Heading Board one` and `Text First seeded artboard.` in
  that order; `eval --expr "Array.from(document.querySelectorAll('[role=\"treeitem\"]')).map((row) => row.getAttribute('aria-label'))"`
  answers `["Artboard 1","Heading Board one","Text First seeded artboard."]`. Click
  `node scripts/verify-dashboard.mjs click --role treeitem --name "Heading Board one"`: the row gets
  `aria-selected="true"`, the canvas selection matches it, and
  `eval --expr "document.querySelectorAll('#canvas-properties').length"` still answers `0`. Press
  `node scripts/verify-dashboard.mjs press --key ArrowDown`: `document.activeElement` is the
  `Text First seeded artboard.` row. Press `--key Enter` to select it. Press `--key b`: focus moves to
  `Heading Board one` by its name. Wait for `node scripts/verify-dashboard.mjs wait --role tooltip` and
  `eval --expr "document.querySelector('[role=\"tooltip\"]').innerText"` contains `Board one` and the
  tag `<h1>`. Press `node scripts/verify-dashboard.mjs press --key Escape`: the selection clears, no row
  keeps `aria-selected="true"` and the tree stays open. Press `--key Escape` again: no `treeitem`
  remains, the panel closes and focus returns to the `Pages and layers` button.
- **Preview inside the frame.** Run
  `node scripts/verify-dashboard.mjs eval --expr "document.querySelector('.canvas-frame[data-frame-id] iframe') !== null"`.
  The result is `true`.
- **Agent edit announcement.** Resolve `Canvas boards`, read its outline with
  `node scripts/verify-dashboard.mjs mcp call scene_outline --args '{"artifactId":"<Canvas boards id>"}'`
  for the `seq` and a `frameId`, and open `/canvas/<Canvas boards id>`. Run
  `node scripts/verify-dashboard.mjs mcp call artifact_edit_announce --args '{"artifactId":"<Canvas boards id>","target":{"kind":"edit-frame","frameId":"<frameId>"}}'`.
  `node scripts/verify-dashboard.mjs wait --selector ".canvas-agent-cursor-label"` reports visible, the ARIA
  snapshot from `node scripts/verify-dashboard.mjs aria canvas-agent-announcement` shows the status node
  named `Agent` and the blinking frame, with no `Reserved screen` or `The agent is working here` prose,
  and `node scripts/verify-dashboard.mjs shot canvas-agent-announcement` captures the blinking border,
  header and cursor. Run a `scene_apply` batch on that artifact (for example a harmless `update_frame`
  patch with its `baseSeq` and a fresh `idempotencyKey`): the answer applies and
  `node scripts/verify-dashboard.mjs eval --expr "document.querySelectorAll('[data-agent-cursor]').length"`
  answers `0`. For the insert case, announce without a `pageId` (or pass the real `pages[].id` from `scene_outline`, since the seeded `Canvas boards` page id is a UUID):
  `node scripts/verify-dashboard.mjs mcp call artifact_edit_announce --args '{"artifactId":"<Canvas boards id>","target":{"kind":"add-frame","placement":{"x":0,"y":0,"w":1280,"h":800}}}'`.
  The ghost outline blinks with the Agent cursor and no label text. For the expiry case, announce and
  write nothing: after thirty seconds the cursor and blink disappear on their own.
- **Proof.** Run `node scripts/verify-dashboard.mjs aria canvas-boards` and
  `node scripts/verify-dashboard.mjs shot canvas-boards`.

## Gotchas

- `drag` grabs the frame at its header (8 px below the top edge), which is where the canvas accepts a
  move; dragging the artboard body interacts with the artboard content instead.
- `--selector ".canvas-frame[data-frame-id]"` takes the first artboard in DOM order, not the selected
  one. Select by a more specific selector when the proof needs a particular board.
- `Properties` floats over the right side of the canvas and covers what is under it, so close it before
  a pointer press on that area. On a narrow screen it covers the lower part.
- `I` does nothing while focus is in the top bar, in Comments or in `Properties` itself.
- When someone else deletes the element whose save was refused, `Properties` empties, the canvas loads
  the server version and `Someone changed the same part` stays until the next edit or `Reload`.
- The zoom level lives in the button's accessible name (`Zoom level, 47%`), so read it with `text`
  rather than expecting a status line.
- The `Element layers` tree appears only after the active artboard snapshot loads; wait for a
  `treeitem` before reading it. The layer tooltip opens on hover and keyboard focus and is hidden in
  touch layouts.
- A move is an edit: leave the artboard where it started by undoing it, or the next run's baseline
  shifts.
- Like the other artifact routes, the canvas emits an agent-presence request that can answer `404`
  when no generation is running and no edit announcement is active; that 404 is not a canvas failure.
- The announcement ghost and cursor last thirty seconds unless a batch applies first; take the `aria`
  and `shot` proof while `[data-agent-cursor]` is present.
