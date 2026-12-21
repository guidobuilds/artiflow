# Contributing to Artiflow

This page covers how to change Artiflow: local setup, branches, commits, checks
and pull requests. If something here contradicts the code, the code wins — open an
issue so the document can be fixed.

## Before you start

- Bun `>=1.2` (verified on 1.4.5) — the only package manager and the API
  runtime: `bun run dev` starts the API on Bun and the production API image runs
  `bun apps/api/src/server.ts`. `bun.lock` is the single lockfile; do not add
  `package-lock.json`.
- Node.js `>=24.0.0` (verified on v24.17.0) — the runtime for the Vite dev server,
  the repository scripts and the test runner.
- A reachable **PostgreSQL 16** database and role.
- A private **S3-compatible bucket** and credentials.
- Docker only for the integration test stack or the production images.

This repository runs the application only. PostgreSQL and object storage are
external services that you provide; nothing here creates or provisions them.

Read, in this order:

- [`README.md`](README.md) — requirements, quick path and deployment overview.
- [Development](https://artiflow.dev/docs/internals/development/) — repository
  layout, tests and the checks that run in CI.
- [`skills/writing-product-docs/SKILL.md`](skills/writing-product-docs/SKILL.md) — how
  to update the product documentation.

## Get the project running

From a clean clone:

```sh
bun install           # pinned workspace dependencies from bun.lock
bun run setup:local   # create .env.local (mode 0600) and the auth secret
# edit .env.local: DATABASE_URL and ARTIFLOW_S3_*
bun run check:local   # SELECT 1 + HeadBucket against your services
bun run db:migrate    # additive and idempotent
bun run dev
```

`bun install` covers the whole workspace, the OpenCode plugin included: its
dependencies resolve from the root install. The app runs without the plugin, but
`bun run typecheck`, `bun run build` and the plugin tests reach that source tree
and need its type dependencies. `bun run setup:plugin` is the frozen-lockfile
form of the same install, which is what CI runs.

Open <http://127.0.0.1:5173/>. Use that exact IPv4 address: on some machines
`localhost` resolves to an unrelated IPv6 listener and shows a different
application.

`bun run dev` owns only the API and UI child processes. If a port is already in
use it refuses to start instead of guessing.

To enable Retouche, set `ENABLE_RETOUCHE=true` in the repository root's `.env`
or `.env.local` and restart the dashboard dev server. The overlay is off by
default and excluded from production builds. It marks typography overrides on
the components listed in `apps/dashboard/retouche.config.ts`.

### Development skills

`bun run skills:dev` links the repository-only skills (`skills/verify-dashboard`,
`skills/writing-product-docs`) into `.claude/skills/`, `.opencode/skills/`, `.pi/skills/` and
`.agents/skills/` so the agent harness a contributor uses discovers them. Pass `--agents` with `all`,
`claude`, `opencode`, `pi`, `agents` or a comma list to link only those. The links are git-ignored and
relative: run it once per clone. `node scripts/dev-skills.mjs --check` reports missing links and
`--remove` deletes them, both scoped by the same `--agents`.

## Branches

Name every branch with one of these prefixes:

| Prefix      | Use it for                                    |
| ----------- | --------------------------------------------- |
| `feature/`  | New features or functionality                 |
| `bugfix/`   | Fixing bugs in the code                       |
| `hotfix/`   | Urgent patches, usually applied to production |
| `design/`   | User interface or user experience updates     |
| `refactor/` | Improving structure without changing behavior |
| `test/`     | Writing or improving automated tests          |
| `doc/`      | Documentation updates                         |

Add a short description after the prefix, for example
`feature/artifact-search` or `doc/contributing-guide`. Branch from `main`, keep
the branch short-lived and never commit directly to `main`.

## Commit messages

Use [Conventional Commits](https://www.conventionalcommits.org/):

```
<type>(<scope>): <summary>
```

Examples:

```
feat(mcp): add one-call direct text ingestion
fix(api): keep public viewers unchanged in embed mode
refactor(db): migrate the staging repository to Drizzle
docs(architecture): document the OpenCode plugin roadmap
```

- **Types:** `feat`, `fix`, `docs`, `chore`, `refactor`, `test`.
- **Scopes in use include:** `api`, `web`, `db`, `mcp`, `docs`, `test`,
  `scripts`, `deploy`, `site`, `opencode-plugin`, `skills`, `architecture`.
  The scope is optional.
- **Subject:** imperative mood, no trailing period.
- **Body:** explain _why_ the change is needed and what alternatives you rejected.
  Do not narrate the diff; the code already shows what changed.

## Run the checks before opening a PR

CI runs on every pull request in the `verify` workflow. The `verify` job runs the
commands below. The `integration` job starts the Compose stack, migrates, and runs
`bun run test:integration`. Keep both green before pushing.

```sh
bun run test        # test suite; no services required
bun run typecheck   # API TypeScript project + the dashboard workspace project + the OpenCode plugin project
bun run build       # check:docs, check:boundaries, check:comments, check:effects, Vite build, API type check
bun run web:verify  # docs site: astro check, build, link and reference parity
```

### Pre-push hook

The repository ships a pre-push hook, `.githooks/pre-push`, that runs the cheap
half of the `verify` workflow before every push, so a red change surfaces
locally in about a minute instead of minutes later in CI. It runs the same lint
gate CI applies to pull requests and the workspace typecheck:

- `node scripts/lint-changed.mjs` over the `.ts`/`.tsx`/`.mjs` files added or
  modified relative to the push target (`@{push}`, falling back to `origin/main`
  on the first push of a new branch), with warnings denied.
- `bun run typecheck`.

It does not run the test suite, the integration stacks or Docker — those stay in
CI and in the commands above.

The hook is not active by default. Once per clone, run:

```sh
bun run hooks   # sets core.hooksPath to .githooks
```

To skip the hook for a single push, use `git push --no-verify` — do not make a
habit of it; the hook only runs what CI will run anyway.

### The artboard serialization benchmark

`test/artboard-serialize.test.ts` builds about a mebibyte of markup, parses it,
applies one style edit and digests every node. The test also asserts that the
whole pass stays under a wall-clock ceiling, and that ceiling is deliberately
loose: `ONE_MEBIBYTE_BUDGET_MS` is 25000 ms.

A wall-clock budget on a document this size measures the machine as much as the
code. The same revision has been recorded at 6.8 s isolated and up to 14.0 s in a
full-suite run, and the earlier 8000 ms ceiling failed CI once at 8515 ms on a
change that never touched the serializer. Raising it accepts a real trade-off:
the assertion still catches a disaster — an accidental quadratic pass, a spanning
scan, a runaway allocation — and no longer catches a moderate regression. The
functional assertions in that test (round-trip identity, the single edit, the
rejection list, the payload size) are unaffected and keep the serializer's
correctness pinned.

The test prints bytes, nodes, parse time, edit time and total on every run, so
CI logs keep the real number even when the assertion passes, and a drift toward
the ceiling stays visible before it becomes a failure. To measure it on your own
machine, run the file alone several times, because one pass says little:

```sh
node --test test/artboard-serialize.test.ts
```

Fourteen isolated runs on one developer machine measured 170–568 ms, and
full-suite runs of the same machine measured 308–384 ms.

### Runtime: Bun for the API, Node for the tooling

`bun run dev` runs the API under Bun and the Vite dev server under Node. Override
the API runtime with `ARTIFLOW_DEV_RUNTIME=bun|node` (default `bun`); Node is the
declared fallback when Bun is missing. The script logs the chosen runtime and
`ps` shows it on the API pid.

The test suite still runs on `node --test` (`bun run test`). Nothing upstream
blocks moving the unit suite to `bun test`; the work left is in this repository.
Bun 1.3.10 could not run it: its `node:test` shim ignored `{ skip }` and
`t.mock.timers` raised `NotImplementedError`. Both work on 1.4.5. A prototype with
the changes below passes on Bun 1.4.5 and 1.5.0 (3906 pass / 0 fail / 161 skip,
December 2026):

- Bun does not export `stripTypeScriptTypes` from `node:module`
  (oven-sh/bun#39971), so the four test files that import it fail to load.
  `transpileModule` from `typescript` replaces it.
- Three test files swap `react` for a fake hook runtime through `module.register()`.
  The loader has no effect under Bun, the real React loads, and the tests fail with
  "Invalid hook call". `mock.module("react", ...)` from `bun:test` replaces it.
- `test/integration-ci.test.ts` spawns Node scripts through `process.execPath`,
  which is Bun under `bun test`. Bun rejects the `node --test` flags and loads
  `.env.local` into the child even when the test passes a clean environment. Those
  scripts must be spawned with `node`.
- `test/opencode-plugin-pack.test.ts` asserts Node's error text for a subpath that
  is not exported; Bun words it differently.
- `--parallel` is required, because without per-file isolation module mocks leak
  between files. `--timeout` is required too: Bun stops a test after 5 seconds by
  default.

The integration suites also pass on Bun 1.4.5, one `bun test` process per file,
with two changes. The tests that call `/api/auth/oauth2/authorize` expect the JSON
answer, which the provider gives only when the request carries
`sec-fetch-mode: cors`: Node's `fetch` sends that header and Bun's does not, so the
tests must set it. The browser tests must spawn Vite with `node` instead of
`process.execPath`. `scripts/run-integration.mjs` still relies on a custom
`node --test` reporter to fail when a test skips, so the runner needs its own
migration.

The workflow installs the workspace (including the plugin) once via
`bun install --frozen-lockfile` before typechecking: the API project includes the
plugin tests, and without the plugin's type dependencies a clean clone would
fail there. The root `package.json` pins `trustedDependencies` to `esbuild` and
`vue-demi`, the only two packages in the tree with lifecycle scripts; the field
replaces Bun's default allowlist, so a future dependency with an install script
needs explicit trust (`bun pm trust <pkg>`) before its script runs.

Formatting and lint use a ratchet: CI checks only the files a pull request
changes, so the existing codebase can be paid down gradually without a
repository-wide reformat.

```sh
bun run check:changed  # prettier --check + oxlint on files changed vs origin/main
bun run check:docs     # scripts/check-docs.mjs: artifact-kind and MCP-tool claims, relative links
bun run check:boundaries # declared import edges between apps and packages
bun run check:hygiene  # no tracked file matches .gitignore
bun run check:comments # scripts/check-comments.mjs
bun run check:effects  # scripts/check-effect-fetches.mjs
bun run check:budgets  # scripts/check-budgets.mjs: measured metrics against scripts/budgets.json
bun run format         # rewrite every supported file with prettier
bun run lint           # whole repository; warnings are allowed while debt is paid
```

Pass a base ref explicitly when `origin/main` is not the right comparison, for
example `node scripts/check-changed.mjs HEAD^`. Do not reformat unrelated files
in the same pull request.

The `verify` workflow also runs a short `measures` job: `bun run check:budgets`
(`scripts/check-budgets.mjs`) runs both measure scripts
(`scripts/measure-artboard-previews.ts` and `scripts/measure-canvas-gestures.ts`)
with `--json` and compares each listed metric against its budget in
`scripts/budgets.json`. A budget is a ceiling, not a target: the check fails only
when a measured value exceeds `max`, and the failure prints the metric, the
measured value, the budget and the delta.

### Updating a measured budget

The measures count deterministic events (preview requests, preview restarts,
root commits, serializations, saves during a gesture), not wall-clock time, so a
local run reproduces CI values exactly. When a change moves a number on purpose
— for example a fix that reduces preview requests, or a feature that legitimately
adds one serialization per save — re-run the measures locally, then edit the
entry in `scripts/budgets.json`:

```sh
bun run measure:previews --json   # inspect the after: content identity scenario
bun run measure:gestures --json   # inspect the after: one settle per gesture scenario
bun run check:budgets             # confirm the new budgets pass
```

Set `max` to a small multiple of the value you measure (the existing budgets sit
at roughly 1.05x to 3x their expected value), never a round-number ceiling ten
times above it: a tight budget is what makes a regression visible. Keep the
metric name, unit and `field` unchanged — `field` addresses the JSON the measure
script emits (`scenarios[<n>].steps[<i>].<name>` or `scenarios[<n>].total`), and
scenario `0` is the `before` policy, scenario `1` the `after` one. Only budget
the `after` scenarios: they describe the behaviour the repository has adopted.
If the check fails after an unrelated change, do not raise the budget to make CI
green — the failure is a regression report; fix the change or revert it.

The `verify` workflow also audits dependencies on every push and pull request.
The step runs after `bun install --frozen-lockfile` and audits the resolved tree:
`bun run audit` (`scripts/audit.mjs`) reads `bun audit --json` and fails on any
high or critical advisory that is not listed in `scripts/audit-allowlist.json`.
Each allowlist entry names the package, the GHSA id, why the risk is accepted and
a `reviewBy` date. The date is a reminder, not a gate: once it passes the audit
only warns, so an advisory without a patched release never blocks every pull
request. Remove the entry when a patch lands. The MCP transport is Hono
(`@hono/node-server`, `apps/api/src/mcp/mount.ts`), so the MCP SDK's
`express`/`body-parser` subtree is not on the HTTP path today.

The integration suites talk to real PostgreSQL and S3, so they need a disposable
database and bucket:

| Command                    | Needs                                  | Run it when you change                         |
| -------------------------- | -------------------------------------- | ---------------------------------------------- |
| `bun run test:integration` | PostgreSQL + S3 (Docker Compose stack) | Persistence, storage, MCP tools or HTTP routes |
| `bun run test:auth`        | Disposable PostgreSQL                  | Auth or session handling                       |
| `bun run test:oauth`       | Disposable PostgreSQL                  | OAuth discovery, DCR, PKCE or consent          |

`bun run test:integration` loads `test/integration-config.example` and runs every
`test/*.integration.ts`, plus each `test/*.test.ts` that reads a variable from
that file, serially. The other unit files need no services and run in
`bun run test`. It exits non-zero when any
variable in that file is missing and when any test skips. A skip is not a pass:
the suite did not prove the invariant. The same rule is what the `integration`
job enforces.

The self-contained stack is defined by `docker-compose.yml` and
`test/integration-config.example`. Never point these commands at a database or
bucket that holds real data. The security-sandbox
reproducer is not a CI step: its control test still requires the viewer body to
be the stored HTML byte for byte, and the viewer now appends the comment bridge
inside the frame, so the run exits 3 before the race says anything. Updating
that harness is a separate change. `--suite integration` is not a CI step
either; the `integration` job already runs those suites.

## Pull requests

### Link issues when required

Bug fixes, chores and tests must reference an existing issue. Documentation,
refactor and feature PRs are exempt from the linked-issue check. When required,
write `Fixes #123` or `Closes #123` in the PR description.

Before implementing new functionality, open a feature request that describes the
problem, why it belongs in Artiflow and your proposed approach. Wait for design
approval before opening the implementation PR.

Base the branch on `main`.

### Keep it focused

- Keep PRs small and focused.
- Explain the problem and why the change fixes it.
- Check whether the functionality already exists.
- For UI changes, include before-and-after screenshots or video.
- For logic changes, explain what you tested and how a reviewer can verify it.

### Keep it brief

Long, AI-generated PR descriptions and issues may be ignored. Write a short
explanation in your own words. If the change cannot be explained briefly, the PR
may be too large.

### Use conventional titles

PR titles follow `type(scope): summary`. Supported types are `feat`, `fix`,
`docs`, `chore`, `refactor` and `test`. The scope is optional.

Examples:

- `docs: update contributing guide`
- `fix(api): restore viewer scroll position`
- `feat(web): add workspace search`

## Code style and decisions

- **Comments:** `bun run check:comments` (`scripts/check-comments.mjs`).
- **Dashboard effects:** `bun run check:effects` (`scripts/check-effect-fetches.mjs`) fails when a
  `useEffect` or `useLayoutEffect` in `apps/dashboard` reaches HTTP: `fetch`, a call whose name reads
  like a request (`get…`, `list…`, `read…`, `save…`, `preview…`, `resolve…`, `post…`, and the same
  prefixes), or a call into a module that requests over HTTP even when the module is not named after
  the client. Load that data with TanStack Query.
- **Compilers:** the project type-checks with TypeScript 6, the newest release whose package still
  exposes the classic parser API that `astro check` and the two checks above rely on. Do not move
  to TypeScript 7 until Astro's `ts-content-mapper` replaces that API: with 7, `astro check` exits
  on startup and the parser API is gone.
- **Persistence:** product queries belong in repositories that receive the typed
  `AppDb`/`AppTx` from `apps/api/src/db/client.ts`. HTTP routes and MCP tools consume
  the same operations instead of duplicating SQL. Prefer Drizzle builders; keep
  typed `sql` fragments for CAS, database-clock expressions and constructs
  without a builder. `bun run check:boundaries` enforces the import edges.
- **Errors:** configuration and migration failures are explicit error classes
  (`ConfigError`, `MigrationTargetError`). Expected domain refusals are mapped to
  typed results at the transaction boundary, not thrown through the HTTP layer.
- **Security:** artifact bytes never execute on the application origin, and
  permissions are checked before any byte is read. Do not relax those guards to
  make a feature easier.

## Migrations

- Migrations are additive: new tables, columns, indexes and CHECKs. There are no
  down migrations.
- Generate them with `bun run db:generate`; commit the SQL under `drizzle/`.
- Apply them with `bun run db:migrate`. Re-running is a no-op.
- A non-loopback target requires `ARTIFLOW_ALLOW_REMOTE_MIGRATE=1`. Do not set it
  for a shared database you do not own.
- The repository never creates roles, databases, buckets, ACLs or bucket policies.

## Secrets and environment

- `.env.local` is git-ignored and created with mode `0600` by
  `bun run setup:local`. It holds the database URL, the S3 credentials and the
  auth signing secret.
- Never commit, print, paste or replace generated values with personal
  credentials. Use `bun run setup:auth` if you need to regenerate the auth secret.
- Production configuration lives in `.env.prod` (also git-ignored, mode `0600`).
  Service credentials belong in the external provider.
- The credentials in `test/integration-config.example` are public, loopback-only
  values for the disposable stack. Never reuse them outside it.

## Update the documentation

Product documentation is the website docs under
`apps/web/src/content/docs/docs/`. Read
[`skills/writing-product-docs/SKILL.md`](skills/writing-product-docs/SKILL.md) before
adding or changing a page, then run `bun run check:docs` and `bun run web:verify`.

Documentation is part of the change, not a follow-up. If a statement in `README.md`
or the website docs is no longer true after your change, fix it in the same PR.
