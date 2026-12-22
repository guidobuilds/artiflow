---
title: Designs
description: What a canvas artifact is for, how to move around its pages and artboards, edit elements, present it, and restore a version.
quadrant: reference
reader: user
sidebar:
  order: 5
next:
  link: /docs/artifacts/deck/
  label: Decks
---

A **Design** is one artifact that holds several screens. An agent publishes it, and you refine it in
the canvas: move between pages, select and edit elements inside each artboard, and present the result.

## The parts of a Design

- **Page**: a canvas inside the Design. Every Design has at least one page, and a page groups the
  artboards that belong together.
- **Artboard**: one HTML view with a rectangle on its page. An artboard carries its own HTML, so the
  Design holds every screen it shows.
- **Element**: anything inside an artboard, such as a heading, a card or a button. You edit elements
  one by one.
- **Note**: a text card on a page, outside any artboard.

![A Design open on its canvas: the pages and layers panel on the left, two artboards side by side, and the tool bar at the bottom.](../../../../assets/docs/design-canvas.png)

## When to choose a Design

Choose a Design when the work has several screens or variants you want to compare, refine and present
together: a flow, a set of layouts, a prototype. Choose a [Page](/docs/artifacts/pages/) for one screen
and a [Deck](/docs/artifacts/deck/) for slides.

## Open a Design

Open it from the library and the canvas fills the window. Every view shares one 52 px top bar. On the
left are the back link, the title menu, the status button and the version button. On the right are
**Share** for the owner and **Play**. The status button and the version button open small windows; the
title opens the menu.

The title menu lists:

- **Rename**, for the owner.
- **Copy link to this artifact**, which copies the address of the current view.
- A Design has no whole-artifact **Export** entry: the menu omits it and each artboard is exported
  from the inspector instead. Other kinds have their own export rules in the menu.
- **Reload**, which reads the stored version again.
- **Shortcuts**, also opened with `?`.
- **Open in viewer**, which opens the artifact's viewer link.
- **Delete**, for the owner, which opens a confirmation window.

Only the owner sees **Rename**, **Delete** and the **Share** button. The server checks every action
again.

## Save and publication state

The status button opens a window that reports whether your edits are saved and whether the published
version matches them.

| Title                             | Text                                                                                      | Actions                                    |
| --------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------ |
| **Saved and published**           | Everyone with access sees this version.                                                   |                                            |
| **Saving**                        | This takes a moment.                                                                      |                                            |
| **Unpublished changes**           | They’ll be published automatically.                                                       |                                            |
| **Unpublished changes**           | Publishing failed. Your changes are saved.                                                | **Try again**                              |
| **You’re offline**                | Changes stay on this device and are sent when the connection is back.                     | **Try again**                              |
| **Couldn’t save**                 | Your change is still here. Nothing was lost.                                              | **Try again**, **Reload**                  |
| **Someone changed the same part** | Your edits are kept here. Copy them before you reload.                                    | **Reload**                                 |
| **Someone changed the same part** | This artboard changed on the server. Your edit was not saved and nothing was overwritten. | **Reload**                                 |
| **Someone changed the same part** | Saving is paused so neither version is overwritten.                                       | **Keep in this tab**, **Load from server** |
| **Saving is paused**              | Your edits stay in this tab until you load the server version.                            | **Load from server**                       |

A conflict, save failure, withdrawal, offline state or newer version opens its window once by itself
without taking focus, and stays closed after you close it until the state changes. **Try again**
publishes the stored draft without saving twice when publishing failed. When the server has a newer
version, **Keep in this tab** or **Load from server** decides; loading replaces your local work after
you confirm.

## While an agent designs

Every new Design an agent creates starts this way as soon as its title and type are known, before any
drafting or research, and the agent fills each planned screen as soon as it is ready. When the screens
are not known at the start, the agent appends them to the plan as they become known, and each one
shows as a quiet rectangle with its name, unavailable **Interact here** and **Play from here**
controls, and **The agent is working here** before its content arrives. Decks are unchanged: the
agent writes the whole deck as one scene. The status button opens a window that says what the agent
is doing: preparing, designing a named screen, working or waiting. When the agent finishes, stops or
could not finish, the status window says so before returning to the saved state. The **Agent** cursor
sits on the screen that comes next, and the view moves to keep it in sight. Pan, zoom, drag or edit
and your view stops following; **Follow** in the status window picks it up again. New screens never do
that for you.

