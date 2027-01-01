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

Read [Architecture](/docs/developers/architecture/) first if you want to follow one write from end to
end. This page answers the other question: which folder owns the thing you are about to change.

## Words the code uses

The kinds of artifact are declared once, in `packages/domain/src/kinds.ts`. Some of them have a
different name on screen.

| Word                 | What it means in the code                                                                                     |
| -------------------- | ------------------------------------------------------------------------------------------------------------- |
| `html`               | The HTML artifact kind. The dashboard calls it a Page.                                                        |
| `doc`                | The structured document kind and its tree. The dashboard calls it a Doc. New names say `doc`, not `document`. |
| `canvas`, `deck`     | The two kinds drawn from frames. The dashboard calls them Design and Deck.                                    |
| `scene`              | The data format and operations that `canvas` and `deck` share.                                                |
| `page`               | A page inside a `scene`, or the on-screen label of an `html` artifact. It does not name a folder.             |
| viewer               | The public HTML the API serves for pages and shares.                                                          |
| draft                | The editable state of an artifact: operations and a sequence number, visible only to people who can edit.     |
| revision             | A published version. It never changes.                                                                        |
| shareable projection | What readers see while a generation is running. It can change without publishing a revision.                  |
| actor                | Whoever writes: the owner, an editor, an MCP agent or an `/api/v1` client.                                    |
| transport            | HTTP, MCP or a plugin. It translates shape and errors, and does not decide the rule.                          |

Stored values, URLs, tool names and package export paths keep the names they already have, even where
this table would choose another word.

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
       |                                     packages/contracts
       `--> packages/sdk, packages/domain, packages/contracts
```

The arrow means "imports". A package never imports an application, and the dashboard never imports the
API. The API is the only application that wires the persistent adapters to the domain and to the MCP
tool layer.

## apps/api

`apps/api` is the HTTP and MCP server. Its responsibility is to authenticate a request, check access,
run one application operation and return a response or a rendered viewer page. It owns PostgreSQL access,
object storage access, the Better Auth routes and the OAuth provider.

`apps/api/package.json` declares every library the server runs with, and the production images install
from it. The `package.json` at the root holds only the tools and what the tests and scripts import.

| Part                | Path                                                 | Responsibility                                                                                                                                                                             |
| ------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Application         | `apps/api/src/app.ts`                                | Creates the Hono app with `createApiApp`, mounts every route, the MCP endpoint and the `/api/v1` bridge.                                                                                   |
| Routes              | `apps/api/src/routes/`                               | One Hono app per surface: library, editing, scene, comments, suggestions, tabs, assets, sharing, export, admin, health, version and the `v1/` routes.                                      |
| Authentication      | `apps/api/src/auth.ts`, `apps/api/src/oauth.ts`      | Better Auth setup (`createAuth`, `createAuthApp`) and the OAuth resource/scope configuration (`oauthPlugins`, `API_RESOURCE_SCOPES`).                                                      |
| Use cases           | `apps/api/src/application/`                          | The server's operations on `@artiflow/domain` rules: commit and CAS operations, document drafts and operations, scene use case, staging, deletion, garbage collection and revision lookup. |
| PostgreSQL adapters | `apps/api/src/adapters/postgres/`                    | `createDatabase`, `drizzleDocumentStore`, access predicates, comment and revision queries, artifact caps and scene/artboard sources.                                                       |
| Storage adapters    | `apps/api/src/adapters/storage/`                     | The `StorageDriver` port, `LocalDriver`, `S3Driver` and `createStorageBackend`.                                                                                                            |
| Artifact store      | `apps/api/src/application/storage/artifact-store.ts` | `ArtifactStore`: object keys, hashes and limits for stored bytes, on top of a `StorageDriver`.                                                                                             |
| HTTP helpers        | `apps/api/src/http/`                                 | Bearer and session principals, body limits, and `document-gate.ts`, the access check of the routes that open or edit a document.                                                           |
| Collaboration       | `apps/api/src/collab/`                               | The Yjs socket, the rooms that serialize writers of a Doc, and the messages that tell open readers about a change.                                                                         |
| MCP                 | `apps/api/src/mcp/`                                  | `createMcpApp` in `mount.ts`, `createArtifactTools` in `artifact-tools.ts`, and `createMcpBackend` in `backend.ts`.                                                                        |
| Viewer              | `apps/api/src/viewer/`                               | `prepareViewer`, `artifactView`, the HTML wrapper, `htmlView`, `markdownView`, `sceneView` and the scene renderer.                                                                         |

