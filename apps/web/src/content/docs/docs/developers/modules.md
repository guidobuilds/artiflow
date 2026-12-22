---
title: Modules and boundaries
description: What each workspace owns, what it may import, and where your change goes.
quadrant: explanation
reader: developer
next:
  link: /docs/developers/data-model/
  label: Data model and access
---

Artiflow is a Bun workspace with three applications, six shared packages, one harness plugin and the
agent skills. The import boundaries are enforced by `scripts/check-boundaries.mjs`, so a change that
reaches across a boundary fails `bun run check:boundaries` before it reaches review.

## Dependency direction

```text
apps/web                    static Astro site, no workspace package import
apps/dashboard --> packages/sdk --> packages/contracts
       `---------> packages/domain --> packages/contracts

apps/api --> packages/mcp-server --> packages/domain --> packages/contracts
       |              `------------> packages/contracts
       |--> packages/mcp-apps --> packages/mcp-server, packages/domain
       |--> packages/contracts
       `--> packages/domain

plugins/opencode --> packages/plugin-core --> packages/sdk, packages/mcp-server, packages/domain,
                                             packages/contracts
```

The arrow means "imports". A package never imports an application, and the dashboard never imports the
API. The API is the only application that wires the persistent adapters to the domain and to the MCP
tool layer.

## apps/api

`apps/api` is the HTTP and MCP server. Its responsibility is to authenticate a request, check access,
run one domain operation and return a response or a rendered viewer page. It owns PostgreSQL access,
object storage access, the Better Auth routes and the OAuth provider.

| Part                | Path                                            | Responsibility                                                                                                                                        |
| ------------------- | ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Application         | `apps/api/src/app.ts`                           | Creates the Hono app with `createApiApp`, mounts every route, the MCP endpoint and the `/api/v1` bridge.                                              |
| Routes              | `apps/api/src/routes/`                          | One Hono app per surface: library, editing, scene, comments, suggestions, tabs, assets, sharing, export, admin, health, version and the `v1/` routes. |
| Authentication      | `apps/api/src/auth.ts`, `apps/api/src/oauth.ts` | Better Auth setup (`createAuth`, `createAuthApp`) and the OAuth resource/scope configuration (`oauthPlugins`, `API_RESOURCE_SCOPES`).                 |
| Domain              | `apps/api/src/domain/`                          | Commit and CAS operations, document drafts and operations, scene use case, staging, deletion, garbage collection and revision lookup.                 |
| PostgreSQL adapters | `apps/api/src/adapters/postgres/`               | `createDatabase`, `drizzleDocumentStore`, access predicates, comment and revision queries, artifact caps and scene/artboard sources.                  |
| Storage adapters    | `apps/api/src/adapters/storage/`                | The `StorageDriver` port, `LocalDriver`, `S3Driver`, `createStorageBackend` and the `ArtifactStore` facade.                                           |
| MCP                 | `apps/api/src/mcp/`                             | `createMcpApp` in `mount.ts`, `createArtifactTools` in `artifact-tools.ts`, and `createMcpBackend` in `backend.ts`.                                   |
| Viewer              | `apps/api/src/viewer/`                          | `prepareViewer`, `artifactView`, the HTML wrapper, `htmlView`, `markdownView`, `sceneView` and the scene renderer.                                    |

The boundary example is `apps/api/src/mcp/backend.ts`: `createMcpBackend` implements the
`McpBackend` interface from `@artiflow/mcp-server/ports` and supplies PostgreSQL and storage from the
API. The MCP tool package therefore calls a port, while the API keeps every SQL statement and storage
read on its side.

## apps/dashboard

`apps/dashboard` is the React single-page application. It owns the library, the Docs editor, the
design canvas, the deck presentation, the HTML page surface, sharing dialogs, account screens and the
admin screens. It talks to the API over `fetch` and keeps server state in TanStack Query.

| Part        | Path                                                                                                                   | Responsibility                                                                                                                              |
| ----------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Shells      | `apps/dashboard/src/components/app/app-shell.tsx`                                                                      | The library navigation, account menu and responsive frame used by the signed-in screens.                                                    |
| Router      | `apps/dashboard/src/router.tsx`                                                                                        | Routes `/`, `/library`, `/edit/$artifactId`, `/canvas/$artifactId`, `/deck/$artifactId`, `/view/$artifactId` and the account/admin screens. |
| Editor      | `apps/dashboard/src/EditorPage.tsx`, `apps/dashboard/src/document/`                                                    | Docs editor: structured blocks, tables, review modes, floating outline and docks, table of contents settings, history and comments.         |
| Canvas      | `apps/dashboard/src/canvas/`                                                                                           | Scene canvas, artboard previews, interior edits, autosave, reconnect handling and design system panel.                                      |
| Deck        | `apps/dashboard/src/deck/DeckPage.tsx`                                                                                 | Read-only slide presentation from the published scene.                                                                                      |
| HTML view   | `apps/dashboard/src/view/HtmlViewPage.tsx`                                                                             | Sandboxed `srcdoc` frame, comments bridge, Play mode and revision chrome.                                                                   |
| API clients | `apps/dashboard/src/auth-client.ts`, `artifact-api.ts`, `editor-api.ts`, `canvas/scene-api.ts`, `html-document-api.ts` | Typed `manageRequest` calls to the API, each with its own response parser.                                                                  |

The boundary example is `apps/dashboard/src/canvas/scene-autosave.ts`: it imports `canonicalScene`
from `@artiflow/domain/scene`, so the browser and the server serialize a scene with the same pure
function. The dashboard does not import a database, the API, `node:fs`, `node:child_process`, `node:net`,
`pg` or `@aws-sdk/`; the boundary check rejects those imports.

Dashboard effects do not fetch. `bun run check:effects` (`scripts/check-effect-fetches.mjs`) rejects
HTTP reached inside `useEffect` or `useLayoutEffect`, including through a module imported by name
(`artboard-source.ts`) or through a cached wrapper (`artboardPreviews.request`); loads belong in
TanStack Query.

## apps/web

`apps/web` is the landing page and this documentation site. `apps/web/astro.config.mjs` exports the
`sidebar` groups and the `redirects` map, and the pages live under `apps/web/src/content/docs/docs/`.
`apps/web/src/pages/index.astro` is the landing page at `/`. The site imports no workspace package at
runtime; its facts are checked by `scripts/check-docs.mjs` and `apps/web/scripts/check-built.mjs`.

The boundary example is `apps/web/astro.config.mjs` itself: `redirects` is the only place a moved docs
URL is recorded, and `sidebar` is the only place the docs groups are declared.

## packages/domain

`packages/domain` is the pure model shared by the API, the dashboard and MCP. It owns artifact kind
capabilities (`packages/domain/src/kinds.ts`, `KIND_CAPABILITIES`), the scene format and scene
operations (`scene.ts`, `scene-operations.ts`), Markdown lines and blocks
(`markdown.ts`, `document-operations.ts`, `document-blocks.ts`), the Docs tree, operations,
Markdown adapter, renderers, export and history (`doc*.ts`), comment anchors, comment tabs, the
design system, interior edits and the document export renderers. It has no HTTP, database, filesystem,
child-process or AWS SDK import.

The boundary example is `packages/domain/src/kinds.ts`: `KIND_CAPABILITIES` is the single row that tells
the API, the dashboard and the MCP tools which viewer, write mode and comment anchors a kind uses.

## packages/contracts

`packages/contracts` is the leaf of wire schemas. It holds Zod schemas for artifacts
(`packages/contracts/src/artifacts.ts`), documents, comments, shares, accounts, admin settings and
scene payloads. It imports only `zod`; it imports no other package and no application code.

The boundary example is `createArtifactRequestSchema` in `packages/contracts/src/artifacts.ts`, used by
`apps/api/src/routes/v1/create.ts` and by the SDK to parse the same create request.

## packages/mcp-server

`packages/mcp-server` is the transport-agnostic MCP tool layer. `packages/mcp-server/src/server.ts`
registers the tools and owns the reply, refusal and recovery conventions. The package receives
persistence through the `McpBackend` port in `packages/mcp-server/src/ports.ts`; it imports no `pg`,
no AWS SDK and no application code.

The boundary example is `packages/mcp-server/src/ports.ts`: `McpBackend` lists the operations the tools
need, and `apps/api/src/mcp/backend.ts` supplies them with PostgreSQL and object storage.

## packages/mcp-apps

`packages/mcp-apps` builds the MCP Apps viewer document and the host-capability helpers. It imports
`@artiflow/domain` and `@artiflow/mcp-server` for kind capabilities and constants; it does no I/O and
uses no filesystem, child-process or crypto module.

The boundary example is `mcpAppsViewerHtml` in `packages/mcp-apps/src/viewer.ts`, which renders the
host frame from `KIND_CAPABILITIES` without knowing where the artifact is stored.

## packages/sdk

`packages/sdk` is a typed `fetch` client for the public HTTP surface. `createSdkClient` in
`packages/sdk/src/client.ts` takes an injectable `fetch`, so the same client runs against a network URL
or against an in-process Hono app. `packages/sdk/src/auth.ts` holds the OAuth client flow, and
`packages/sdk/src/poll.ts` holds the polling primitives. The package imports only
`@artiflow/contracts`.

The boundary example is `createSdkClient`: it parses every response with the contract schema instead
of importing an API type.

## packages/plugin-core

`packages/plugin-core` is the harness-agnostic plugin runtime. It owns the OAuth client
(`packages/plugin-core/src/auth.ts`), instance URL validation (`core.ts`, `instanceUrl`), session
associations (`associations.ts`), tool mapping (`tools.ts`), how-to topics (`howto.ts`) and the
conformance kit (`conformance.ts`). It imports `@artiflow/contracts`, `@artiflow/domain`,
`@artiflow/mcp-server` and `@artiflow/sdk`, never an application.

The boundary example is `instanceUrl` in `packages/plugin-core/src/core.ts`: it accepts an absolute
`http` or `https` origin and rejects a path, query, fragment or credentials before the plugin uses it.

## plugins/opencode and skills

`plugins/opencode` is the OpenCode plugin. `plugins/opencode/src/index.ts` defines the plugin, registers
the `howto` tool, maps the artifact tools through `@artiflow/plugin-core/tools`, and loads the generated
skills. It imports `@artiflow/plugin-core` and its own files; it imports no app internals and no API
code.

`skills/` holds the canonical agent skills. `skills/creating-artifacts/SKILL.md`,
`skills/designing-artifacts/SKILL.md` and `skills/using-artiflow/SKILL.md` teach the flow, while the
MCP `howto` topics in `packages/mcp-server/src/howto-topics.ts` own the tool contract. `bun run
skills:build` writes the OpenCode copies under `plugins/opencode/skills/`; `bun run skills:build
--check` fails when a copy drifts.

## Boundary rules

`scripts/check-boundaries.mjs` scans `apps`, `packages`, `plugins/opencode/src`, `scripts` and `test`.
It reads static import specifiers in `.ts`, `.tsx` and `.mjs` files. These are the messages the script
writes when a rule fails, with the resolved target substituted for `<target>`:

```text
dashboard may only import its own sources and @artiflow/domain, contracts or sdk, not <target>
contracts is a leaf: it must not import other packages or app code: <target>
sdk may only depend on contracts, not <target>
packages must not import app code: <target>
api must not import dashboard, plugin or legacy web code: <target>
plugin must not import app internals: <target>
```

Some modules are server-only even inside an allowed area. This table lists the prefixes the script
rejects:

| Area                  | Modules it may not import                                                                          |
| --------------------- | -------------------------------------------------------------------------------------------------- |
| `dashboard`           | `node:fs`, `node:child_process`, `node:net`, `pg`, `@aws-sdk/`                                     |
| `packages/contracts`  | `node:http`, `hono`, `pg`, `@aws-sdk/`                                                             |
| `packages/sdk`        | `node:http`, `hono`, `pg`, `@aws-sdk/`                                                             |
| `packages/domain`     | `node:http`, `hono`, `pg`, `@aws-sdk/`, `node:fs`, `node:child_process`, `node:net`                |
| `packages/mcp-server` | `node:http`, `hono`, `pg`, `@aws-sdk/`                                                             |
| `packages/mcp-apps`   | `node:http`, `hono`, `pg`, `@aws-sdk/`, `node:fs`, `node:child_process`, `node:net`, `node:crypto` |

The check is static. A computed import specifier or a dependency reached through a shell command is
outside it, so the review still has to reject those by hand.

## Where tests live

The root suite in `test/` covers the API and the packages: `test/*.test.ts` for unit and UI tests and
`test/*.integration.ts` for suites that need services. Dashboard end-to-end tests run with Playwright from
`apps/dashboard`. See [Test and open a pull request](/docs/developers/testing/).

## Related

- [Architecture](/docs/developers/architecture/) for the end-to-end write path.
- [Set up your environment](/docs/developers/set-up/) for the commands that run these checks.
- [Data model and access](/docs/developers/data-model/) for the rows the adapters read and write.
