---
title: Set up your environment
description: Run Artiflow locally with Bun and Node, from a clone to a running instance.
quadrant: tutorial
reader: developer
next:
  link: /docs/developers/architecture/
  label: Architecture
---

This takes you from a clone to a running instance on your machine.

```text title="Prompt for your agent"
Set up this Artiflow clone for development. Run bun install and bun run setup:local, then ask me to put
my PostgreSQL DATABASE_URL in .env.local without pasting it here. Do not print secrets. Then run
bun run check:local, bun run db:migrate and bun run dev, and tell me the URL to open.
```

You still create the database and edit `DATABASE_URL` yourself. It worked when the sign-in screen loads at
`http://127.0.0.1:5173/`.

## Requirements

| Tool          | Version                                         | Used for                                           |
| ------------- | ----------------------------------------------- | -------------------------------------------------- |
| Bun           | `>=1.4.5`                                       | Package manager, test runner, the API runtime      |
| Node.js       | `>=24.0.0` (verified on v24.17.0)               | Vite dev server, repository scripts                |
| PostgreSQL 16 | External                                        | Metadata and tests that need a database            |
| Storage       | A local directory by default, a bucket for `s3` | Artifact bytes                                     |
| Docker        | Optional                                        | Disposable integration stack and production images |

`bun.lock` is the single lockfile; do not add a second package manager's lock file. The workspace
covers `apps/*`, `packages/*` and `plugins/opencode`, and one root install feeds all of them.

## First run

```sh
bun install           # whole workspace, plugin included
bun run setup:local   # .env.local from .env.example (mode 0600), secrets, local storage root
# edit .env.local: DATABASE_URL
bun run check:local   # SELECT 1 and the storage readiness probe; creates only the local root
bun run db:migrate    # additive and idempotent
bun run dev           # API on 8787, dashboard on 5173
```

`setup:local` selects the `local` storage driver, writes `ARTIFLOW_STORAGE_LOCAL_ROOT` as an absolute
path under the git-ignored `.runtime/storage` directory and creates it, so a first run needs no bucket.
`node scripts/local.mjs setup --storage s3` switches an existing `.env.local` to the `s3` driver, which
reads the four `ARTIFLOW_S3_*` values instead; `docker-compose.yml` runs Garage for the integration
suites, which stay on the `s3` driver.

Open <http://127.0.0.1:5173/>. `bun run dev` owns only its child processes and refuses to start when
either port is taken; `ARTIFLOW_DEV_RUNTIME=bun|node` picks the API runtime (default `bun`).

## Where the code lives

| Path                           | Responsibility                                                                              |
| ------------------------------ | ------------------------------------------------------------------------------------------- |
| `apps/api`                     | Hono API, Better Auth, MCP transport and tools, viewers and HTTP routes.                    |
| `apps/dashboard`               | React SPA for the library, Docs editor, comments, sharing and account screens.              |
| `apps/web`                     | The landing page and this documentation site: Astro + Starlight, mounted at `/docs`.        |
| `packages/contracts`           | Zod wire schemas shared by the API, dashboard and SDK.                                      |
| `packages/domain`              | Pure model: kinds, scenes, the Docs tree, comment anchors, Markdown operations.             |
| `packages/mcp-server`          | Transport-agnostic MCP tool logic; receives persistence through ports, imports no drivers.  |
| `packages/mcp-apps`            | MCP Apps viewer document and host-capability helpers.                                       |
| `packages/plugin-core`         | Harness-agnostic plugin runtime: OAuth client, associations, tool mapping, conformance kit. |
| `packages/sdk`                 | Typed fetch client over the public HTTP surface, with injectable fetch.                     |
| `plugins/opencode`             | The OpenCode plugin workspace.                                                              |
| `skills`                       | Canonical `SKILL.md` content every harness integration packages.                            |
| `test`                         | Root suite: unit tests plus service-gated integration suites.                               |
| `scripts`, `drizzle`, `docker` | Repository checks, additive migrations, images and the Caddyfile.                           |

## Agent skills for contributors

`bun run skills:dev` links the repository-only skills so your agent discovers them. Run it once per
clone.

- `skills/developing-artiflow` helps it decide where a change goes and how to prove it. `AGENTS.md` tells
  every agent to read it before planning, editing or reviewing code.
- `skills/verify-dashboard` drives the real dashboard, the MCP tools and the plugin.
- `skills/writing-product-docs` covers these pages.

Branch, commit and pull request rules are in the repository's `CONTRIBUTING.md`.