The boundary example is `apps/api/src/mcp/backend.ts`: `createMcpBackend` implements the
`McpBackend` interface from `@artiflow/mcp-server/ports` and supplies PostgreSQL and storage from the
API. The MCP tool package therefore calls a port, while the API keeps every SQL statement and storage
read on its side.

## apps/dashboard

`apps/dashboard` is the React single-page application. It owns the library, the Docs editor, the
design canvas, the deck presentation, the HTML page surface, sharing dialogs, account screens and the
admin screens. It talks to the API over `fetch` and keeps server state in TanStack Query.

| Part        | Path                                                                                                                                    | Responsibility                                                                                                                              |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Shells      | `apps/dashboard/src/components/app/app-shell.tsx`                                                                                       | The library navigation, account menu and responsive frame used by the signed-in screens.                                                    |
| Router      | `apps/dashboard/src/router.tsx`                                                                                                         | Routes `/`, `/library`, `/edit/$artifactId`, `/canvas/$artifactId`, `/deck/$artifactId`, `/view/$artifactId` and the account/admin screens. |
| Editor      | `apps/dashboard/src/doc/EditorPage.tsx`, `apps/dashboard/src/doc/`                                                                      | Docs editor: structured blocks, tables, review modes, floating outline and docks, table of contents settings, history and comments.         |
| Canvas      | `apps/dashboard/src/canvas/`                                                                                                            | Scene canvas, artboard previews, interior edits, autosave, reconnect handling and design system panel.                                      |
| Deck        | `apps/dashboard/src/deck/DeckPage.tsx`                                                                                                  | Read-only slide presentation from the published scene.                                                                                      |
| HTML view   | `apps/dashboard/src/html/HtmlViewPage.tsx`                                                                                              | Sandboxed `srcdoc` frame, comments bridge, Play mode and revision chrome.                                                                   |
| API clients | `apps/dashboard/src/lib/auth-client.ts`, `lib/artifact-api.ts`, `lib/editor-api.ts`, `canvas/scene-api.ts`, `html/html-document-api.ts` | Typed `manageRequest` calls to the API, each with its own response parser.                                                                  |

Each surface has a folder in `apps/dashboard/src/`: `admin/`, `auth/`, `account/`, `library/`, `share/`,
`html/`, `doc/`, `canvas/` and `deck/`. A surface may use a screen or a component of another one: the
library opens the share window, and a deck draws its slides with the canvas. What belongs to no surface is
apart: `components/` for interface pieces, `query/` for server state, `lib/` for API clients and small
helpers, `access/` for the screens that decide who may open an artifact and `revisions/` for version
history. The root keeps the entries,
`main.tsx`, `router.tsx`, `viewer-comments.tsx` and `retouche.tsx`: the API and Vite load the last two by
their path.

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

`packages/domain` holds the rules that the API, the dashboard and MCP must agree on. It has three kinds
of code:

- **The model.** Artifact kinds (`packages/domain/src/kinds.ts`, `KIND_CAPABILITIES`), the scene format
  and its operations (`scene.ts`, `scene-operations.ts`), the Docs tree with its operations, history and
  suggestions (`doc.ts`, `doc-operations.ts`, `doc-history.ts`, `doc-suggestions.ts`), comment anchors
  and permissions.
- **Renderers.** Pure functions from the model to text: `doc-render.ts` for the reading view,
  `doc-export.ts` for Markdown, HTML, DOCX and plain text, and `doc-markdown.ts` for the Markdown
  adapter in both directions.
