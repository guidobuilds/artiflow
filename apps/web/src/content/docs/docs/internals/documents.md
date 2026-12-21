---
title: Document artifacts
description: The Markdown draft, its operation log and block index, the freeze that publishes a revision, and the comments, suggestions and tabs built on top.
quadrant: explanation
reader: contributor
sidebar:
  order: 5
next:
  link: /docs/internals/designs/
  label: Design artifacts
---

A Markdown artifact, called a Doc in the interface, is the `markdown` kind with an editable draft.
The kind carries two draft formats, and the code keeps them apart by `formatVersion`.

| Format                         | Draft state                              | Identity                           | Tools and routes                                                  |
| ------------------------------ | ---------------------------------------- | ---------------------------------- | ----------------------------------------------------------------- |
| **Format 1** (legacy Markdown) | `{ formatVersion: 1, text }`             | `b_` block ids over the GFM source | `document_*` tools and the previous editor                        |
| **Format 2** (Docs v2)         | `{ formatVersion: 2, kind: "doc", doc }` | `n_` node ids over a typed tree    | `document_v2_*` tools, the Docs v2 editor and the `doc-v2` routes |

Markdown is the exchange projection of a format 2 tree, not its stored identity. This page covers the
legacy draft first and then the Docs v2 model, persistence, review and compatibility paths.

## Docs v2: the format 2 tree

`packages/domain/src/doc-v2.ts` owns the envelope, node types, attributes, marks, limits and canonical
JSON; `doc-v2-operations*.ts` applies atomic batches with subtree guards; `doc-v2-markdown.ts` converts
GFM and projects it back with losses; `doc-v2-render.ts`, `doc-v2-export.ts`,
`doc-v2-specialized.ts`, `doc-v2-formula.ts`, `doc-v2-table-data.ts`, `doc-v2-mermaid.ts` and
`doc-v2-math.ts` build the shared reading model, exports, table calculations and local renderers. Node
types cover text, headings, quotes, callouts, toggles, lists, task lists, code, Mermaid, math, typed
tables with formula columns, authorized image assets, dividers and inserted indexes. Limits live in
`DOC_V2_LIMITS`: 25,000 nodes, depth 32, 4 MiB document, 64 tables, 500 rows and 32 columns per table,
131,072 bytes of code or Mermaid, 8,192 bytes of math and 256 images.

A draft row in `documentDrafts` stores the validated state JSON, its sequence and an optional
`protectedNodes` list. Node ids follow `n_` plus 32 hex digits; a subtree guard is the SHA-256 digest of
the node's canonical identity, type, attributes, text and content. `documentV2Requests` stores each
accepted batch by request key and payload digest so a retry replays without writing again.
`documentConversionMaps` holds the reversible mapping between format 1 block ids and format 2 node ids.
Other Docs v2 tables are `documentV2Versions`, `documentV2ProtectionEvents`, `documentV2Suggestions`,
`documentV2SuggestionRequests` and `documentTabTrash`.

`apps/api/src/domain/documents/doc-v2-persistence.ts` and
`apps/api/src/adapters/postgres/doc-v2-store.ts` own the transactional writes. A batch runs through the
shared room authority (`apps/api/src/collab/doc-v2-sync.ts` and `apps/api/src/collab/rooms.ts`), which
serializes writers per artifact, persists once and broadcasts the new draft to open authenticated web
clients. `apps/api/src/domain/documents/doc-v2-tool-transport.ts` adapts the MCP and API tools to that
transport. When a deployment omits the transport, `document_v2_apply` and `document_v2_restore` refuse
with `unavailable` / `doc_v2_write_transport_required` and write nothing. Publication and pinning use
`doc-v2-publish.ts`; public live readers get a projection built by `apps/api/src/domain/generation/doc-v2.ts`.

## Docs v2: identity, permissions, suggestions and history

`packages/domain/src/doc-v2-permissions.ts` defines the roles `owner`, `editor`, `commenter`,
`reader` and `none`, and the surfaces `web`, `mcp`, `plugin` and `api`. The identity helpers in
`apps/api/src/identity/doc-v2-actor.ts` derive the actor from the authenticated session or token:
client authorship is never trusted, and MCP, plugin and API callers need `artifacts:read` for reads and
`artifacts:write` for writes. Writers need the owner or editor role; suggestions can be created by
commenters too and only the author can withdraw them; accepting or rejecting needs the owner or editor
role. Only a `web` actor can change block protection (`authorizeDocV2ProtectionChange`), and an agent
edit touching a protected node refuses with `invalid_operation` / `block_protected`. Protection changes
append an event to `documentV2ProtectionEvents` and a history entry.

