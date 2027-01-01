# Artiflow dashboard verification map

This directory is the maintained source for verifying the user-facing behavior of Artiflow's
dashboard. Read the index before driving the app, then use the matching feature file as the recipe.

## Baseline preconditions

- An instance recorded by `node scripts/verify-dashboard.mjs serve` for this checkout, with
  migrations applied to the database named by `.env.local`. It serves the dashboard on
  `127.0.0.1:5173` and the API on `127.0.0.1:8787` when those ports are free and moves to the next
  free pair otherwise; the ports live in `.runtime/verify/ports.json` and the driver reads them, so
  recipes use paths, not origins. `serve` is idempotent: when `.runtime/verify/ports.json` names a
  live healthy instance of this checkout it answers `already serving …` and that instance is yours
  to use.
- Fixtures seeded by `scripts/seed-e2e.mjs` after `source .runtime/verify/env.sh`: the owner
  `e2e-owner@example.test` and the artifacts `Release notes`, `Scratch doc`, `Status page`,
  `Canvas boards` and `Pricing page`.
- The driver browser started by `up` and signed in as the owner by `login`.
- `node scripts/verify-dashboard.mjs doctor` reports `ok` for `api`, `ui`, `chromium`, `seed` and
  `driver` before the first drive.

Never drive an instance `serve` did not record for this checkout, and never start a second one: a
foreign or stale instance gives a false reproduction. Reusing an instance that an earlier run of this
checkout left in `.runtime/verify/ports.json` is expected; `serve`, `doctor` and `down` all read that
file, and `down` at the end of a run stops whatever it names.

## Driving conventions

- Start every recipe from the baseline state unless its preconditions say otherwise.
- Prefer ARIA roles and accessible names over CSS selectors or DOM position.
- Treat every command as literal. Keep quoted names and flags unchanged.
- Resolve seeded artifact ids with `node scripts/verify-dashboard.mjs id "<title>"` instead of
  hardcoding a UUID.
- Every recipe goes through `node scripts/verify-dashboard.mjs`.
- Restore state after a mutation (revoke a link you created, delete an artifact you created) before
  finishing. Never delete or overwrite seeded artifacts that other recipes rely on.

## Proof and skip reporting

- Capture the user action and the resulting state, not only the final screen.
- UI proof includes an ARIA snapshot and a screenshot in `.runtime/verify/evidence/`.
- Mutation proof includes a second, read-only view of the result (reopen or reload).
- Record the feature and the entry point used with every artifact name.
- Report an unreachable path with the attempted command and the unmet precondition.
- Do not report a skipped entry point as verified through a different path.

## Feature entry contract

Each feature file starts with a YAML frontmatter block carrying one field, `routes`: a JSON array of
the dashboard routes the feature covers, copied from `apps/dashboard/src/router.tsx`, or `[]` for a
feature with no route of its own. It then has an H1 title and one paragraph describing the
user-visible behavior, followed by exactly four H2 sections in this order.

1. `Sub-features` lists short IDs with one line for each behavior.
2. `How to get to it (user POV)` lists every user entry point.
3. `Driving it with verify-dashboard` starts with `Preconditions:` and uses labeled bullets that pair
   each user action with an exact command and observable result.
4. `Gotchas` lists traps that can waste or invalidate a verification run.

Keep implementation details out of the map. Name only user paths, stable handles, required state,
commands and observable proof.

`bun run check:feature-map` (`scripts/check-feature-map.mjs`) holds this contract: every route the
router declares must be claimed by a feature file's `routes` list or named in `Not mapped yet` below,
every claimed route must exist in the router, and every feature file must be linked from this index.

## Features

- [Library](./library.md) covers the artifact list, layout, kind filter, search palette, creation
  entries and the per-artifact actions menu.
- [HTML viewer](./viewer.md) covers the sandboxed page view, focus mode and the entry to comment on
  an element.
- [Document editor](./editor.md) covers opening a document, editing with autosave, the version menu,
  the page switcher and the markdown-to-editor handoff.
- [Comments](./comments.md) covers comment visibility, opening a thread, replying and starting a
  comment from the composer.
- [Share](./share.md) covers inviting an email, the access list and the public link lifecycle.
- [Canvas editor](./canvas.md) covers the Design stage, zoom, moving an artboard, undo and the
  artboard preview.
- [Email delivery](./admin-email.md) covers configuring a transport, the test email, disabling delivery
  and the delivery result beside an invitation or reset link.
- [MCP server](./mcp.md) covers the agent surface: OAuth tokens, the tool list, `howto`, reads,
  renames and refusals over `POST /mcp`.
- [OpenCode plugin](./opencode-plugin.md) covers the plugin surfaces: bundles, generated skill copies,
  parity tests and the REST client against a live instance.
- [Notifications](./notifications.md) covers the internal notifications entry, the grouped panel and
  the read state that survives a reload.

## Not mapped yet

The map is seeded with the features a change is most likely to touch. The following router paths exist
and have no recipe here yet; a change to one of them needs a recipe added before it can be called
verified. `bun run check:feature-map` reads this list, so a new route cannot be forgotten here.

- `/deck/$artifactId` — decks, including frame and slide navigation.
- `/login`, `/register`, `/reset-password`, `/consent`, `/account` — auth and account screens.
- `/admin/users`, `/admin/access`, `/admin/sso`, `/admin/password-policy`, `/admin/invitations` —
  admin screens.

Surfaces without a route stay out of this checker: the `arti` operator CLI (`apps/api/src/cli`) has no
recipe yet. The plugin's panel in OpenCode Desktop has a recipe to follow by hand in
[OpenCode plugin](./opencode-plugin.md).