- **Code that runs inside a sandboxed frame.** `interior-bridge.ts` builds a script, and
  `html-locator.ts` holds functions whose source text the viewer copies into one. `html-bridge.ts` and
  `design-bridge.ts` define and check the messages those scripts exchange with the page around them.

One helper has a name that hides what it does: `markdown.ts` only splits, joins and decodes lines of text,
and the Markdown engine is `doc-markdown.ts`. `content-hash.ts` exports `contentHash`, a short
non-cryptographic fingerprint; stored bytes are identified with `sha256.ts`.

The files in `packages/domain/src/` are grouped by concept:

- `doc/`: the Doc tree, its operations, history, suggestions, collaboration and Markdown.
- `scene/`: the scene format, its operations, pages, the design system and artboards.
- `html/`: locating and editing an element inside the HTML of an artifact, and the messages of an edit
  inside a frame.
- `bridge/`: the scripts that run inside a sandboxed frame, the markup they insert and the other messages
  they exchange with the page around them.
- `access/`: who may see, control or edit an artifact or a Doc.
- `comments/`: comment anchors, tabs and the placement of threads.
- `render/`: the reading view of a Doc, its exports, and `markdown.ts`.

A file that belongs to no single folder stays in `packages/domain/src/`, such as `kinds.ts`, `sha256.ts`,
`manual-artifacts.ts` and the generation files. The import paths, `@artiflow/domain/<name>`, do not include
the folder.

The package has no HTTP, database, filesystem, child-process or AWS SDK import.

The boundary example is `packages/domain/src/kinds.ts`: `KIND_CAPABILITIES` is the single row that tells
the API, the dashboard and the MCP tools which viewer, write mode and comment anchors a kind uses.

## packages/contracts

`packages/contracts` is the leaf of wire schemas. It holds Zod schemas for artifacts
(`packages/contracts/src/artifacts.ts`), documents, comments, shares, accounts, admin settings and
scene payloads. It imports only `zod`; it imports no other package and no application code.

The boundary example is `createArtifactRequestSchema` in `packages/contracts/src/artifacts.ts`, used by
`apps/api/src/routes/v1/create.ts` to parse the create request. The SDK takes its request type from the same
schema and parses the reply with `createArtifactResponseSchema`.

The inputs that HTTP, MCP and the plugin share are here too: `packages/contracts/src/doc-operations.ts`,
`packages/contracts/src/scene-operations.ts` and `packages/contracts/src/generation.ts`. The scene kinds and
limits those schemas check live in `packages/contracts/src/scene-vocabulary.ts`, and `packages/domain` exports
them again next to the rules that use them. `packages/contracts/src/refusals.ts` lists the refusal codes that
have a guide; the guide texts stay in `packages/mcp-server/src/refusal-guides.ts`.

## packages/mcp-server

`packages/mcp-server` is the transport-agnostic MCP tool layer. `packages/mcp-server/src/server.ts`
creates the server with its instructions and calls the register functions of each surface in order.
The tools and their input schemas are in `packages/mcp-server/src/tools/`, split by surface. Reply and refusal
conventions are in `packages/mcp-server/src/constants.ts`, and recovery hints in
`packages/mcp-server/src/recovery.ts`. `packages/mcp-server/src/skills.ts` loads the product skills the server
offers over MCP. The package receives persistence through the `McpBackend` port
in `packages/mcp-server/src/ports.ts`; it imports no `pg`, no AWS SDK and no application code.

The boundary example is `packages/mcp-server/src/ports.ts`: `McpBackend` lists the operations the tools
need, and `apps/api/src/mcp/backend.ts` supplies them with PostgreSQL and object storage.

Reading and editing a Doc, reading and editing a scene, running a generation session and resolving a
viewer link are the same operations over HTTP and MCP. Each has one implementation in
`apps/api/src/application/` (`doc/`, `scene/`, `generation/` and `links/`). The routes in
`apps/api/src/routes/v1/` call it directly, and the tools receive it as a handler. The handler types are in
`packages/domain/src/` (`doc/doc-handlers.ts`, `scene/scene-handlers.ts`, `generation-handlers.ts` and
`link-handlers.ts`), so neither transport depends on the other.

