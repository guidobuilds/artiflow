---
title: MCP tools for Docs
description: Arguments, replies and refusals of the MCP tools that read, edit, suggest, publish, export, version and tab a Doc.
quadrant: reference
reader: developer
next:
  link: /docs/developers/mcp-tools-designs/
  label: MCP tools for Designs and Decks
---

The Doc tools read and change one structured `doc` draft: a format 2 tree of tabs, nodes, attributes
and marks. Markdown is only the exchange projection. A stored draft whose `formatVersion` is not 2
answers `validation` / `version_mismatch` and is never converted. Block types, limits and exchange
formats are in [Docs content format](/docs/developers/docs-format/). To create a new Doc section by
section, see [Create step by step](/docs/developers/step-by-step/).

### `document_read` and `document_apply`

`document_read` is read-only and accepts `artifactId`, optional `tabId`, `mode` (`outline` by default,
`nodes` or `markdown`), `section`, `nodeIds`, `range`, `offset`, `limit`, `includeGuards` (default `true`),
`includeAttrs` (default `true`). `outline` lists top-level blocks with `nodeId`, `type`, `level` for
headings, `ordinal`, `pointer`, `textPreview`, `childCount` and `guard`, paginated in pages of at most 50
and 65,536 bytes. `nodes` returns compact flat structural entries selected by `nodeIds` (each requested
subtree), a `section` (heading title or nodeId, up to the next heading of the same or higher level), a
half-open ordinal `range` or every node, with `attrs`, `text`/`marks`, `plainText`, parent and depth; each
`guard` is the subtree guard `document_apply` accepts. `offset` and `limit` page the selection; a
response that would exceed 50 entries or 65,536 bytes refuses with `too_large` and its `maxBytes` and
`observedBytes`. `mode: "markdown"` is the explicit Markdown projection `{ markdown, losses }` for the whole tab
or a section or top-level block range; losses are never hidden. Unknown ids answer `not_found` /
`node_not_found`; an unknown section answers `not_found` / `unknown_section` with the `headings` list.
Every reply carries `formatVersion: 2`, `schemaVersion: 1`, `seq`, `digest` and `versionState`.

```json title="document_read"
{
  "artifactId": "6f1c3f2e-8f4a-4a1d-9d0e-6b0f3a2c9d11",
  "tabId": "main",
  "mode": "nodes",
  "section": "Budget",
  "includeGuards": true
}
```

```json title="document_apply"
{
  "artifactId": "6f1c3f2e-8f4a-4a1d-9d0e-6b0f3a2c9d11",
  "baseSeq": 7,
  "idempotencyKey": "release-notes-doc2-1",
  "ops": [
    { "op": "set_attrs", "node": { "nodeId": "n_0123456789abcdef0123456789abcdef" }, "attrs": { "level": 2 } },
    {
      "op": "replace_markdown",
      "node": { "nodeId": "n_fedcba9876543210fedcba9876543210" },
      "markdown": "Updated **paragraph**."
    }
  ]
}
```

`document_apply` applies one atomic batch against `baseSeq` and `idempotencyKey`. `ops` accepts the
Doc operations on `nodeId` or `path` (`insert_nodes`, `move_node`, `copy_node`, `replace_node`,
`delete_node`, `set_attrs`, `replace_range`, `format_range`, `split_node`, `merge_nodes` and the table
row/column operations) and two Markdown operations: `insert_markdown` (`parent`, `index`, `markdown`)
and `replace_markdown` (`node`, `markdown`), which convert the snippet through the GFM adapter with
fresh `n_` ids and reject unsupported constructs atomically. Markdown images must use an
`artiflow-asset://<sha256>` locator or an asset resolver; conversion losses return in `losses`.
`set_attrs` is a partial update: omitted attributes are kept from the validated current node, `nodeId` is
preserved, and the complete attribute object is sent to the reducer with a fresh subtree guard. Any
stale guard answers `guard_mismatch`, a missing node `node_not_found`, a duplicate id
`duplicate_node_id`, a protected agent edit `block_protected`, and an empty Markdown snippet
`validation` / `markdown_empty`. `split_node` carries a delivered block's server-side provenance to the
resulting parts when both inherit its own text, while `merge_nodes` never widens public visibility: a
join whose parts have different visibility keeps the mixed block out of public generation. Every refusal
writes nothing; a stale `baseSeq` answers `concurrent_edit` with `currentSeq`. Repeating the same key
with the same payload answers `replayed: true` without advancing sequences; a different payload answers
`request_payload_mismatch`. The compact reply carries `tabs` with `tabId`, `seq` and `digest`,
`affectedTabIds`, `appliedOps`, `documentDigest`, `replayed` and `losses`. A caller that wants an
example of replacing prose or table cells reads the current nodes first and addresses them by
`nodeId`; `replace_markdown` accepts GFM and reports every construct it cannot represent in `losses`.
With an active generation session, `document_apply` requires `generation: { sessionId, nextIntent?, close? }`
and accepts `replace_markdown` or `replace_node` on distinct live pending reservation node ids, returning
`stored: true` plus `generation` with `completedReservationIds` and `remaining`.

### `document_create`

`document_create` creates a structured Doc from Markdown or another supported exchange format for whole-document imports. It takes `title` (1 to 200 characters) and optional `markdown`, `format` (`markdown`, `text`, `html` or `csv`) and `filename`; it carries no viewer `url` and defaults to `kind: "doc"`. New Docs written
progressively start with `artifact_generation_start` and are delivered through `document_apply`.