A screen replaces its rectangle where it stands, once it is complete, and several can arrive together.
Your zoom, selection, undo history and unsaved edits stay as they are, and a screen that arrives while
you are dragging waits until you let go. You can work anywhere outside the rectangles. As the owner you
can open the status window and choose **Remove reserved screen** for a reserved screen; the agent can
no longer deliver it. The same list stays reachable while reservations exist, even when the status
button shows another message.

When the agent gives no position, its screens line up in plan order, left to right with a gap between
them, and skip any space that is already taken.

Readers, including anyone with a public link, see the rectangles and the delivered screens as they
land. They never see your unpublished edits or the remove action. A link pinned to a version stays on
that version, and a revoked link stops showing anything. With reduced motion turned on, the view moves
without animation and nothing pulses.

## Move around

- **Move between pages.** **Pages and layers** at the bottom left opens the pages list. It marks the
  active page, shows how many items each page holds and offers **Add page**; **Layers**,
  **Alignment guides** and **Design system** sit in the same list. Rename, reorder and removal live
  behind that page's own actions menu. Removal is disabled for the last page (**A design keeps at
  least one page.**) and for a page that still holds content (**Move or delete what is on this page
  first.**). The list stays open until you close it or press Escape.
- **Tools.** The bar at the bottom centre holds **Undo**, **Redo**, **Select** (`V`), **Move around**
  (`H`), **Artboard** (`A`), **Note** (`N`), **Pencil** (`P`), **Text** (`T`), **Rectangle** (`R`)
  and **Add comment** (`C`). **Text** and **Rectangle** add one element to the active artboard right
  away; the other tools stay active until you choose another one. **Undo** and **Redo** explain when
  there is nothing to undo or redo.
- **Pan and zoom.** The wheel pans, `Ctrl` or `⌘` with the wheel zooms, and **Alignment guides** in
  the pages list draws columns or rows. The zoom dock at the bottom right holds **Zoom out** (`⌘−`),
  the current percentage (which opens 25%, 50%, 100%, 200%, **Fit to screen** and **Zoom to
  selection**), **Zoom in** (`⌘+`) and **Fit to screen** (`1`). `⇧ 2` zoom to the selection and `⌘ 0`
  returns to 100%. An open panel keeps only the percentage button.
- **Step between artboards.** The arrow keys and Page Up and Page Down move from one artboard to the
  next. `?` and **Shortcuts** in the title menu open the shortcut window.

## Edit what is inside an artboard

Hover an artboard and the element under the pointer is outlined. Click the artboard name above it, or
a normal Select press, to select the artboard and open the inspector; a second click inside selects
the element under the pointer. Corner handles appear and a floating bar offers the actions for that
element. The layer tree lists the same document by nesting, and the two selections follow each other.

The inspector edits the selection:

- **Text**: the content of a text element, and the typography it inherits from the artboard.
- **Size**: width and height, and for whole artboards the read-only W and H.
- **Layout**: direction, alignment, gap and padding, for elements that lay out their children.
- **Appearance**: fill, opacity, corner radius, borders and a shadow.
- **Export**: a PNG of the selection or of the whole artboard, at 1× or 2×. The **Download PNG**
  action works for readers and on old versions too, using the revision they are viewing.

With the artboard selected, the inspector also shows **Size**, **Arrange** (page, **Lock position**)
for permitted editors, **Export** for everyone, **Copy link to this artboard** and **Play**.

Double-click a text element to retype it where it sits. A floating format bar changes weight, colour,
links, lists and alignment.

The element bar also offers an **Insert** menu: a **Text** element, a **Rectangle**, a
**Link the selection**, or a **Wrap in stack** or **Wrap in grid** around the selection. A new piece is
selected as soon as it exists. **Duplicate** copies the selection, and **Delete** removes it.

With more than one item selected, the inspector opens on **Selection** (or the active artboard's
name) and its **Arrange** section counts the selection and offers **Bring selection to front**,
**Send selection to back** and **Delete selection**. Frame lock and page moves stay on the artboard
inspector, so they never touch unrelated nodes.