A delivery inside a generation session is a batch with a key. The files in
`apps/api/src/application/generation/` divide the work:

- `batch-protocol.ts` reads the `generation` block and says what a repeated key means: a different
  payload, a stored refusal, content that still has to be confirmed, a session that still has to advance,
  or a finished result.
- `session-state.ts` holds the transitions of a session. They are pure functions.
- `scene-delivery.ts` and `doc-delivery.ts` apply the batch to a Design or a Doc. They recover
  differently on purpose. A Design looks for the recorded operation and refuses when it finds no proof. A
  Doc runs the same plan again, because its write is safe to repeat.
- `announcements.ts` holds the short notice that an agent is about to edit.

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
`packages/sdk/src/poll.ts` holds the polling primitives. At run time the package
imports only `@artiflow/contracts`.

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
skills. It imports `@artiflow/plugin-core`, `@artiflow/sdk`, `@artiflow/domain` and
`@artiflow/contracts`; it imports no app internals and no API code.

`plugins/opencode/src/panel/` is the OpenCode Desktop panel. `plugins/opencode/src/panel/main.ts` is the
only file that touches the host services; the others take what they need as parameters, so they run in
Node tests. `plugins/opencode/scripts/build-gui.mjs` bundles it into `plugins/opencode/gui/`, next to its
manifest. Only this folder may import `@opencode/ui`.

`skills/` holds the canonical agent skills, plus three that only serve this repository:
`skills/developing-artiflow/SKILL.md`, `skills/verify-dashboard/SKILL.md` and
`skills/writing-product-docs/SKILL.md`. `skills/creating-artifacts/SKILL.md`,
`skills/designing-artifacts/SKILL.md` and `skills/using-artiflow/SKILL.md` teach the flow, while the
MCP `howto` topics in `packages/mcp-server/src/howto-topics.ts` own the tool contract. `bun run
skills:build` writes the OpenCode copies under `plugins/opencode/skills/` and the copies the MCP server
serves under `packages/mcp-server/skills/`; `bun run skills:build --check` fails when a copy drifts.

## Where a new file goes

Put a new file in the folder of the concept it belongs to, not next to the file that happens to call it.

- **Dashboard:** the folder of its surface in `apps/dashboard/src/`, listed under "apps/dashboard" above.
  When a second surface needs it, move it to `components/`, `query/` or `lib/`. Do not add files to the
  root.
- **API:** HTTP translation in `apps/api/src/routes/`, the operation in `apps/api/src/application/`, and
  queries or drivers in `apps/api/src/adapters/`.
- **Domain:** the folder of the concept in `packages/domain/src/`, listed under "packages/domain" above.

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
routes is not a library: only apps/api/src/app.ts and other routes may import <target>
routes hold no SQL: move the query to apps/api/src/adapters/postgres
only apps/api/src/app.ts and apps/api/src/mcp may import <target>
```

The packages rule covers every folder under `packages/`, including one you add tomorrow.

A route module translates HTTP, so nothing else may import it to reuse the logic inside. The imports
that still do are listed in `scripts/boundary-exceptions.json`, and that list only shrinks: the check
fails when an entry is no longer needed, and `test/boundaries.test.ts` fails when one is added. The
OpenAPI generator is on the list because it reads the document that `apps/api/src/routes/v1/openapi.ts`
builds. Files under `test/` may import routes. No route queries the database: a route may import the
limits a schema module exports, but not its tables.

HTTP and MCP share operations through `apps/api/src/application/`, so inside the API only `apps/api/src/app.ts`
and `apps/api/src/mcp/` may import `@artiflow/mcp-server` or the `mcp` folder, types included. The rule has
no exceptions.

An import in `apps/`, `packages/` or `plugins/opencode/src` must also be declared in the `package.json` of
the workspace that contains the file, even when another workspace already installs the package. In
`apps/api` it must be one of the `dependencies`, because the production images do not install the
`devDependencies`:

```text
<package> is not declared in <manifest>, the package that imports it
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
