---
title: Inside the Page sandbox
description: The HTML write path, the stored bytes, and the sandbox and CSP that keep a Page from reaching the application origin.
quadrant: explanation
reader: developer
next:
  link: /docs/developers/testing/
  label: Test and open a pull request
---

A Page is one self-contained HTML document. Artiflow stores the bytes exactly as the writer sent them
and serves them inside a sandboxed frame. There is no HTML parser in the write path and no server-side
sanitizer; the isolation is the frame sandbox plus the content security policy.

## The write

The agent path is the `artifact_write` tool in `packages/mcp-server/src/tools/uploads.ts` with `kind: "html"`,
or with no kind because `DEFAULT_ARTIFACT_KIND` is `html` in `packages/domain/src/kinds.ts`. The HTTP
path is `POST /api/v1/artifacts` in `apps/api/src/routes/v1/create.ts`. Both call `writeArtifact` in
`apps/api/src/application/commit-flow.ts`.

`writeArtifact` applies these checks before it stores anything:

1. The kind is present in `ARTIFACT_KINDS`.
2. The payload is a non-empty `Uint8Array`.
3. The payload is at most `MAX_ARTIFACT_BYTES`, which is 16 MiB in
   `apps/api/src/adapters/postgres/db/artifact-schema.ts`.
4. A Design or Deck scene must parse with `readScene`. An HTML payload is not parsed, normalized or
   validated as HTML.

The inline MCP path is stricter: the tool caps `text` at `MAX_CHUNK_BYTES` (1 MiB) and tells the caller
to use the staged upload tools for a larger or binary payload. The HTTP route accepts up to the 16 MiB
artifact cap.

## Storage

`writeArtifact` computes the SHA-256, creates a key with `newRevisionStorageKey`, and calls
`ArtifactStore.putRevisionAtKey` in `apps/api/src/application/storage/artifact-store.ts`. The store verifies
the digest, rejects an empty payload, applies the size cap, and calls the active driver's `put`.

- The object key is `artifacts/<uuid>`.
- The content type passed to the driver is `text/html; charset=utf-8`.
- The row is inserted afterwards by `createArtifactWithRevision` in
  `apps/api/src/application/commits.ts`, in a transaction that also sets `currentRevisionId`.
- An object whose row never commits is removed later by `startRevisionGcLoop` in
  `apps/api/src/application/gc.ts`.

The HTML bytes are therefore the same bytes in storage and on read. A Page is not a rendered snapshot
and does not depend on the dashboard build.

## The viewer

The signed-in entry point is `GET /artifact/:id` in `apps/api/src/routes/library.ts`. Without a
session, a browser request that accepts `text/html` receives the **Sign in to open this** screen with
status `401`; other clients keep the JSON `401`. With a session it redirects an HTML Page to
`/view/<id>`, which is the React surface in `apps/dashboard/src/html/HtmlViewPage.tsx`, once the
artifact and any pinned revision exist. A missing artifact, denied access, a missing version and a
server failure answer the shared error screens with their statuses. With a bearer token, or with
`?embed=1`, it serves the server-rendered page instead.

The server path uses `htmlView` in `apps/api/src/viewer/views/html.ts`:

- `artifactView` in `apps/api/src/viewer/artifact.ts` escapes the stored HTML into an iframe `srcdoc`.
  Escaping matters: the outer page never parses the artifact as its own markup.
- The iframe carries `sandbox="allow-scripts"` (`SANDBOX`) and `referrerpolicy="no-referrer"`.
- The response carries `VIEWER_CSP` through `VIEWER_HEADERS`.

The dashboard path fetches `/api/artifacts/:id/document` through `getHtmlDocument` in
`apps/dashboard/src/html/html-document-api.ts`. That endpoint is `htmlDocumentResponse` in
`apps/api/src/routes/html-document.ts`. It prepends the document policy with `withDocumentPolicy` and
appends the comment bridge script with `htmlBridgeScript`. The React surface then mounts the returned
HTML in an iframe with `HTML_FRAME_SANDBOX = "allow-scripts"` and `referrerPolicy: "no-referrer"`.

`apps/api/src/viewer/html.ts` is the barrel that re-exports these symbols. The implementation and the
policy strings live in `apps/api/src/viewer/artifact.ts`.

## The sandbox and its CSP

`VIEWER_CSP` and `DOCUMENT_CSP` are defined in `apps/api/src/viewer/artifact.ts`.

The wrapper policy is:

```text
default-src 'none';
script-src 'self' 'unsafe-inline';
style-src 'self' 'unsafe-inline';
frame-src 'self';
img-src 'self';
base-uri 'none';
form-action 'none';
connect-src 'self'
```

The document policy used by the HTML document endpoint is the same policy without `frame-src`:

```text
default-src 'none';
script-src 'self' 'unsafe-inline';
style-src 'self' 'unsafe-inline';
img-src 'self';
base-uri 'none';
form-action 'none';
connect-src 'self'
```

With `withDocumentPolicy`, the policy is inserted as a `<meta http-equiv="content-security-policy">`
after a leading doctype when one exists, otherwise at the start of the document. The sandbox without
`allow-same-origin` gives the frame an opaque origin, so a script in the Page cannot read the parent
document or call the dashboard API with its cookies.

A Page that depends on a remote image, a web font, a CDN script or a network request renders with that
resource missing. Inline scripts and inline styles do run, because `script-src` and `style-src` allow
`'unsafe-inline'`.

## Comments on a Page

HTML comments anchor to an element or to a point on the page; `KIND_CAPABILITIES` in
`packages/domain/src/kinds.ts` declares `element` and `page-point` for this kind. In the dashboard view
the comment bridge is `apps/dashboard/src/html/html-frame-bridge.ts` and the frame renderer is
`apps/dashboard/src/html/html-frame-comments.tsx`. On the server, `htmlDocumentResponse` appends
`htmlBridgeScript` with a per-request nonce and the pins from `bridgePins`.

## Freshness

An open Page polls its metadata every 8 seconds (`HTML_REFRESH_MS` in
`apps/dashboard/src/html/html-refresh.ts` for the app surface, and `INTERVAL_MS` in `viewerRefreshScript` for
the server-rendered page). A changed revision number or SHA-256 reloads the page. A pinned revision
does not poll. If a comment draft has text, the app surface defers the reload until the draft is sent or
cancelled.

## What a Page does not do

- **No server-side sanitizing.** Artiflow stores what it receives. Treat the sandbox and CSP as the
  security boundary, not a cleaning step.
- **No in-app editor.** The source changes only when an agent or the HTTP API writes a new revision.
- **No network.** The document policy has no remote source and the frame has no same-origin access.
- **No forms or popups.** `form-action 'none'` and the sandbox without `allow-forms` or
  `allow-popups` block them.

## Related

- [Page sandbox](/docs/developers/page-sandbox/) for what your HTML can and cannot do.
- [Pages](/docs/use/pages/) for the reader-facing behaviour.
- [Data model and access](/docs/developers/data-model/) for revision rows and `/artifact/<id>` URLs.
- [MCP tools for artifacts and uploads](/docs/developers/mcp-tools-artifacts/) for the exact `artifact_write` fields.
- [Limits](/docs/developers/limits/) for the size caps that apply to a write.
