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
- `canvas-pages` lists the Design's pages and lets the person switch between them.
- `canvas-system` opens the Design system panel from the utilities toolbar.

## How to get to it (user POV)

- Open a Design from the library; it lands on `/canvas/<artifactId>`.
- Choose `Zoom in` or `Zoom out` in the `Canvas zoom` group.
- Drag an artboard by its header to move it on the stage.
- Choose `Undo` or `Redo` in the `Edit` toolbar, or press `Ctrl+Z`.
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
- **Preview inside the frame.** Run
  `node scripts/verify-dashboard.mjs eval --expr "document.querySelector('.canvas-frame[data-frame-id] iframe') !== null"`.
  The result is `true`.
- **Proof.** Run `node scripts/verify-dashboard.mjs aria canvas-boards` and
  `node scripts/verify-dashboard.mjs shot canvas-boards`.

## Gotchas

- `drag` grabs the frame at its header (8 px below the top edge), which is where the canvas accepts a
  move; dragging the artboard body interacts with the artboard content instead.
- `--selector ".canvas-frame[data-frame-id]"` takes the first artboard in DOM order, not the selected
  one. Select by a more specific selector when the proof needs a particular board.
- The zoom level lives in the button's accessible name (`Zoom level, 47%`), so read it with `text`
  rather than expecting a status line.
- A move is an edit: leave the artboard where it started by undoing it, or the next run's baseline
  shifts.
- Like the other artifact routes, the canvas emits an agent-presence request that can answer `404`
  when no generation is running; that 404 is not a canvas failure.
