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

A Markdown artifact, called a Doc in the interface, is the Markdown kind with an editable draft. The
stored revision is a canonical Markdown document, the draft is a sequence of edits on top of it, and a
freeze turns the draft into the next revision. Comments, suggestions and tabs all read the same draft
and block index.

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
