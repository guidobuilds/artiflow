---
title: Inside the Docs engine
description: The structured Doc tree, its operation log and guards, the freeze that publishes a revision, and the features built on top.
quadrant: explanation
reader: developer
next:
  link: /docs/developers/scene-engine/
  label: Inside the Design and Deck engine
---

A **Doc** is the document artifact: `kind: "doc"` and a format 2 tree stored in `documentDrafts`.
Markdown is only the exchange projection; there is no legacy draft format, fallback or conversion.

## From an edit to a published version

1. A writer sends a batch of operations from the dashboard, an MCP tool or the API.
2. The actor is derived from the session or token, and its role is checked.
3. The room authority serializes writers for the artifact, applies the batch with its subtree guards,
   stores the draft once and broadcasts it to open editors.
4. A freeze writes the canonical bytes as a new revision, on its own threshold or on `document_publish`.

To run this locally, follow [Set up your environment](/docs/developers/set-up/), then open the same Doc
in two browser tabs.

## The tree

The tree code is in `packages/domain/src/doc/`. The reading view and the exports, `doc-render.ts`,
`doc-export.ts` and `doc-specialized.ts`, are in `packages/domain/src/render/`:

| File                                                                                                                           | Owns                                                                  |
| ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| `doc.ts`                                                                                                                       | Envelope, node types, attributes, marks, limits and canonical JSON    |
| `doc-operations*.ts`                                                                                                           | Atomic batches with subtree guards                                    |
| `doc-markdown.ts`                                                                                                              | Markdown to tree, and back with declared losses                       |
| `doc-render.ts`, `doc-export.ts`, `doc-specialized.ts`, `doc-formula.ts`, `doc-table-data.ts`, `doc-mermaid.ts`, `doc-math.ts` | Shared reading model, exports, table calculations and local renderers |

Node types cover
text, headings, quotes, callouts, toggles, lists, task lists, code, Mermaid, math, typed tables with
formula columns, authorized image assets, dividers and inserted indexes.

Limits live in
`DOC_LIMITS`: 25,000 nodes, depth 32, 4 MiB document, 64 tables, 500 rows and 32 columns per table,
131,072 bytes of code or Mermaid, 8,192 bytes of math and 256 images.

## Stored state

A draft row in `documentDrafts` stores the validated state JSON, its sequence, optional anchors and
`protectedNodes`. Node ids follow `n_` plus 32 hex digits; a subtree guard is the SHA-256 digest of
the node's canonical identity, type, attributes, text and content. `documentRequests` stores each
accepted batch by request key and payload digest so a retry replays without writing again. Other
Docs tables are `documentVersions`, `documentProtectionEvents`, `documentReviewSuggestions`,
`documentReviewSuggestionRequests`, `documentTabs`, `documentTabTrash`, `documentOperations` and
`documentNotifications`.

`apps/api/src/application/documents/doc-persistence.ts` and
`apps/api/src/adapters/postgres/doc-store.ts` own the transactional writes. A batch runs through the
shared room authority (`apps/api/src/collab/doc-sync.ts` and `apps/api/src/collab/rooms.ts`), which
serializes writers per artifact, persists once and broadcasts the new draft to open authenticated web
clients.

HTTP and MCP read and edit a Doc through the same two handlers, which `apps/api/src/app.ts` builds with
`apps/api/src/application/doc/handlers.ts` and passes to both. `read.ts` in that folder answers a read,
`prepare.ts` turns the granular and Markdown operations into a batch, `apply.ts` applies it, and
`transport.ts` hands it to the shared room. The handler sends the batch to
`apps/api/src/application/generation/doc-delivery.ts` first, which decides whether a generation session
takes it. The handler types are in `packages/domain/src/doc/doc-handlers.ts`. When a deployment omits the transport, `document_apply` and `document_restore` refuse with
`unavailable` / `doc_write_transport_required` and write nothing. Publication and pinning use
`doc-publish.ts`; public live readers get a projection built by `apps/api/src/application/generation/doc.ts`.

## Identity, permissions, suggestions and history

`packages/domain/src/access/doc-permissions.ts` defines the roles `owner`, `editor`, `commenter`, `reader`
and `none`, and the surfaces `web`, `mcp`, `plugin` and `api`. The identity helpers in
`apps/api/src/identity/doc-actor.ts` derive the actor from the authenticated session or token:
client authorship is never trusted, and MCP, plugin and API callers need `artifacts:read` for reads and
`artifacts:write` for writes. Writers need the owner or editor role; suggestions can be created by
commenters too and only the author can withdraw them; accepting or rejecting needs the owner or editor
role. Only a `web` actor can change block protection (`authorizeDocProtectionChange`), and an agent
edit touching a protected node refuses with `invalid_operation` / `block_protected`. Protection changes
append an event to `documentProtectionEvents` and a history entry.