Drag a layer row to place it before, after or inside another element, or move the selection with
`Alt` and the up or down arrow. Guardrails stop a move that the document cannot express.

Each artboard header above the frame shows its name, an **Interact here** toggle and **Play from
here**. **Interact here** hands the pointer and keyboard to that artboard, so its buttons, inputs and
scripts behave like the published page; the toggle becomes **Stop interacting** (`Esc`) and a notice
reads **You’re using this screen**. Selecting another artboard, page or comment ends it without
reloading the artboard.

Choosing **Add comment** (or pressing `C`) ends Interact, returns the pointer to **Select** and closes
any open panel so a click lands on the artboard. A notice reads **Click where you want to comment**
while picking, above **You’re using this screen** while interacting and **Agent is working** when the
agent is busy. Choosing another tool ends picking.

## Play and the design system

- **Play** in the top bar and **Play from here** on an artboard header open Play, and the artboard
  inspector has **Play** too. `P` opens Play for a commenter or viewer; for an owner or editor `P`
  still picks the Pencil. An old `?view=focus` link opens Play.
- Play shows one artboard at a time on the Play stage, with no editing tools, notes or guides, and
  steps through the screens of its page. The tools bar holds **Restart from the first screen**
  (`R`), **Previous screen** (`←`), the counter (`1 / 3`), **Next screen** (`→`), **Phone width** and
  **Desktop width** (the active one is pressed, and the pair is hidden on a narrow screen), **Full
  screen** (`F`) and **Add comment** (`C`) for the roles that can comment. A fixed-width screen
  greys the width pair with **This screen has a fixed width**, and the ends grey the arrows with
  **This is the first one** and **This is the last one**.
- **Full screen** becomes **Leave full screen** while on. In full screen the top bar and the tools
  bar fade after a moment without activity and come back on a move, a key or a touch; on the last
  screen they stay. `Esc` closes each layer in turn (a comment draft, picking, menus and windows,
  full screen) and finally Play, and the X in the top bar leaves Play at once.
- Comments work on the frozen Play screen: **Add comment** opens the composer beside the point you
  pick, and the button stays pressed while picking or composing.
- Play opens over the canvas, so leaving it keeps the camera, the page and the selection.

**Design system** opens from the **Pages and layers** list: choose **Design system**, the list drills
in, and **Back to the list** returns. It edits the Design's shared tokens and components. Tokens cover
colour, type size and spacing; a component saves a set of elements you can apply to other artboards. A
new Design offers a starter system with one token of each kind and no components.

## Versions and comments

The version button in the top bar shows and hides **Version history**, which lists the published
versions. Choosing an older one opens it read-only; the version button reads **Viewing version N. Open
the history** with **Back to the current version** beside it, and **Version history** stays visible.
The owner can choose **Restore version N** to publish that content again as a new version. A Design
with two or more publications also offers **Compare version N with the current one** in the version
list, which shows two revisions side by side, titled with the version number and date and with
`vN, current` on the current one. Leaving a comparison by **Back to the current version**, `Esc`, a
restore or choosing another revision clears the comparison frame as well as the comparison, and
closes the inspector; ordinary frame links outside a comparison are kept.

Comments appear as numbered pins on an artboard, on an element inside it, or on a point. A pin opens
its thread; you can reply, resolve and reopen. A reader of a shared Design sees the threads without the
comment actions. A new comment box stays inside the stage at its usual size and follows the anchor
when the canvas pans, zooms or the window resizes.

## What it does not do yet

- **Elements do not move between artboards.** Reuse is per artboard, not across the Design.
- **No network.** Artboards run sealed, so a web font, a remote image or a script loaded from a URL
  renders as missing.
- **Export is a PNG.** A selection or an artboard can be exported as an image; there is no bundle or
  source-file download.
- **An artboard is one document.** A prototype that needs shared state across screens has to keep
  those screens in one artboard.

## Related

- [Decks](/docs/artifacts/deck/) present a scene as slides instead of a canvas.
- [Comment on an artifact](/docs/guides/comment/) covers pins, replies and resolving.
- [Restore an earlier revision](/docs/guides/restore-revision/) covers the revisions menu.