Docs v2 suggestions are defined in `packages/domain/src/doc-v2-suggestions.ts` and wired through
`apps/api/src/domain/documents/doc-v2-suggestions.ts`. A proposal stores guarded operations with
previews of the original, proposed and current nodes, a category (`text`, `attributes`, `structure`,
`table` or `mixed`), member node ids and an optional intervention label. Statuses are `open`,
`accepted`, `rejected` and `withdrawn`; groups can group by block, section, category, author or
intervention. Accepting one suggestion or a group applies the stored operations and the decision in
one transaction, refuses divergent content with `suggestion_diverged` and the three previews, and
replays an idempotency key without applying twice. The HTTP surface is
`apps/api/src/routes/doc-v2-suggestions.ts`; the web editor shares the same handlers.

Docs v2 history lives in `apps/api/src/domain/documents/doc-v2-history.ts` and
`packages/domain/src/doc-v2-history.ts`. It records automatic versions, named versions, published
revisions and protection changes with actor, surface and timestamps; filters narrow by kind, tab,
surface, author, date range and search. `document_v2_version_create` captures every format 2 tab as a
named version; `document_v2_restore` plans a restore at document, tab, section, block or cell scope,
converts a format 1 revision through its stored conversion map when needed, keeps compatible later
edits outside the scope, preserves anchors on surviving content, never restores old permissions or
expired protections, and appends a new automatic version. Automatic retention defaults to 100 versions
per document (`ARTIFLOW_DOC_V2_HISTORY_AUTOMATIC_LIMIT`, 1 to 5000); named versions and versions
referenced by `restoredFromVersionId` are kept. There is no visual comparison.

Comments on a format 2 draft use the `doc-v2` anchor in `packages/domain/src/doc-v2-comments.ts`: a
tab id, node id and target kind `text`, `line`, `cell`, `image` or `block`, with offsets for text and
source lines, an optional image region, and a quote. `apps/api/src/domain/comments/doc-v2-comment-support.ts`
retargets and resolves anchors against the live tree; `relink` moves an orphaned root to a new anchor.

## Docs v2: compatibility, routes and exchange

The two formats never silently convert into each other. `document_*` tools and `PUT /api/artifacts/:id/document`
refuse a format 2 draft with `version_mismatch` (`expectedFormatVersion: 1`,
`actualFormatVersion: 2`), and `document_v2_*` tools refuse a format 1 draft with
`expectedFormatVersion: 2`, `actualFormatVersion: 1`. A version outside 1 and 2 answers
`unsupported_document_version`. `ARTIFLOW_DOC_V2_NEW_DOCS=1` selects format 2 for new Docs created by
`artifact_generation_start`, the dashboard and imports; existing format 1 drafts stay on the legacy
editor and tools.

Conversion and rollback rehearsals live in `packages/domain/src/doc-v2-markdown.ts`,
`packages/domain/src/doc-v2-v1.ts` and `apps/api/src/domain/documents/doc-v2-v1-cut.ts`. A conversion
map records the source bytes, boundary sequences and the `b_`-to-`n_` bijection per tab; a cut writes
the converted revision and draft and a rollback restores the original format 1 draft. The public REST
routes for format 2 are under `/api/v1/artifacts/{id}/doc-v2/` (`read`, `apply`, `history`, `versions`,
`restore` and the suggestion routes); the dashboard session routes add `protection`, `publish` and
`snapshots`. Imports accept Markdown, TXT, sanitized HTML and CSV through `document-import.ts` and
exports render Markdown, HTML, DOCX, TXT and PDF through `document-export.ts` and `doc-v2-export.ts`.

## Format 1: the legacy Markdown draft

The legacy stored revision is a canonical Markdown document, the draft is a sequence of edits on top of
it, and a freeze turns the draft into the next revision. Comments, suggestions and tabs all read the
same draft and block index.

## The writes

A Doc can be written at these levels:

| Entry                                    | What it writes                                               | Source                                                                                                              |
| ---------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| `artifact_generation_start`              | A new document, its first revision and the progressive plan. | `packages/mcp-server/src/server.ts`; `startGeneration` in `apps/api/src/domain/generation/service.ts`.              |
| `artifact_write` with `kind: "markdown"` | A whole document in one revision (legacy and imports).       | `packages/mcp-server/src/server.ts`, then `writeArtifact` in `apps/api/src/domain/commit-flow.ts`.                  |
| `document_create`                        | A whole document and its first draft (legacy and imports).   | `packages/mcp-server/src/server.ts`; `documentCreate` in `apps/api/src/mcp/backend.ts`.                             |
| `document_apply`                         | Typed operations against the current draft.                  | `packages/mcp-server/src/server.ts`; `applyOperationsAndFreeze` through `apps/api/src/domain/documents/service.ts`. |
| `PUT /api/artifacts/:id/document`        | The full text from the browser editor.                       | `apps/api/src/routes/editing.ts`.                                                                                   |

`writeArtifact` validates a text kind by decoding the bytes as UTF-8 Markdown. It does not parse the
Markdown for a whole-document write; the block index is built later, when a draft is opened.

## The document model

`apps/api/src/domain/documents/service.ts` is the document engine. Its persistent pieces are:

| Table                   | Holds                                                                                                                                     |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `artifactRevisions`     | The frozen snapshots, one per tab revision, with `formatVersion`, `seqFrom`, `seqTo`, bytes, digest and `blockIndex`.                     |
| `documentDrafts`        | The live draft per artifact and tab: `seq`, `formatVersion` and the `state` JSON.                                                         |
| `documentOperations`    | One row per applied or rejected batch: `seq`, `baseSeq`, `authorKind`, `authorId`, `ops`, `payloadDigest`, `result` and `idempotencyKey`. |
| `documentBlocks`        | The stable block index: `blockId`, kind, line range, `hash`, `seq`, `rev` and optional `meta.intent`.                                     |
| `documentTabs`          | Tab id, name, position, `publishedSeq` and `currentRevisionId`.                                                                           |
| `documentSuggestions`   | Proposals against the block index, with `status`, `baseSeq`, `baseRev` and `asOf`.                                                        |
| `documentSuggestionOps` | One guarded operation per proposal row.                                                                                                   |

The draft state for a text document is `{ formatVersion, text }`. `DOCUMENT_FORMAT_VERSION` starts at
1 in `apps/api/src/domain/documents/constants.ts`. The canonical bytes written to storage are produced
by `canonicalBytes` in `packages/domain/src/document-operations.ts`, so the same text always produces
the same object.

The block model lives in `packages/domain/src/document-operations.ts`. A block is one of the
`BLOCK_KINDS`: `heading`, `paragraph`, `list-item`, `code-fence` and `table`. A stable block id has the
form `b_` plus eight hexadecimal characters, and its hash is 16 hexadecimal characters. The database
enforces those shapes. `reconcileBlocks` in `packages/domain/src/document-blocks.ts` carries an id
across an edit when the content moved or changed, so an operation and a comment can still name the
same block.

## Editing from the dashboard

The editor route is `/edit/<artifactId>` in `apps/dashboard/src/router.tsx`. `EditorPage` loads the
document with `getDocument`, mounts TipTap with the extensions from
`packages/domain/src/markdown-doc.ts`, and starts a live session when it can.

There are two write channels:

- **Live collaboration.** `openCollabSession` in `apps/dashboard/src/collab.ts` connects to
  `/api/collab/<artifactId>` or `/api/collab/<artifactId>/<tabId>` using Yjs. The server side is
  `attachCollabServer` and `createRooms` in `apps/api/src/collab/socket.ts` and
  `apps/api/src/collab/rooms.ts`. A room flushes its text with `flushDocumentText` in
  `apps/api/src/collab/flush.ts`, which diffs the base text against the current text and applies the
  operations. The debounce is `COLLAB_DEBOUNCE_MS` (1500 ms).
- **Autosave.** `Autosave` in `apps/dashboard/src/editor-autosave.ts` saves 1500 ms after the last
  change (`AUTOSAVE_MS`). It sends the full text to `PUT /api/artifacts/:id/document` with either
  `expectedSeq` or `expectedRevisionId`, plus an optional `tabId`.

The route in `apps/api/src/routes/editing.ts` checks the kind, the editor permission and the current
revision. It computes `diffDocumentOperations` between the stored draft and the submitted text, applies
the batch with `applyOperations`, then calls `freezeIfDue`. A concurrent writer answers `409
concurrent_edit` with `currentSeq` and `currentRevisionId`; nothing is overwritten.

## Revisions and freezing

A Doc publishes a snapshot when one of two thresholds is reached:

- `FREEZE_OPERATION_THRESHOLD` is 100 pending operations.
- `FREEZE_INTERVAL_MS` is 600,000 ms (10 minutes) since the last snapshot.

`freeze` in `apps/api/src/domain/documents/service.ts` writes the canonical bytes with
`ArtifactStore.putRevisionAtKey`, builds the block index with `indexBlocks` (or `sceneBlockIndex` for a
scene), and commits the snapshot with `commitSnapshot`. The snapshot records `seqFrom` and `seqTo`, so
the operations it covers are known. `document_publish` forces a publish through the same `freeze`
function with `force: true`.

A restore appends the old content as a new revision. `restoreDocument` first refuses when the draft has
pending changes; the route is `POST /api/artifacts/:id/revisions/:revisionId/restore`.

## Comments

A Markdown comment anchors to a `text-range` or to a `block`; `KIND_CAPABILITIES` in
`packages/domain/src/kinds.ts` declares both for this kind. The routes are in
`apps/api/src/routes/comments.ts`:

- `GET /api/artifacts/:id/comments` lists threads for a tab.
- `POST /api/artifacts/:id/comments` creates a root comment at an anchor.
- `POST /api/artifacts/:id/comments/:commentId/resolve` and `/unresolve` change its state.
- `DELETE /api/artifacts/:id/comments/:commentId` deletes the comment.

After a text operation, `applyOperations` calls `store.reanchorComments` so a block comment moves with
its block. `apps/api/src/adapters/postgres/comments-repo.ts` owns the query side, and the dashboard
renders the threads in `apps/dashboard/src/components/comments/`.

## Suggestions

A suggestion stores operations without changing the draft. The MCP tools are `document_suggest`,
`document_suggestions` and `document_decide` in `packages/mcp-server/src/server.ts`. The service
functions are `suggestOperations`, `listSuggestions` and `decideSuggestion` in
`apps/api/src/domain/documents/service.ts`.

A suggestion records `baseSeq`, `baseRev`, `asOf` (the hash of its block basis) and a status of `open`,
`accepted`, `rejected` or `withdrawn`. Accepting it applies its guarded operations through the same
batch path as `document_apply`, so a stale block answers `stale_block` with the current hash and
revision. The HTTP surface is in `apps/api/src/routes/suggestions.ts`:
`GET /api/artifacts/:id/suggestions`, `GET /api/artifacts/:id/document-view` and
`POST /api/artifacts/:id/suggestions/:suggestionId/decide`.

## Tabs

A document tab is a separate draft and revision stream inside one artifact. The main tab has the id
`main` and cannot be deleted. A new id matches `^[a-z0-9][a-z0-9_-]{0,31}$`.

| Tool                   | Route                                   | Effect                                                                   |
| ---------------------- | --------------------------------------- | ------------------------------------------------------------------------ |
| `document_tabs`        | `GET /api/artifacts/:id/tabs`           | Lists the tabs in position order.                                        |
| `document_tab_create`  | `POST /api/artifacts/:id/tabs`          | Creates a tab with an empty draft at sequence 0.                         |
| `document_tab_rename`  | `PATCH /api/artifacts/:id/tabs/:tabId`  | Changes the name only.                                                   |
| `document_tab_reorder` | `PUT /api/artifacts/:id/tabs/order`     | Rewrites every position.                                                 |
| `document_tab_delete`  | `DELETE /api/artifacts/:id/tabs/:tabId` | Removes the tab, its draft, its operations and its tab-scoped revisions. |

`artifactRevisions` is unique on `(artifactId, tabId, revision)`, so the main revision number and a
tab revision number are separate. `documentTabs.currentRevisionId` is the head for that tab.

## What the model does not do

- **No merge.** An operation or a save built on an older sequence answers a conflict and leaves the
  newer draft in place.
- **No per-tab cross-write.** A batch is scoped to one tab; a tab id the document does not hold answers
  `unknown_tab`.
- **No arbitrary HTML in Markdown.** MarkdownIt runs with `html: false` in
  `apps/api/src/viewer/views/markdown.ts`, so raw HTML in the source appears as text.

## Related

- [Docs](/docs/artifacts/markdown/) for the reader-facing editor.
- [Document tabs](/docs/guides/tabs/) for the task view of tabs.
- [Document suggestions](/docs/guides/suggestions/) for accepting and rejecting a proposal.
- [Design artifacts](/docs/internals/designs/) for the scene version of the same draft engine.
