---
title: Test and open a pull request
description: Which checks cover what, how CI runs them, and what a pull request needs.
quadrant: how-to
reader: developer
next:
  link: /docs/developers/write-docs/
  label: Write documentation
---

Run the checks that match your change before you push.

## Tests and checks

The suites run on `bun test` and need Bun 1.5.0 or newer; `bun run test` and `bun run test:integration`
check the version first. To run one file, pass a path that starts with `./` and raise Bun's 5-second
limit: `bun test --timeout 60000 ./test/web-docs.test.ts`.

| Command                       | What it runs                                                                                                                                                                                                                                                                                                                        |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bun run test`                | Every `test/*.test.ts` under `bun test`. Unit and UI tests; no services required, gated suites self-skip.                                                                                                                                                                                                                           |
| `bun run test:integration`    | Every `test/*.integration.ts` and each `test/*.test.ts` that reads a variable from `test/integration-config.example`, serially. Requires the disposable PostgreSQL + Garage stack. Fails if a required variable is missing or any test skips.                                                                                       |
| `bun run test:auth`           | `test/auth-http.integration.ts` against a disposable PostgreSQL.                                                                                                                                                                                                                                                                    |
| `bun run test:oauth`          | `test/oauth-http.integration.ts` against a disposable PostgreSQL.                                                                                                                                                                                                                                                                   |
| `node scripts/run-e2e.mjs`    | The dashboard Playwright specs in `apps/dashboard/e2e/`, against a disposable PostgreSQL, API and preview server. Needs Docker.                                                                                                                                                                                                     |
| `bun run typecheck`           | The API TypeScript project, the dashboard workspace project and the OpenCode plugin project.                                                                                                                                                                                                                                        |
| `bun run build`               | Docs fact and link check, boundary check, comment check, dashboard effect-fetch check, dashboard production build and API type check.                                                                                                                                                                                               |
| `bun run check:boundaries`    | Import boundaries between apps, packages and tests.                                                                                                                                                                                                                                                                                 |
| `bun run check:hygiene`       | Fails when a tracked file matches `.gitignore`.                                                                                                                                                                                                                                                                                     |
| `bun run check:changed`       | `bun fmt --check` and `bun lint` on the files changed against `origin/main`. Pass a base ref to compare elsewhere.                                                                                                                                                                                                                  |
| `bun run check:docs`          | Relative links in the scanned docs resolve, and those docs do not state a tool count or a kind list that contradicts `packages/mcp-server/src/tools/` and `packages/domain/src/kinds.ts`.                                                                                                                                           |
| `bun run check:comments`      | `scripts/check-comments.mjs` decides which source comments are allowed. `--changed <base>` limits it to the files changed since that ref, as the pre-push hook does.                                                                                                                                                                |
| `bun run check:print-runtime` | Checks the print compose policy, builds disposable print and API images, runs the sandboxed print service and client with the production limits, verifies printing, limits, cleanup, unavailability and sandbox fail-closed behavior, then removes its containers, volumes and images. Needs Docker; no host mounts or credentials. |
| `bun run check:effects`       | `scripts/check-effect-fetches.mjs` fails when a dashboard effect reaches HTTP, directly or through an imported module.                                                                                                                                                                                                              |
| `bun run web:verify`          | `astro check`, the docs build, then the built-output verifier; the only docs check that reads `apps/web/dist`.                                                                                                                                                                                                                      |

The integration stack is defined by `docker-compose.yml` and `test/integration-config.example`; never
point those commands at data you care about. The docs site has its own checks:

```sh
bun test ./test/web-docs.test.ts         # workspace config, sidebar groups and every /docs/ link
bun test ./test/web-validation.test.ts   # public CLI of the built-output link verifier
bun test ./test/web-reference.test.ts    # public CLI of the configuration verifier
bun run web:verify                        # astro check, the build, then both verifiers
node scripts/check-docs.mjs               # links, plus tool and kind facts against mcp-server/src/tools and kinds.ts
```

Two commands verify what the sources cannot prove, and `web:verify` runs both
after the build:

| Command                                           | Verifies                                                                              |
| ------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `node apps/web/scripts/check-built.mjs [distDir]` | Routes, assets and `#fragment` targets in the emitted HTML resolve inside `dist`.     |
| `node apps/web/scripts/check-reference.mjs`       | `apps/api/src/config.ts` and `self-hosting/configuration.md` list the same variables. |

A link check over the Markdown sources is not built proof, so only
`check-built.mjs` can prove the links. Both accept `--help` with their exit
codes (`0` clean, `1` problems, `2` usage error or unreadable input);
`check-reference.mjs` also takes `--root <dir>` for another checkout, which is
what the fixture tests use.

The repository's `verify` workflow runs on every push to `main` and every pull request (`.github/workflows/verify.yml`):
hygiene, boundaries, docs, the feature map, install, OpenAPI drift, comments, effect fetches, changed-file
formatting and lint, typecheck, the plugin bundles, the full unit suite, the docs site, the build and the
dependency audit. A `measures` job checks performance budgets and two `e2e` jobs run
the dashboard Playwright tests with `node scripts/run-e2e.mjs --shard <n>/2`. Four `integration-shard` jobs each start
the disposable PostgreSQL and Garage stack, migrate, and run one part of the suite with
`bun run test:integration --shard <n>/4`, which fails when configuration is missing or any test skips. The
`integration` job passes only when all four do. `scripts/integration-durations.json` holds the seconds per
file that balance the parts. A new file runs without an entry; add one when the run lists it at 3 seconds or
more. The same workflow's `opencode-plugin` and `images` jobs typecheck
and pack the plugin, build the three Docker images and run the print runtime check inside the built API image.
A pull request that changes only documentation skips the integration shards, the image builds and the
Playwright steps. Both `e2e` checks and `integration` still report, and every other check runs.
`scripts/classify-ci-changes.mjs` lists the paths that count as documentation: the Markdown and screenshots of
the docs site (not a page that an integration test reads), and the root `README.md`, `CONTRIBUTING.md` and
`SECURITY.md`. Any other path, or a failure to list the changes, runs everything. So does every run that is not
for a pull request.

The security-sandbox reproducer stays out of CI: its
control test still requires the viewer body to be the stored HTML, and the frame now also carries the
comment bridge, so the run exits 3.

The gate audits the resolved tree with bun: after `bun install --frozen-lockfile` it runs
`bun audit --json` through `scripts/audit.mjs` (`bun run audit`) and fails on any high or critical
advisory that is not listed in `scripts/audit-allowlist.json`. Each entry names the package, the GHSA
id, the reason the risk is accepted and a `reviewBy` date. The date only produces a warning, so an
advisory without a patched release never turns the gate red for every pull request; remove the entry
once a patch lands.

## Verify in the running product

Before you claim that a UI, MCP or plugin change works, follow `skills/verify-dashboard/SKILL.md`. It drives
the real dashboard with `scripts/verify-dashboard.mjs`.

Dashboard end-to-end tests use Playwright. With Docker running and dependencies installed
(`bun install --frozen-lockfile`), one command runs them, and the `e2e` job in CI uses the same one:

```sh
node scripts/run-e2e.mjs                      # the whole suite
node scripts/run-e2e.mjs viewer.spec.ts       # one file
node scripts/run-e2e.mjs --shard 1/2          # one CI shard
```

Arguments go to `playwright test`. Each run installs Chromium if it is missing, builds the dashboard and
starts its own PostgreSQL container, API and preview server on free ports, then seeds the fixtures. It never
reads `.env.local`. Start it with `node` as shown: `bun run` loads
`.env.local` into the environment before any script starts. When it ends, passing or not, it stops what it started and removes the container and
its data. Traces and screenshots of failures stay in Playwright's `test-results` folder inside the dashboard
workspace, which every run empties when it starts: to run two suites from one checkout at the same time, give the second one its own
folder with `--output ../../.runtime/e2e-second`. On Linux, if Chromium
is missing system libraries, run `bunx playwright install --with-deps chromium` in `apps/dashboard` once.

## Conventions

- `bun run check:comments` (`scripts/check-comments.mjs`) decides which source comments are allowed.
- `bun run check:effects` (`scripts/check-effect-fetches.mjs`) rejects HTTP reached from inside a
  dashboard `useEffect` or `useLayoutEffect`: `fetch`, a call whose name reads like a request
  (`get...`, `preview...`, `resolve...`, `post...`), or a call into a module that ends up requesting over
  HTTP, whatever that module is called. Those loads belong in TanStack Query.
- Product queries belong behind repositories that take the typed database from `apps/api/src/adapters/postgres/db/client.ts`.
  HTTP routes and MCP tools consume the same operations instead of duplicating SQL.
- Artifact bytes never execute on the application origin, and permissions are checked before any byte
  is read.
- Migrations are additive and generated with `bun run db:generate`; never create roles, databases,
  buckets or bucket policies from this repository.
- If a statement in `README.md` or this site stops being true after your change, fix it in the same
  pull request.

## Open a pull request

Branch from `main`, use a Conventional Commits title such as `fix(api): restore viewer scroll position`, and
keep the change small. Bug fixes, chores and tests must link an issue; new features need an approved feature
request first. The full rules are in the repository's `CONTRIBUTING.md`.
