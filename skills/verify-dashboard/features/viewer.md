---
routes: ["/view/$artifactId"]
---

# HTML viewer

The viewer shows a published HTML page to a signed-in person inside a read-only sandboxed frame,
with a top bar, a focus mode and the entry to comment on an element.

## Sub-features

- `viewer-frame` renders the published page in a sandboxed iframe that cannot reach the app session.
- `viewer-topbar` shows the artifact title, the back link to the library and the artifact menu.
- `viewer-focus` hides the surrounding chrome from the action and from the `F` key.
- `viewer-comment-entry` offers `Comment on an element (C)` over the frame.
- `viewer-revision` pins a page to an earlier version and announces it in a status banner.
- `viewer-share` reaches the share dialog from the artifact menu.

## How to get to it (user POV)

- Open an HTML page from the library: it lands on `/view/<artifactId>`.
- Choose the back link `Back to library` to return.
- Choose `Focus mode`, or press `F`, to enter focus mode; choose `Exit focus mode` or press `F` again.
- Choose `Comment on an element (C)` to start a comment on a page element.
- Choose the artifact title menu for `Share…` and the other actions.

## Driving it with verify-dashboard

Preconditions:

- Doctor reports `ok` and the driver is signed in as the owner.
- The seeded `Pricing page` exists: resolve its id with
  `node scripts/verify-dashboard.mjs id "Pricing page"`.

- **Open the viewer.** Run `node scripts/verify-dashboard.mjs goto /view/<Pricing page id>`. The ARIA
  snapshot shows the `Pricing page` title in the top bar and the frame; the URL stays on `/view/`.
- **Check the frame isolation.** Run
  `node scripts/verify-dashboard.mjs eval --expr "document.querySelector('iframe.html-view-frame').getAttribute('sandbox')"`.
  The result is `allow-scripts`; the same expression for `referrerpolicy` is `no-referrer`, and the
  page has no `.markdown-editor`.
- **Read inside the frame.** Run
  `node scripts/verify-dashboard.mjs eval --frame "iframe.html-view-frame" --expr "document.body.innerText"`.
  The text contains `A seeded HTML page the viewer e2e reads.`
- **Enter focus mode.** Choose `Focus mode`. Run
  `node scripts/verify-dashboard.mjs click --role button --name "Focus mode"`. The `Exit focus mode`
  button appears and the top bar is hidden.
- **Leave focus mode from the keyboard.** Run `node scripts/verify-dashboard.mjs press --key f`. The
  `Exit focus mode` button disappears and the top bar returns.
- **Comment entry.** Run
  `node scripts/verify-dashboard.mjs click --role button --name "Comment on an element (C)"`. The
  button becomes pressed and the `Comments` region appears for the picker.
- **Proof.** Run `node scripts/verify-dashboard.mjs aria viewer-pricing` and
  `node scripts/verify-dashboard.mjs shot viewer-pricing`.

## Gotchas

- A Markdown document opened under `/view/` hands off to `/edit/`; assert `document` artifacts in the
  editor, not here.
- The page inside the sandboxed frame is not part of the main frame's ARIA snapshot. Use `eval --frame`
  to read it.
- The focus action's accessible name is `Focus mode (F)`; `--name "Focus mode"` matches it as a
  substring.
- Focus mode is entered and left through the same key, so a `press --key f` right after clicking the
  button toggles it back off.
- The `Comment on an element (C)` button is offered for HTML pages only; it is absent for canvases and
  decks.
- An unpublished artifact answers a not-found state instead of the frame; check the banner or the
  status text before blaming the frame.
