---
title: Architecture
description: Follow a write from an MCP tool or an HTTP route into PostgreSQL, object storage and the viewer, with the file that owns each step.
quadrant: explanation
reader: developer
next:
  link: /docs/developers/modules/
  label: Modules and boundaries
---

Artiflow has one API process, one static dashboard and one static documentation site. A write reaches
PostgreSQL and object storage through one path, and every viewer reads the same rows and objects back.
This page traces that path once, so you can open the right file instead of searching the tree.

The API is a Hono application created by `createApiApp` in `apps/api/src/app.ts`. It mounts the auth
routes, the dashboard API, the MCP endpoint and the viewer. The dashboard is a React single-page
application served as static files; in production the `web` container serves it from `apps/dashboard/dist`
and proxies `/api/*`, `/mcp`, `/mcp/*`, `/.well-known/*`, `/share/*` and `/artifact/*` to the API
(`docker/Caddyfile`). The docs site is a separate Astro build under `apps/web`.

## The request path

```text
MCP client -- POST /mcp --------------+
dashboard -- /api/* with a session --+--> Hono app (apps/api/src/app.ts)
HTTP client -- /api/v1 with a token -+             |
                                                   |-- auth.ts, oauth.ts
                                                   |-- routes/*.ts
                                                   |        `--> application/*.ts
                                                   |-- mcp/mount.ts
                                                   |        `--> packages/mcp-server
                                                   `-- adapters/postgres, adapters/storage
                                                                |
                                                PostgreSQL -----+----- object storage
                                                                |
                                                 viewer/* --> /artifact/<id>
                                                              /share/<token>
```

The HTTP API under `/api/v1` is not a second implementation. `serveV1` in `apps/api/src/app.ts`
rewrites `/api/v1/...` to the internal `/api/...` path, verifies the bearer token, checks the scope in
`apps/api/src/routes/v1/scopes.ts`, and forwards the request with an internal principal header. From
there the v1 routes and the MCP tools call the same operations. The dashboard's canvas save has
its own operation, `editScene` in `apps/api/src/application/scene/edit-scene.ts`, because it compares the
whole scene with the draft first. It joins the others at `applyOperations` in `apps/api/src/application/documents/service.ts`.

## Follow one write: artifact_write

An agent publishing a Page through MCP is the shortest complete path. The same steps apply to a
Design or a Deck, with the kind changing which validation and viewer run. Docs do not use this path:
`writeArtifact` and `commitUpload` refuse kind `doc` with `document_kind_requires_document_tools`.

1. **The tool accepts the call.** `packages/mcp-server/src/tools/uploads.ts` registers `artifact_write` with
   `registerTool`. It takes `text`, an optional `kind`, `title`, `artifactId` and `expectedRevisionId`,
   and enforces the `artifacts:write` scope. The inline text path is capped at `MAX_CHUNK_BYTES`, which
   is 1 MiB; larger payloads go through the staged upload tools.
2. **The API mounts the tools.** `createMcpApp` in `apps/api/src/mcp/mount.ts` verifies the bearer
   token and turns its claims into `McpClaims`. `apps/api/src/app.ts` builds the tool set with
   `createArtifactTools` from `apps/api/src/mcp/artifact-tools.ts`, injecting a persistence backend
   and the public viewer URL.
3. **The tool calls a port.** `createArtifactTools` receives an `McpBackend`. In the API,
   `createMcpBackend` in `apps/api/src/mcp/backend.ts` implements that port and maps `writeArtifact`
   to `apps/api/src/application/commit-flow.ts`.
4. **The application layer validates.** `writeArtifact` in `apps/api/src/application/commit-flow.ts` rejects an unknown
   kind, an empty payload and a payload over `MAX_ARTIFACT_BYTES` (16 MiB). A Design or Deck scene must parse with `readScene`, which runs before anything is stored.
5. **The bytes reach the store first.** The commit flow makes a key with `newRevisionStorageKey` and the
   SHA-256 of the bytes. `ArtifactStore.putRevisionAtKey` in
   `apps/api/src/application/storage/artifact-store.ts` checks both and calls the storage driver's `put`. Revision objects use `artifacts/<uuid>` keys and
   the driver receives `text/html; charset=utf-8` as the content type for every revision.
6. **The rows commit in one transaction.** `persistRevision` calls `createArtifactWithRevision` in
   `apps/api/src/application/commits.ts`. The transaction inserts the `artifacts` row and the
   `artifactRevisions` row, then sets `currentRevisionId` and `observedSizeBytes` on the artifact. A
   later write with `expectedRevisionId` uses `setRevisionCas`, which refuses to overwrite a newer head.
7. **The reply names the artifact.** The tool returns `artifactId`, `revisionId`, `revisionNumber`,
   `sizeBytes`, `observedSizeBytes` and `sha256`. `viewerUrl` adds `url`, which is
   `${publicOrigin}/artifact/<artifactId>`.
8. **The viewer reads it back.** `GET /artifact/:id` in `apps/api/src/routes/library.ts` checks the
   session or bearer token, checks the access predicate, and sends a signed-in browser to the right
   dashboard surface: `/view/<id>`, `/edit/<id>`, `/canvas/<id>` or `/deck/<id>`. Without a session, a
   browser accepting HTML receives the sign-in screen with `401`; a signed-in refusal receives the
   denied, missing, version or server screen. With `?embed=1` the redirect keeps that
   flag. A bearer request gets the server-rendered page instead. That page reads the bytes with `store.getRevision` and renders
   through `htmlView`, `markdownView` or `sceneView`.

## The Doc write path

A Doc is edited as operations on a tree, not as uploaded bytes. A batch from the browser or an agent runs
through the shared room authority (`apps/api/src/collab/doc-sync.ts` and `apps/api/src/collab/rooms.ts`),
which serializes writers per artifact, stores the draft once and broadcasts it to open editors. A freeze
then writes the canonical bytes as a revision. See [Inside the Docs engine](/docs/developers/docs-engine/).

To run the code on your machine, start with [Set up your environment](/docs/developers/set-up/).

## What the path guarantees

- **The object exists before the row.** A failed row insert leaves an object no revision points at;
  `startRevisionGcLoop` in `apps/api/src/application/gc.ts` removes unreferenced revision objects after a
  grace period.
- **A revision is immutable.** `artifactRevisions` has no update path. A restore appends a new row with
  the old bytes.
- **A write cannot silently replace a newer one.** `setRevisionCas` compares `currentRevisionId` in the
  same transaction that inserts the next revision, and answers a conflict instead.
- **Bytes are read only after access is checked.** `readableArtifactPredicate` in
  `apps/api/src/adapters/postgres/artifact-access.ts` is part of the query that finds the artifact, and
  the viewer reads the object only after that query returns a row.
- **The application origin does not execute artifact bytes.** The viewer puts stored HTML inside a
  sandboxed `srcdoc` frame. See [Inside the Page sandbox](/docs/developers/sandbox-engine/) for the sandbox and its CSP.

## Where to go next

- [Modules and boundaries](/docs/developers/modules/) for the responsibility, dependencies and import
  rules of each workspace.
- [Data model and access](/docs/developers/data-model/) for the rows, IDs, revision rules and URLs.
- [Inside the Docs engine](/docs/developers/docs-engine/) for the draft, operation and freeze model.

## HTML to PDF print runtime

Chromium runs in its own minimal `print` service (`docker/print.Dockerfile`), separate from the API
image. The API image ships no browser; the print image installs the `playwright-core`-pinned Chromium
build and headless shell into `/ms-playwright` (`PLAYWRIGHT_BROWSERS_PATH`) under Node.js 22 plus the
system libraries and fonts (`fontconfig`, `fonts-noto-core`, `fonts-noto-cjk`, `fonts-dejavu-core`, and the Playwright
font packages such as Liberation, Noto Color Emoji and Unifont). The print image starts through `tini`
so orphaned Chromium helpers are reaped and the service receives `SIGTERM`.

In `docker-compose.prod.yml` the print service:

- runs as uid/gid `1000:1000` with all capabilities dropped, a read-only root filesystem and a bounded
  `noexec` `/tmp` tmpfs;
- has no network (`network_mode: none`), no published ports, no `env_file` and no secrets;
- mounts only the dedicated `print-socket` volume at `/run/artiflow-print`, never the storage data;
- connects to the API over the private Unix socket `/run/artiflow-print/print.sock` (mode `0600`,
  directory `0700`);
- enforces `mem_limit` and `memswap_limit` of 512 MiB, `cpus: 1` and `pids_limit: 128`;
- applies `docker/print-seccomp.json`, a default-deny allowlist derived from Docker Engine's default
  profile (Apache-2.0; provenance and license in `docker/print-seccomp.NOTICE` and
  `docker/print-seccomp.LICENSE`) with all capability-gated rules removed and only the unprivileged
  syscalls needed by Node.js, Chromium and its user-namespace sandbox allowed (`clone`, `unshare`,
  `chroot`); architectures are x86_64 and aarch64.

The Chromium namespace sandbox is always on. Neither the image, the compose file nor an environment
variable can disable it, and no launch argument contains `--no-sandbox`. At startup the service prints
a probe document with the sandbox enforced; if the host or container policy does not permit it (for
example a seccomp profile that blocks user namespaces), the service logs `print service: refusing to
start without a working Chromium sandbox` and exits non-zero without creating a socket. There is no
insecure fallback. The API does not depend on the print service at startup, so the rest of the stack
keeps running and print calls report `unavailable` while the service is down.

The engine still disables JavaScript, networking, downloads, service workers and file-system access,
aborts every request outside `about:blank` and `data:`, filters the child environment and launches one
browser per print, closed and force-killed on timeout. Playwright's own signal handlers are disabled so
the service keeps its graceful shutdown and removes the socket on `SIGTERM`; stale sockets are removed
on start.

Defaults and ceilings enforced per print (service variables in parentheses):

| Limit           | Default | Ceiling | Notes                                                                |
| --------------- | ------- | ------- | -------------------------------------------------------------------- |
| `maxHtmlBytes`  | 4 MiB   | 16 MiB  | `ARTIFLOW_PDF_MAX_HTML_BYTES`; checked before Chromium starts        |
| `maxPdfBytes`   | 32 MiB  | 64 MiB  | `ARTIFLOW_PDF_MAX_PDF_BYTES`; larger output is discarded             |
| `timeoutMs`     | 15 s    | 120 s   | `ARTIFLOW_PDF_TIMEOUT_MS`; covers queue wait, render and close       |
| `maxConcurrent` | 1       | 4       | `ARTIFLOW_PDF_MAX_CONCURRENT`; one Chromium process per active print |
| `maxQueue`      | 4       | 16      | `ARTIFLOW_PDF_MAX_QUEUE`; `0` rejects waiting prints with `busy`     |

There is no separate per-process RSS cap in the adapter: memory is bounded by the input and output
caps, the timeout, concurrency, and the container cgroups in compose. Cleanup after a timeout is a
short graceful close followed by a forced kill, and the queue slot is released; `tini` reaps orphaned
Chromium helpers. Text outside the installed fonts falls back or renders with missing glyphs; add
font packages in a derived print image or point `ARTIFLOW_PDF_CHROMIUM_EXECUTABLE` at another binary.

### Client adapter

The API calls the print service through `apps/api/src/adapters/print/client.ts`; it never starts Chromium:

```ts
import { createPrintClient, HTML_PDF_LIMITS, HtmlPdfError } from "apps/api/src/adapters/print/client.ts";

const printer = createPrintClient();
const { pdf, durationMs } = await printer.print(authorizedHtml);
await printer.close();
```

- `createPrintClient(options)` accepts `socketPath`, `timeoutMs` (default 15 s + 5 s, ceiling 125 s),
  `maxHtmlBytes` (default 4 MiB, ceiling 16 MiB) and `maxResponseBytes` (default 64 MiB). With no
  `socketPath` it reads `ARTIFLOW_PRINT_SOCKET`, then falls back to `/run/artiflow-print/print.sock`.
- `pdf` is a `Uint8Array` starting with `%PDF`; authorization, version and tab checks happen in the API
  before calling. The input is self-contained HTML; the service re-validates it.
- Errors are `HtmlPdfError` with `code` (`invalid_options`, `invalid_input`, `input_too_large`,
  `unsafe_content`, `busy`, `timeout`, `output_too_large`, `unavailable`, `closed`, `print_failed`)
  and `detail`. A missing service or socket is `unavailable`.
- The wire protocol is one request per Unix socket connection: a 5-byte header (`uint8` frame type,
  `uint32BE` body length) followed by the HTML frame, then one PDF frame or one JSON error frame. The
  service bounds request and response sizes, drains nothing beyond the frame, and closes the socket
  after the response.
- `stats()` reports the client's active requests, `queued: 0` (the queue lives in the service) and
  `closed`; `close()` stops new prints and waits for active ones.

Verify images and compose policy without touching a deployment or mounting host paths:

```sh
bun run check:print-runtime
```

The script checks the compose policy and Dockerfile invariants, builds disposable print and API images,
starts the print container with the real policy (uid 1000, no network, read-only, dropped capabilities,
scoped seccomp, memory/CPU/pids limits), checks socket ownership and fonts, prints a Unicode multi-page
table with a URI link from the API image through the client, checks input/output/queue/timeout handling,
recovery, zero leftover Chromium processes or profiles, socket removal on shutdown and the `unavailable`
mapping, then verifies that a policy without namespace syscalls makes the service fail closed. It
removes its containers, volumes and images. Pass `--print-image <tag> --api-image <tag>` to check
already-built images.
