---
routes: ["/", "/library", "/connect"]
---

# Library

The library is the signed-in home screen: it lists the artifacts the person owns and the ones shared
with them, filters them by kind, searches them from the command palette, starts new artifacts, and
opens each artifact's actions menu.

## Sub-features

- `library-list` lists owned artifacts by title, owner, version, size and update time.
- `library-layout` switches between the grid and the list layout.
- `library-filter` narrows the list by kind through the kind filter group.
- `library-search` opens the command palette from the toolbar or the keyboard and opens a match.
- `library-new` creates a new document or a new design from the new artifact menu.
- `library-actions` opens the per-artifact menu with open, share and delete.
- `library-connect` offers the connect-an-agent path from the header and the empty state.

## How to get to it (user POV)

- Sign in; `/` and `/library` show the library.
- Choose the `artiflow home` link in the header.
- Choose `Search` in the header, press `/`, or press `Ctrl+K` (`Cmd+K` on macOS).
- Choose `New artifact` to create a document or a design.
- Choose `More actions for <title>` on an artifact row for open, share and delete.

## Driving it with verify-dashboard

Preconditions:

- Doctor reports `api`, `ui`, `chromium`, `seed` and `driver` as `ok`.
- `node scripts/verify-dashboard.mjs login` succeeded.
- The seeded library holds `Release notes`, `Scratch doc`, `Status page`, `Canvas boards` and
  `Pricing page`.

- **Open the library.** Go to `/`. Run `node scripts/verify-dashboard.mjs goto /`. The ARIA snapshot
  shows the `Library` heading, the `Search artifacts` button, the `Filter by kind` group and rows for
  the seeded titles.
- **Proof of the list.** Run `node scripts/verify-dashboard.mjs aria library-home` and
  `node scripts/verify-dashboard.mjs shot library-home`. Both artifacts name `Release notes`.
- **Switch layout.** Choose the list layout. Run
  `node scripts/verify-dashboard.mjs click --role button --name "List layout"`. The artifact rows
  render as a table with the `Name`, `Owner`, `Version`, `Size` and `Updated` columns.
- **Filter by kind.** Choose a kind in the filter group. Run
  `node scripts/verify-dashboard.mjs click --role button --name "Designs"`. The `Designs` button is
  pressed and the rows that remain are designs.
- **Search and open.** Open the palette and search for a seeded title. Run
  `node scripts/verify-dashboard.mjs click --role button --name "Search artifacts"`, then
  `node scripts/verify-dashboard.mjs fill --role combobox --name "Search artifacts and actions" --value "Release notes"`,
  then `node scripts/verify-dashboard.mjs press --key Enter`. The URL becomes `/edit/<Release notes id>`.
- **Keyboard entry.** Return to `/`, run `node scripts/verify-dashboard.mjs press --key /`. The
  palette opens with focus in the search combobox.
- **Actions menu.** Open the per-artifact menu. Run
  `node scripts/verify-dashboard.mjs click --role button --name "More actions for Release notes"`.
  A menu appears with `Open`, `Share…` and `Delete…`.
- **New artifact entry.** Run `node scripts/verify-dashboard.mjs click --role button --name "New artifact"`.
  A menu appears with `New document` and `New design`. Close it with `press --key Escape`.
- **Delete an artifact.** Open `More actions for <title>`, then choose `Delete…` through the page:
  `node scripts/verify-dashboard.mjs eval --expr "[...document.querySelectorAll('[role=menuitem]')].find((e) => e.textContent.includes('Delete')).click()"`.
  A dialog named `Delete “<title>”?` opens; choose `Delete artifact`, then `Confirm delete`. Back in
  the library, the title is gone. Create a throwaway document with `New artifact` → `New document` for
  this proof and delete that one, never a seeded artifact.

## Gotchas

- Signed out, every library route redirects to `/login`; `doctor` passing does not mean the driver is
  signed in. Run `login` first and check with `status`.
- `/` and `Ctrl+K` are ignored while focus is in a text field, a contenteditable area or a dialog, and
  the palette is itself a dialog: close it before testing the shortcut again.
- The `Delete…` menu item cannot be clicked through the driver's pointer: the row tile intercepts
  pointer events and both a plain and a `--force` click miss it. The DOM click in the recipe above
  opens the two-step dialog (`Delete artifact`, then `Confirm delete`).
- The `Share…` and `Delete…` menu items render only when the owner has those capabilities; an artifact
  shared with the person instead shows `Shared by <owner>`.
- `Copy agent setup prompt` is absent from the empty library, and `Start from an example` appears in
  both the header and the empty state, so prefer role plus name plus the surrounding region.
- The kind filter buttons are `All`, `Pages`, `Docs`, `Designs` and `Decks`.
