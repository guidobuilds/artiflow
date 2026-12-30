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
- `canvas-actions` shows the selection bar for an element, several items or an artboard, moves actions
  that do not fit into `More`, keeps the bar inside the stage and shows the text editing toolbar with
  its own `More` overflow.
- `canvas-pages` lists the Design's pages and lets the person switch between them.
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
  `node scripts/verify-dashboard.mjs click --selector '[role="toolbar"][aria-label="Properties"] button[aria-label="Properties"]'`: the `Properties` region
  appears with the heading `Artboard 1`, and the `transform` of `.canvas-surface` is the same as
  before. Select `Artboard 2`: the same region changes its heading. Click the button again: the region
  goes away and the artboard stays selected.
- **Contextual actions.** Open `Canvas boards`, then run
  `node scripts/verify-dashboard.mjs click --role button --name "Select Artboard 1"`. The toolbar
  `Actions for Artboard 1` shows `Lock artboard`, `Move to page` when the Design has two pages,
  `Copy link to this artboard`, `Download PNG`, `Properties` and `More` when actions do not fit. Choose
  `Copy link to this artboard`: a status line reads `Link copied`. Choose `Properties` inside that
  toolbar: the `Properties` region opens with the bar button pressed; choose it again and the region
  closes without moving the canvas. Select the seeded note: `Actions for Text` shows `Bring to front`,
  `Send to back`, `Delete` and `Properties`. Select an element inside a screen: `Actions for <h1>`
  shows `Edit text`, `Insert`, `Duplicate`, `Select parent` when it has a parent, `Delete` and
  `Properties`. With the stage focused, press `Enter` to open the `Text editing` toolbar: `Text style`,
  `Bold`, `Italic`, `Underline`, `Text colour`, `Add link` or `Edit link`, `Alignment`, `Lists` and
  `Done`; at 390 px some actions move under `More` while `Text style`, `Bold` and `Done` stay.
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
- A move is an edit: leave the artboard where it started by undoing it, or the next run's baseline
  shifts.
- Like the other artifact routes, the canvas emits an agent-presence request that can answer `404`
  when no generation is running and no edit announcement is active; that 404 is not a canvas failure.
- The announcement ghost and cursor last thirty seconds unless a batch applies first; take the `aria`
  and `shot` proof while `[data-agent-cursor]` is present.
