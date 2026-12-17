---
title: Architecture overview
description: Follow a write from an MCP tool or an HTTP route through the Hono API into PostgreSQL, object storage and the viewer, with the file that owns each step.
quadrant: explanation
reader: contributor
sidebar:
  order: 1
next:
  link: /docs/internals/modules/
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
MCP client ── POST /mcp ──────────────┐
dashboard ── /api/* with a session ──┼──> Hono app (apps/api/src/app.ts)
HTTP client ── /api/v1 with a token ─┘             │
                                                   ├── auth.ts, oauth.ts
                                                   ├── routes/*.ts
                                                   │        └──> domain/*.ts
                                                   ├── mcp/mount.ts
                                                   │        └──> packages/mcp-server
                                                   └── adapters/postgres, adapters/storage
                                                                │
                                                PostgreSQL ─────┴───── object storage
                                                                │
                                                 viewer/* ──> /artifact/<id>
                                                              /share/<token>
```

The HTTP API under `/api/v1` is not a second implementation. `serveV1` in `apps/api/src/app.ts`
rewrites `/api/v1/...` to the internal `/api/...` path, verifies the bearer token, checks the scope in
`apps/api/src/routes/v1/scopes.ts`, and forwards the request with an internal principal header. The
route handler then runs the same function the dashboard and MCP tools use.

## Follow one write: artifact_write

An agent publishing a Page through MCP is the shortest complete path. The same steps apply to a
document, a Design or a Deck, with the kind changing which validation and viewer run.

1. **The tool accepts the call.** `packages/mcp-server/src/server.ts` registers `artifact_write` with
   `registerTool`. It takes `text`, an optional `kind`, `title`, `artifactId` and `expectedRevisionId`,
   and enforces the `artifacts:write` scope. The inline text path is capped at `MAX_CHUNK_BYTES`, which
   is 1 MiB; larger payloads go through the staged upload tools.
2. **The API mounts the tools.** `createMcpApp` in `apps/api/src/mcp/mount.ts` verifies the bearer
   token and turns its claims into `McpClaims`. `apps/api/src/app.ts` builds the tool set with
   `createArtifactTools` from `apps/api/src/mcp/artifact-tools.ts`, injecting a persistence backend
   and the public viewer URL.
3. **The tool calls a port.** `createArtifactTools` receives an `McpBackend`. In the API,
   `createMcpBackend` in `apps/api/src/mcp/backend.ts` implements that port and maps `writeArtifact`
   to `apps/api/src/domain/commit-flow.ts`.
4. **The domain validates.** `writeArtifact` in `apps/api/src/domain/commit-flow.ts` rejects an unknown
   kind, an empty payload and a payload over `MAX_ARTIFACT_BYTES` (16 MiB). A Markdown document must decode as
   UTF-8, and a Design or Deck scene must parse with `readScene`, which runs before anything is stored.
5. **The bytes reach the store first.** `ArtifactStore.putRevisionAtKey` in
   `apps/api/src/domain/storage/artifact-store.ts` builds a key with `newRevisionStorageKey`, recomputes
   the SHA-256, and calls the storage driver's `put`. Revision objects use `artifacts/<uuid>` keys and
   the driver receives `text/html; charset=utf-8` as the content type for every revision.
6. **The rows commit in one transaction.** `persistRevision` calls `createArtifactWithRevision` in
   `apps/api/src/domain/commits.ts`. The transaction inserts the `artifacts` row and the
   `artifactRevisions` row, then sets `currentRevisionId` and `observedSizeBytes` on the artifact. A
   later write with `expectedRevisionId` uses `setRevisionCas`, which refuses to overwrite a newer head.
7. **The reply names the artifact.** The tool returns `artifactId`, `revisionId`, `revisionNumber`,
   `sizeBytes`, `observedSizeBytes` and `sha256`. `viewerUrl` adds `url`, which is
   `${publicOrigin}/artifact/<artifactId>`.
8. **The viewer reads it back.** `GET /artifact/:id` in `apps/api/src/routes/library.ts` checks the
   session or bearer token, checks the access predicate, and sends a signed-in browser to the right
   dashboard surface: `/view/<id>`, `/edit/<id>`, `/canvas/<id>` or `/deck/<id>`. Without a session, a
   browser accepting HTML receives the sign-in screen with `401`; a signed-in refusal receives the
   denied, missing, version or server screen. A bearer request, or a request with `?embed=1`, gets the
   server-rendered page instead. That page reads the bytes with `store.getRevision` and renders
   through `htmlView`, `markdownView` or `sceneView`.

## What the path guarantees

- **The object exists before the row.** A failed row insert leaves an object no revision points at;
  `startRevisionGcLoop` in `apps/api/src/domain/gc.ts` removes unreferenced revision objects after a
  grace period.
- **A revision is immutable.** `artifactRevisions` has no update path. A restore appends a new row with
  the old bytes.
- **A write cannot silently replace a newer one.** `setRevisionCas` compares `currentRevisionId` in the
  same transaction that inserts the next revision, and answers a conflict instead.
- **Bytes are read only after access is checked.** `readableArtifactPredicate` in
  `apps/api/src/adapters/postgres/artifact-access.ts` is part of the query that finds the artifact, and
  the viewer reads the object only after that query returns a row.
- **The application origin does not execute artifact bytes.** The viewer puts stored HTML inside a
  sandboxed `srcdoc` frame. See [Page artifacts](/docs/internals/pages/) for the sandbox and its CSP.

## Where to go next

- [Modules and boundaries](/docs/internals/modules/) for the responsibility, dependencies and import
  rules of each workspace.
- [Artifact model](/docs/internals/artifact-model/) for the rows, IDs, revision rules and URLs.
- [Document artifacts](/docs/internals/documents/) for the draft, operation and freeze model.