Docs suggestions are defined in `packages/domain/src/doc/doc-suggestions.ts` and wired through
`apps/api/src/application/documents/doc-suggestions.ts`. A proposal stores guarded operations with
previews of the original, proposed and current nodes, a category (`text`, `attributes`, `structure`,
`table` or `mixed`), member node ids and an optional intervention label. Statuses are `open`,
`accepted`, `rejected` and `withdrawn`; groups can group by block, section, category, author or
intervention. Accepting one suggestion or a group applies the stored operations and the decision in
one transaction, refuses divergent content with `suggestion_diverged` and the three previews, and
replays an idempotency key without applying twice. The HTTP surface is
`apps/api/src/routes/doc-suggestions.ts`; the web editor shares the same handlers.

Docs history lives in `apps/api/src/application/documents/doc-history.ts` and
`packages/domain/src/doc/doc-history.ts`. It records automatic versions, named versions, published
revisions and protection changes with actor, surface and timestamps; filters narrow by kind, tab,
surface, author, date range and search. `document_version_create` captures every format 2 tab as a
named version; `document_restore` plans a restore at document, tab, section, block or cell scope,
keeps compatible later edits outside the scope, preserves anchors on surviving content, never restores
old permissions or expired protections, and appends a new automatic version. Automatic retention
defaults to 100 versions per document (`ARTIFLOW_DOC_HISTORY_AUTOMATIC_LIMIT`, 1 to 5000); named
versions and versions referenced by `restoredFromVersionId` are kept. There is no visual comparison.

Comments on a Doc use the `doc` anchor in `packages/domain/src/comments/doc-comments.ts`: a tab id, node id
and target kind `text`, `line`, `cell`, `image` or `block`, with offsets for text and source lines, an
optional image region, and a quote. `apps/api/src/application/comments/doc-comment-support.ts` retargets and
resolves anchors against the live tree; `relink` moves an orphaned root to a new anchor.

## Formats, routes and exchange

A stored draft or revision whose `formatVersion` is not 2 answers `version_mismatch` and never
degrades to Markdown. The REST routes for Docs are under `/api/v1/artifacts/{id}/document/` (`read`,
`apply`, `history`, `versions`, `restore`, `publish`, `export` and the suggestion routes); the
dashboard session routes add tabs, protection and snapshots. Imports accept Markdown, TXT, sanitized
HTML and CSV through `document-import.ts` and convert them to a format 2 tree; exports render
Markdown, HTML, DOCX and TXT through `doc-export.ts`, and PDF through
`apps/api/src/adapters/print/document-pdf.ts`, which prints the reading view from `doc-render.ts`.

## Editing from the dashboard

The editor route is `/edit/<artifactId>` in `apps/dashboard/src/router.tsx`. `EditorPage` loads the
structured document with `getDocument` and renders `DocEditorPage`. The editor writes through the
document sync channel (`apps/api/src/collab/doc-sync.ts` and `apps/api/src/collab/rooms.ts`) and the
authorized room transport; an unsupported legacy document shows an explicit message in the editor
instead of opening the previous Markdown editor.

## Revisions and freezing

`freeze` writes the canonical bytes for the tab at the current sequence, records the new
`artifactRevisions` row, and advances the tab's `publishedSeq` and `currentRevisionId` in the same
transaction. `document_apply` snapshots on its own when 100 operations or ten minutes are due and
`document_publish` freezes immediately; nothing pending refuses with `nothing_to_publish`. A revision
is immutable and pinned views read the bytes it stored.

## What the model does not do

- No legacy draft conversion, alias, rollback or dual format writes.
- No visual diff: history restores versions and shows metadata only.
- No automatic publishing of pending placeholders: closing a generation session removes them without
  freezing a historical revision.
- No client-supplied authorship or share widening from comments or suggestions.

## Related

- [Data model and access](/docs/developers/data-model/) for revisions, ids and access.
- [Docs content format](/docs/developers/docs-format/) for the content an agent reads and writes.
- [MCP tools for Docs](/docs/developers/mcp-tools-docs/) for the tool inputs and replies.
- [Modules and boundaries](/docs/developers/modules/) for the code layout and MCP tool handlers.