### `document_history`, `document_version_create` and `document_restore`

`document_history` lists automatic and named versions, published revisions and block protection
changes with actor and channel. Filters narrow by `kind` (`named`, `automatic` or `protection`), `tabId`,
`surface`, `authorKind`, `authorId`, `from`, `to` and `search`; `surface` is `web`, `mcp`, `plugin` or `api`, `authorKind` is `person` or `agent`, `limit` is 1 to 200, and `versionId` returns that version's tabs and states for copying. `document_version_create` takes `name` (1 to 120 characters) and saves a named version of every format 2 tab without
changing content or sequence. `document_restore` restores a named, automatic or published format 2
version at `document`, `tab`, `section`, `block` or `cell` scope as a new automatic version. It takes `versionId`, `scope` and optional `tabId`, `nodeId`, `expectedSeq` and `idempotencyKey`. It keeps
anchors on surviving content, never restores old permissions or expired block protections, preserves
compatible later edits outside the scope and replays the same `idempotencyKey` without writing again.
A protected agent edit refuses with `invalid_operation` / `block_protected`; there is no visual
comparison. Automatic Docs versions are retained per document up to
`ARTIFLOW_DOC_HISTORY_AUTOMATIC_LIMIT` (default `100`), newest first by creation time with version id
tie-breaking; named versions and automatic versions referenced by a kept version's
`restoredFromVersionId` are preserved, and pruned automatic versions answer `not_found` /
`version_not_found` without touching content, permissions, protections or published revisions.

Writes use the scopes of the authenticated credential (`artifacts:write` for writes and replays,
`artifacts:read` for reads and the write-side draft read), never client authorship, and run only through
a single writer per artifact that serializes changes, persists once and broadcasts the new
draft state to open authenticated web clients. When a deployment omits that transport,
`document_apply` and `document_restore` refuse with `unavailable` / `doc_write_transport_required`
and write nothing.

### `document_suggest`, `document_suggestions` and `document_decide`

A Doc suggestion stores guarded granular operations beside the draft without changing the text or its
sequence. The dashboard editor uses the same HTTP routes for Suggesting mode and grouped review.
`document_suggest` accepts `artifactId`, optional `tabId` (default `main`), optional `baseSeq`, `ops`
(1 to 50 Doc operations, each stored with subtree guards against the current draft; `restore_state`
is refused with `suggestion_operation_not_allowed` and unknown operations with `unknown_operation`),
and optional `intervention` (1 to 200 characters labeling one agent run). `document_suggestions` lists
suggestions filtered by `status` (`open`, `accepted`, `rejected` or `withdrawn`) and groups them by
`block`, `section`, `category`, `author` or `intervention`. `document_decide` accepts, rejects or
withdraws one suggestion or one whole group atomically; accepting applies the stored guarded
operations through the authorized room transport, returns `applied` and the decided entries, and
refuses a proposal whose target changed with `invalid_operation` / `suggestion_diverged` (or a stale
`asOf` with `concurrent_edit` / `stale_suggestion`).

```json title="document_suggest"
{
  "artifactId": "6f1c3f2e-8f4a-4a1d-9d0e-6b0f3a2c9d11",
  "tabId": "main",
  "baseSeq": 7,
  "intervention": "budget-review-1",
  "ops": [
    {
      "op": "replace_range",
      "target": { "nodeId": "n_00000000000000000000000000000002" },
      "start": 0,
      "end": 8,
      "content": [{ "type": "text", "text": "Revised " }]
    }
  ]
}
```

```json title="document_decide"
{
  "artifactId": "6f1c3f2e-8f4a-4a1d-9d0e-6b0f3a2c9d11",
  "tabId": "main",
  "groupBy": "intervention",
  "groupKey": "intervention:budget-review-1",
  "verdict": "accept",
  "idempotencyKey": "budget-review-accept-1",
  "expectedSeq": 7,
  "asOf": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
}
```

### `document_publish`, `document_export` and tabs

`document_publish` freezes the tab it names at once, whatever the operation count, so the viewer and a
public link serve the edits immediately; a draft with nothing pending answers `nothing_to_publish` /
`no_pending_operations`. `document_export` takes `{ artifactId, tabId?, format, selection? }`, where
`format` is `markdown`, `text`, `html`, `docx` or `pdf` and `selection` optionally names the draft
nodes to export, and returns the file base64 encoded with its name, mime type, byte count and sha256;
every format omits pending reservations, private comments and suggestions, and a render above the
artifact cap refuses with `too_large`.

One Doc can hold several tabs, each its own draft with its own sequence and published revision.
`document_tabs` lists them, `document_tab_create` opens an empty format 2 draft, `document_tab_rename`
renames one, `document_tab_reorder` takes every tab exactly once and rewrites positions, and
`document_tab_delete` deletes one tab with its draft and tab-scoped revisions. The `main` tab is fixed
(`main_tab_is_fixed`), a Doc never loses its last tab (`last_tab_is_fixed`), and a tab id that already
exists refuses with `tab_exists`. A tabId shape or membership error refuses with `unknown_tab`.

`document_suggestions` groups by `block`, `section`, `category`, `author` or `intervention`.

## Comment anchors on a Doc

Comment tools take a `doc` anchor,
`{ kind: "doc", tabId, nodeId, targetKind, start?, end?, line?, region?, quotedText }`, where
`targetKind` is `text`, `line`, `cell`, `image` or `block`. A malformed quote is refused with
`doc_quote_required`. Details are in [MCP tools for comments and notifications](/docs/developers/mcp-tools-comments/).
