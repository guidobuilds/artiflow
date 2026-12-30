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
- `canvas-properties-by-type` shows the sections and values Properties offers for each kind of
  selection: an artboard, a rectangle, text or a note, an image, a line, several objects, an element
  of a screen, a form field and a vector part.
- `canvas-properties-edit` saves a value from Properties and Undo and Redo change the field, the
  preview and the stored Design.
- `canvas-properties-lock` locks and unlocks an artboard from Properties, keeps its values visible
  while locked and shows the fields disabled.
- `canvas-properties-reader` shows readers and commenters the values of an element and a native
  rectangle with no edit controls.
- `canvas-properties-old-version` shows the old-version notice, read-only values and
  `Go to current version`.
- `canvas-properties-refusal` keeps a refused save beside its field with `Try again` and
  `Use saved value`.
- `canvas-actions` shows the selection bar for an element, several items or an artboard, moves actions
  that do not fit into `More`, keeps the bar inside the stage and shows the text editing toolbar with
  its own `More` overflow.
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
- Select an artboard, a native object or an element of a screen and read the sections Properties
  shows for it.
- Change a value in Properties and press Enter, or Ctrl or Cmd + Enter in Content; use `Undo` and
  `Redo` in the `Edit` toolbar to change it back and forward.
- In an artboard's `Arrange` section turn on `Lock artboard`, and while it is locked choose
  `Unlock artboard` in Properties.
- As a reader or commenter, select an element or a native rectangle and open Properties to read the
  values.
- Open an old version, select an artboard and choose `Go to current version` in Properties.
- When a save is refused, choose `Try again` or `Use saved value` beside the field.
- Choose a page in the `Design pages` list to switch pages.
- Choose **Pages and layers** at the bottom left, open the **Layers** section and choose a row in the
  `Element layers` tree to select that layer.

## Driving it with verify-dashboard

Preconditions:

- Doctor reports `ok` and the driver is signed in as the owner.
- The seeded `Canvas boards` Design exists with two artboards and one note; resolve its id with
  `node scripts/verify-dashboard.mjs id "Canvas boards"`.
- The native-object, form-field and graphic recipes need a Design with those frames; the
  old-version recipe needs at least two published versions and the refused-save recipe needs a write
  the server refuses. Use a disposable Design for them.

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
- **Properties by type.** With `Canvas boards` open, select `Artboard 1` and open `Properties`: the
  region holds heading `Artboard 1`, groups `Size` (`W` `1280`, `H` `800`, `Read only`), `Arrange`
  (combobox `Page`, switch `Lock artboard`) and `Export` (group `Export scale`, button
  `Download PNG`). Select
  `Note: A sticky note from the seed pass.`: the heading is the note text and the groups are
  `Content` (textarea `Content`), `Typography` (`Size`, `Weight`, `Color`, `Align`), `Annotation`
  (`Kind`, `Artboards`) and `Position and size` (read-only `X`, `Y`, `W`, `H`). Open `Pages and layers` and choose `Heading Board one`:
  the heading is `Board one` and the groups are
  `Content`, `Typography`, `Size`, `Padding`, `Appearance`, `Export` and `Technical details`. On a
  Design with a native frame, the frame shows `Size` and `Arrange`; a rectangle shows read-only
  `Position and size` and `Appearance` (`Fill hex`, `Fill alpha`, button `Fill`, textbox `Radius`);
  text adds `Content` and `Typography`, a note adds `Annotation`, an image shows `Image`
  (`Asset`), a line shows `Stroke` (`Stroke color`, `Stroke width`), and several objects show their
  shared settings or `Summary` (`These objects have no properties in common.`). No group offers `Copy link`, `Play`, `Bring to front`,
  `Send to back` or `Delete`: those are in the toolbar beside the selection and in the artboard header.
  On a
  screen with a form field and an SVG graphic, the form field shows `Size`, `Padding`, `Appearance`,
  `Export` and `Technical details`, and a vector part is headed `Vector part`, its detail names the
  graphic it belongs to, and it shows `Size`, `Explanation` and `Technical details` with
  `Select whole graphic` or `Select <name>`.
- **Properties edit and undo.** On `Canvas boards`, select `Artboard 1`, open `Pages and layers`
  and choose `Heading Board one`, then open `Properties`. Fill
  `Opacity` with `50` and press Enter: the field reads
  `50`, `From artboard` disappears, the button `Reset opacity` appears, and the frame heading has
  opacity `0.5`; a reload keeps `50`. Choose `Undo`: the field returns to `100` and the heading to
  opacity `1`; choose `Redo`: back to `50` and `0.5`; choose `Reset opacity`: back to `100`, opacity
  `1`, and the button goes away. On a native rectangle, fill `Radius` with `16`, press Enter, and
  `Undo` returns `8`. While a value is a gradient, `Appearance` shows `Gradient` read-only and the
  gradient stays after an edit, undo, redo or `Reset`.
