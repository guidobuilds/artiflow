---
name: verify-dashboard
description: Prove dashboard behavior the way a user sees it: launch Artiflow locally, seed fixtures, drive the React dashboard in a real browser and capture evidence. Use before claiming a UI, viewer, editor, comments or sharing fix works, and whenever you need to reproduce a report against the real app instead of guessing from source.
---

# Verify the Artiflow dashboard

This is the repository-only skill for driving Artiflow's own UI. It exists so an agent can prove a
change instead of handing the browser work back to a person. The feature map lives in
[`features/README.md`](./features/README.md): read the index first, then open the matching feature
file for the recipe. `bun run check:feature-map` keeps that map honest — a dashboard route with no
recipe and not on the `Not mapped yet` list fails CI, and so does a route a feature file claims that
the router does not declare.

Use it when a task touches `apps/dashboard` or any behavior a person sees. Source reading and the
unit suite are not proof of UI behavior; a journey that the map lists must be driven, not assumed.

## Launch

One instance per verification run, started by this script from this checkout. It never drives another
checkout's server. Run everything from the repository root.

1. `bun install` once per checkout.
2. `bun run setup:local` once, then put a real `DATABASE_URL` in `.env.local`.
3. `bun run db:migrate` after pulling migrations.
4. `node scripts/verify-dashboard.mjs serve` starts the API and the dashboard for this checkout. It
   takes `127.0.0.1:5173` and `:8787` when both are free, otherwise the next free pair in
   `5273/8887`, `5373/8987`; it records the ports in `.runtime/verify/ports.json` and writes
   `.runtime/verify/env.sh`, and every later command reads the ports from there. Logs go to
   `.runtime/verify/dev.log`.
5. Seed the fixtures once the instance answers:

   ```sh
   source .runtime/verify/env.sh && node --env-file=.env.local scripts/seed-e2e.mjs
   ```

   It creates `e2e-owner@example.test`, the artifacts the map's recipes use, and
   `.runtime/e2e-seed.json` plus `.runtime/e2e-ids.env`.

Ready means the dashboard answers and the health probe reports both checks: see Doctor below.

## Doctor

Read-only, and the first command of every run. Run it again whenever a drive behaves oddly.

```sh
node scripts/verify-dashboard.mjs doctor
```

It checks `/api/health` (HTTP 200 with `status: ok`), the dashboard origin, that the ports belong to
this checkout when `serve` did not start them, the Playwright Chromium binary, the seed file and the
driver browser. A doctor failure is not a bug in the product: fix the precondition before driving.

## Surfaces

The dashboard is the primary surface and the one this driver was built for. The repository has
other surfaces that an agent or a person touches, and each has a recipe in the feature map instead of
a browser drive:

| Surface                                                      | Reached through                                                  | Recipe                                                       |
| ------------------------------------------------------------ | ---------------------------------------------------------------- | ------------------------------------------------------------ |
| Dashboard (library, viewer, editor, canvas, comments, share) | Chromium over CDP                                                | [features/](./features/README.md)                            |
| MCP server                                                   | `token` and `mcp` commands                                       | [features/mcp.md](./features/mcp.md)                         |
| OpenCode plugin                                              | build, skill parity, tests and `scripts/smoke-plugin-parity.mjs` | [features/opencode-plugin.md](./features/opencode-plugin.md) |

The feature map's "Not mapped yet" list names the surfaces that have no recipe: decks, the auth and
admin screens, the `arti` CLI and the in-OpenCode GUI panel.

## Drive

The harness is Playwright's Chromium driven over CDP by `scripts/verify-dashboard.mjs`, so each
command is its own short process against one long-lived browser. The same CLI issues OAuth tokens and
calls MCP tools for the non-browser surfaces.

```sh
node scripts/verify-dashboard.mjs up         # headless Chromium, profile in .runtime/verify/profile
node scripts/verify-dashboard.mjs login      # the e2e owner session on 127.0.0.1
node scripts/verify-dashboard.mjs goto /     # path on the served dashboard, or a full URL
node scripts/verify-dashboard.mjs aria library-home
node scripts/verify-dashboard.mjs click --role button --name "Search artifacts"
node scripts/verify-dashboard.mjs token --resource mcp --scope "artifacts:read"
node scripts/verify-dashboard.mjs mcp call howto --args '{}'
node scripts/verify-dashboard.mjs down
```

- Locators: `--role` with `--name`, `--placeholder`, `--text`, `--selector`, or a bare selector
  argument. Prefer roles and accessible names; the map lists the ones this app has.
- `click`, `fill --value`, `type --value`, `press --key`, `drag --selector <css> --dx <n> --dy <n>`,
  `select --text "<substring>" [--occurrence <n>] [--selector <css>]`, `wait`, `text` and `goto`
  print the current URL plus console errors and failed requests seen during that step.
- `eval --expr "<js>"` evaluates in the page; add `--frame "<iframe selector>"` to evaluate inside the
  viewer's sandboxed frame.
- `token` prints an OAuth access token for the e2e owner: `--resource api` (default, `/api/v1`, the
  resource the OpenCode plugin uses) or `--resource mcp`, with `--scope` narrowing the grant.
- `mcp list` prints the MCP tool names; `mcp call <tool> --args '<json>'` calls one tool and prints
  its reply, exiting `1` on a refusal; `mcp skills [name]` prints the skill URIs, or one skill's text
  after checking its digest. All of them take an optional `--token` to reuse a token.
- `id "<title>"` prints the seeded artifact id for a title in `.runtime/e2e-seed.json`.
- `status` prints URL, title and whether a session cookie is present.
- `down` stops the driver and the instance `serve` recorded for this checkout, by pid from
  `.runtime/verify/driver.json` and `.runtime/verify/ports.json`. A healthy instance recorded by an
  earlier run of this checkout counts as yours: `serve` answers `already serving …` and the run goes
  on; `down` at the end stops it. It leaves evidence in place.

Never kill Chromium by process name and never drive a second instance against the same database.

## Evidence

Proof is a captured action plus the resulting state, written to `.runtime/verify/evidence/`:

- `<name>.aria.txt` from `aria` — what the screen offers, by role and accessible name.
- `<name>.png` from `shot` — a screenshot; use it with the aria snapshot, not instead of it.
- the JSON each action prints — URL, console errors and failed requests.
- `text` / `eval` — the observable end state (a heading, a row, a stored value).

Proof standards: exercise the real user path, not a test-only endpoint; capture the action and the
resulting state; verify side effects in a second view (reopen the artifact, refresh the page) instead
of trusting a status line; report an unreachable path with the attempted command and the unmet
precondition rather than calling it verified.

Cleanup removes the browser and the scratch profile. It never removes evidence.

## Helpers

- [`scripts/verify-dashboard.mjs`](../../scripts/verify-dashboard.mjs) — the driver described above.
  Run it with no arguments for the command list.
- [`features/README.md`](./features/README.md) — the feature map index, baseline preconditions, driving
  conventions and the feature file contract.
- [`scripts/check-feature-map.mjs`](../../scripts/check-feature-map.mjs) — `bun run check:feature-map`
  checks the map against `apps/dashboard/src/router.tsx` and the index.