- **Properties lock round trip.** On `Canvas boards`, select `Artboard 1`, open `Properties` and turn
  on the switch `Lock artboard` in `Arrange`. The panel shows `This artboard is locked.` with the
  button `Unlock artboard`, and `Page` is disabled with `This artboard is locked`. Open
  `Pages and layers` and choose `Heading Board one`: `W`,
  `Opacity` and the `Content` textarea are disabled and still show their
  values. Choose `Unlock artboard`: the fields are enabled and the banner goes away; edit `Opacity`
  to `50` and press Enter. Select `Artboard 1` again and turn on `Lock artboard`: the banner returns
  and the switch is checked. On a Design with a native frame, lock it, select its rectangle and see
  `Fill hex` and `Radius` disabled with their values; choose `Unlock artboard`, change `Radius` and
  lock the frame again.
- **Properties reader and commenter.** Invite `e2e-reader@example.test` with `Can view` and sign in
  with `node scripts/verify-dashboard.mjs login --email e2e-reader@example.test --password E2e-reader-password-1`.
  Open the Design, select `Artboard 1`, open `Pages and layers`, choose `Heading Board one` and open
  `Properties`: the heading is `Board one`, the
  `Content` and `Size` values are visible, and the region has no textbox, textarea, combobox, switch
  or `Delete` and `Bring to front` buttons. Select a rectangle on a Design with a native frame:
  `Position and size` and `Appearance` show values with no edit controls. Change the share to
  `Can comment`, sign in again and repeat. Sign in as the owner again and remove the share.
- **Properties old version.** On a Design with two published versions, open an older version from
  the history, select `Artboard 1` and open `Properties`: the panel shows
  `You’re viewing an old version.` with the button `Go to current version`, `Size` and `Arrange`
  show values only (`Page` and `Lock artboard` as text, with no combobox or switch), and
  `Download PNG`, `Copy link` and `Play` stay available. Choose `Go to current version`: the URL
  drops `revision` and `Back to the current version` disappears.
- **Properties refused save.** When the server refuses a save of an element field, Properties shows
  `<Field> was not saved. The saved value is <value>.` beside the field with `Try again` and
  `Use saved value`; the field keeps the attempted value and is marked invalid. Choose
  `Use saved value`: the field returns to the saved value and the message clears. Edit again, refuse
  the save and choose `Try again` once the server accepts: the value saves and the message clears.
  When another element is selected, the same notice stays at the top of Properties and names its
  element.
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
- **Contextual actions.** Open `Canvas boards`, then run
  `node scripts/verify-dashboard.mjs click --role button --name "Select Artboard 1"`. The toolbar
  `Actions for Artboard 1` shows `Lock artboard`, `Move to page` when the Design has two pages,
  `Copy link to this artboard`, `Download PNG`, `Properties` and `More` when actions do not fit. Choose
  `Copy link to this artboard`: a status line reads `Link copied`. Choose `Properties` inside that
  toolbar: the `Properties` region opens with the bar button pressed; choose it again and the region
  closes without moving the canvas. Select the seeded note: the toolbar `Actions for Note` followed by its text shows `Bring to front`,
  `Send to back`, `Delete` and `Properties`. Select a heading inside a screen: `Actions for Heading “Board one”`
  shows `Edit text`, `Insert`, `Duplicate`, `Select parent` when it has a parent, `Delete` and
  `Properties`; a vector part has no `Insert`. With the stage focused, press `Enter` to open the `Text editing` toolbar: `Text style`,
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
- In Properties the size fields are `W` and `H`; `Width` is only the border-width field inside
  `Border details`.
- Enter saves a number, color or single-line field and adds a line in `Content`; Ctrl or Cmd + Enter
  saves `Content`. Escape in a focused field discards the value being typed and leaves Properties
  open; Escape outside a field closes Properties or the next layer above the canvas.
- `From artboard`, `Mixed`, `Reset` and `Remove` belong to screen elements; native objects show
  `Position and size` as values only, and `Gradient` is a read-only fill value.
- A reader, commenter or old version shows values, not disabled edit fields, in a screen element;
  do not look for `This design is read only` inside Properties.
- After `Unlock artboard`, wait for the scene to save before editing; an edit that races the unlock
  is still refused with `frame_locked`.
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
