---
title: HTTP API
description: >-
  Every supported /api/v1 route of an Artiflow instance: paths, scopes, request and response
  fields, status codes, and the error model.
quadrant: reference
reader: integrator
sidebar:
  order: 2
next:
  link: /docs/api/mcp-tools/
  label: MCP tool reference
---

Every Artiflow instance publishes a JSON HTTP API under `/api/v1` on its own origin. Requests
authenticate with an OAuth 2.1 bearer token; there is no static API key, and the API never reads a
dashboard cookie. Use it when an agent, script or CI job has to publish, read, edit or share an artifact
without an MCP client.

The dashboard also talks to `/api/*` (no `/v1`) with its own session cookie. Those routes are internal
to the browser app and are not part of this reference.

## Before the examples

Credentials are covered in [API authentication](/docs/api/authentication/): resource
discovery, client registration, PKCE, token lifetimes and the scope each operation needs. The examples
here assume a token carrying the scope named in the route table, plus two shell variables you set
yourself:

```sh
ARTIFLOW_ORIGIN="https://artifacts.example.com"   # your instance origin, no trailing slash
ARTIFLOW_TOKEN="..."                              # access token obtained by your OAuth client
```

## Quick path

1. Get an access token with `artifacts:write` ([API authentication](/docs/api/authentication/)).
2. `POST /api/v1/artifacts` with the document text.
3. `GET /api/v1/artifacts/{artifactId}` to confirm what was stored.

## Routes

Paths below are relative to `$ARTIFLOW_ORIGIN/api/v1`. `{artifactId}`, `{revisionId}`, `{commentId}`,
`{shareId}` and `{linkId}` are ids copied from a previous response. `HEAD` is accepted wherever `GET` is
and returns the same headers with an empty body.

| Method   | Path                                                     | Scope             | Success |
| -------- | -------------------------------------------------------- | ----------------- | ------- |
| `POST`   | `/artifacts`                                             | `artifacts:write` | `201`   |
| `GET`    | `/artifacts`                                             | `artifacts:read`  | `200`   |
| `GET`    | `/artifacts/shared`                                      | `artifacts:read`  | `200`   |
| `GET`    | `/artifacts/{artifactId}`                                | `artifacts:read`  | `200`   |
| `GET`    | `/artifacts/{artifactId}/bytes`                          | `artifacts:read`  | `200`   |
| `DELETE` | `/artifacts/{artifactId}`                                | `artifacts:write` | `200`   |
| `GET`    | `/artifacts/{artifactId}/document`                       | `artifacts:read`  | `200`   |
| `PUT`    | `/artifacts/{artifactId}/document`                       | `artifacts:write` | `200`   |
| `PUT`    | `/artifacts/{artifactId}`                                | `artifacts:write` | `200`   |
| `GET`    | `/artifacts/{artifactId}/revisions`                      | `artifacts:read`  | `200`   |
| `POST`   | `/artifacts/{artifactId}/revisions/{revisionId}/restore` | `artifacts:write` | `200`   |
| `GET`    | `/artifacts/{artifactId}/scene/outline`                  | `artifacts:read`  | `200`   |
| `GET`    | `/artifacts/{artifactId}/scene/read`                     | `artifacts:read`  | `200`   |
| `POST`   | `/artifacts/{artifactId}/scene/apply`                    | `artifacts:write` | `200`   |
| `GET`    | `/artifacts/{artifactId}/comments`                       | `artifacts:read`  | `200`   |
| `POST`   | `/artifacts/{artifactId}/comments`                       | `comments:write`  | `201`   |
| `POST`   | `/artifacts/{artifactId}/comments/{commentId}/resolve`   | `comments:write`  | `200`   |
| `POST`   | `/artifacts/{artifactId}/comments/{commentId}/unresolve` | `comments:write`  | `200`   |
| `DELETE` | `/artifacts/{artifactId}/comments/{commentId}`           | `comments:write`  | `200`   |
| `GET`    | `/artifacts/{artifactId}/shares`                         | `shares:manage`   | `200`   |
| `POST`   | `/artifacts/{artifactId}/shares`                         | `shares:manage`   | `201`   |
| `DELETE` | `/artifacts/{artifactId}/shares/{shareId}`               | `shares:manage`   | `200`   |
| `GET`    | `/artifacts/{artifactId}/links`                          | `shares:manage`   | `200`   |
| `POST`   | `/artifacts/{artifactId}/links`                          | `shares:manage`   | `201`   |
| `POST`   | `/artifacts/{artifactId}/links/{linkId}/rotate`          | `shares:manage`   | `201`   |
| `DELETE` | `/artifacts/{artifactId}/links/{linkId}`                 | `shares:manage`   | `200`   |

Any other method or path under `/api/v1` is `405 {"error":"method_not_allowed"}`, decided before the
credential is even checked. This table is the whole public API: no upload, publish, search, folder,
account or admin route exists here.

## Create an artifact

Creation is API- and MCP-only; the dashboard has no create form. Send the document text directly and
the server hashes and stores the bytes.

```sh
curl -sS -X POST "$ARTIFLOW_ORIGIN/api/v1/artifacts" \
  -H "Authorization: Bearer $ARTIFLOW_TOKEN" \
  -H "Content-Type: application/json" \
  --data-binary @- <<'JSON'
{
  "kind": "html",
  "title": "Release checklist",
  "text": "<!doctype html><html><body style='font-family:sans-serif'><h1>Release checklist</h1><p>Ship it.</p></body></html>"
}
JSON
```

```json
{
  "artifactId": "3f0f0b1e-2b6b-4a5e-9b7b-6a1c2d3e4f50",
  "revisionId": "8c2d4a10-9e3f-4b6a-8f1d-2c3b4a596877",
  "revisionNumber": 1,
  "sizeBytes": 132,
  "observedSizeBytes": 132,
  "sha256": "0b1e...c9a"
}
```

| Field   | Required | Rules                                                                  |
| ------- | -------- | ---------------------------------------------------------------------- |
| `text`  | yes      | Non-empty UTF-8 text, up to 16 MiB (16,777,216 bytes) in this one call |
| `kind`  | no       | `html` (default), `markdown`, `canvas`, or `deck`                      |
| `title` | no       | 1–200 characters                                                       |

This route takes the whole document in one request, so its cap is the artifact cap, not the 1 MiB
single-call cap of the MCP `artifact_write` tool. Larger than the cap, or a declared `Content-Length`
above it, is `413 {"error":"too_large","maxBytes":16777216}`.

Refusals specific to this route:

| Status | Code                      | Cause                                                    |
| ------ | ------------------------- | -------------------------------------------------------- |
| `400`  | `invalid_request`         | Body is not JSON or does not match the schema            |
| `400`  | `text_required`           | `text` is present but encodes to zero bytes              |
| `400`  | `not_valid_utf8_markdown` | `kind: "markdown"` with bytes that are not valid UTF-8   |
| `413`  | `too_large`               | `text` (or the declared length) exceeds the artifact cap |
| `500`  | `error`, `storage`        | The revision could not be persisted                      |

## List and read

`GET /artifacts` returns the artifacts **you own**:

```json
{
  "artifacts": [
    {
      "id": "3f0f0b1e-2b6b-4a5e-9b7b-6a1c2d3e4f50",
      "title": "Release checklist",
      "kind": "html",
      "createdAt": "2025-02-04T09:12:44.001Z",
      "updatedAt": "2025-02-04T09:12:44.001Z",
      "observedSizeBytes": 132,
      "revisionCount": 1,
      "currentRevisionId": "8c2d4a10-9e3f-4b6a-8f1d-2c3b4a596877",
      "sha256": "0b1e...c9a"
    }
  ]
}
```

Newest first, at most 100 rows, no pagination parameters. `title` and `observedSizeBytes` are `null`
until an artifact has one, and `kind` reads `unknown` for a stored value that is not one of the declared
kinds (`html`, `markdown`, `canvas`, `deck`).

`GET /artifacts/shared` lists what other accounts invited you to, at most 200 rows, each row adding
`sharedBy: {"email": "owner@example.com"}`.

`GET /artifacts/{artifactId}` returns one artifact you own:

```json
{
  "id": "3f0f0b1e-2b6b-4a5e-9b7b-6a1c2d3e4f50",
  "title": "Release checklist",
  "createdAt": "2025-02-04T09:12:44.001Z",
  "updatedAt": "2025-02-04T09:12:44.001Z",
  "observedSizeBytes": 132,
  "revision": {
    "id": "8c2d4a10-9e3f-4b6a-8f1d-2c3b4a596877",
    "revisionNumber": 1,
    "sha256": "0b1e...c9a",
    "sizeBytes": 132
  },
  "canEdit": true,
  "capabilities": { "share": true, "delete": true }
}
```

`revision` is `null` when the artifact has no current revision.

`canEdit` answers whether this account may write the artifact: `true` for the owner and for a grant
carrying the `editor` role, `false` for a `reader` or a `commenter`. It is `false` when the account holds
no grant on the artifact at all, which is also when the detail answers `404 not_found`.

`capabilities` answers, for the account reading this artifact, which management actions the server will
accept: `share` and `delete` are `true` for the owner and `false` for an account the artifact was shared
with, and `delete` stays `false` where the server was built without the delete route. A client reads them
here instead of inferring them from a listing, which shows at most the last 100 artifacts you own. The
detail answers for the owner and for every granted account, exactly like the artifact's bytes.

### Published canvas (dashboard route)

`GET /api/artifacts/{artifactId}/published` returns the **published** version of a `canvas` or `deck`:
the scene of its current revision, every artboard's HTML inline, and the access the caller holds. It is
what the dashboard shows a reader who opens `/canvas/{artifactId}`; an editor keeps working on the draft
through `/api/artifacts/{artifactId}/scene`. Read access is enough: the owner, an editor and a reader
share all get `200`. The route takes the dashboard session cookie, or a bearer token that carries
`artifacts:read`.

```json
{
  "kind": "canvas",
  "artifactId": "3f0f0b1e-2b6b-4a5e-9b7b-6a1c2d3e4f50",
  "revisionId": "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d",
  "revisionNumber": 4,
  "access": "view",
  "scene": { "formatVersion": 2, "frames": ["…"] }
}
```

`kind` is `canvas` for a deck too: both are scenes. `access` is `edit`, `comment` or `view`. `?revision={revisionId}` reads an earlier revision of the same
artifact instead of the current one. The response carries `Cache-Control: no-store`.

| Status | Code                   | Cause                                                                    |
| ------ | ---------------------- | ------------------------------------------------------------------------ |
| `401`  | `unauthorized`         | No session, or the bearer token does not name an account                 |
| `401`  | `insufficient_scope`   | The bearer token lacks `artifacts:read`                                  |
| `404`  | `not_found`            | The artifact is unknown or not shared with you, or `revision` is unknown |
| `409`  | `wrong_kind`           | The artifact is not a `canvas` or `deck`                                 |
| `409`  | `no_current_revision`  | The artifact has never been published                                    |
| `500`  | `artifact_unavailable` | The stored revision could not be read or parsed                          |

`GET /api/share/{token}/published` is the same read for a public link, with no account. It serves the
revision the link is pinned to, or the current one, and always reports `access: "view"`. Besides
`no-store` it sends `X-Robots-Tag: noindex` and `X-Content-Type-Options: nosniff`. An unknown, revoked
or malformed token answers `404 {"error":"not_found"}`.

## Raw bytes

`GET /artifacts/{artifactId}/bytes` returns the artifact's bytes, base64-encoded, after the storage
adapter has re-verified them against the revision's `sha256`. The request sends the same headers as
the create example above, with `GET` on the bytes path:

```json
{
  "artifactId": "3f0f0b1e-2b6b-4a5e-9b7b-6a1c2d3e4f50",
  "revisionId": "8c2d4a10-9e3f-4b6a-8f1d-2c3b4a596877",
  "revisionNumber": 1,
  "kind": "html",
  "sha256": "0b1e...c9a",
  "sizeBytes": 132,
  "contentBase64": "<base64 of the artifact bytes>"
}
```

## Byte update

`PUT /artifacts/{artifactId}` is the byte update for `html`, `canvas` and `deck`: the API-client
pair of the MCP `artifact_write` compare-and-set write. The bytes arrive complete in one JSON
call, the server hashes them itself, and a new revision is appended only when the current pointer
still matches `expectedRevisionId` — a stale value is a typed refusal, never a silent overwrite.
Send the same headers as the create example above with `PUT`, and this body:

```json
{
  "expectedRevisionId": "8c2d4a10-9e3f-4b6a-8f1d-2c3b4a596877",
  "kind": "html",
  "text": "<!doctype html><html><body><h1>Release checklist</h1></body></html>"
}
```

| Field                | Required | Rules                                                                             |
| -------------------- | -------- | --------------------------------------------------------------------------------- |
| `expectedRevisionId` | yes      | The current revision id; a stale value is a refusal, not an overwrite             |
| `text`               | yes      | Non-empty UTF-8 text, up to the 16 MiB artifact cap                               |
| `kind`               | yes      | `html`, `canvas` or `deck` — the artifact's own kind; `markdown` uses `/document` |
| `title`              | no       | 1–200 characters                                                                  |

The answer is the create response shape (`artifactId`, `revisionId`, `revisionNumber`, `sizeBytes`,
`observedSizeBytes`, `sha256`). Its cap is the artifact cap, not the 1 MiB single-call cap of MCP
`artifact_write`.

| Status | Code                            | Cause                                                                              |
| ------ | ------------------------------- | ---------------------------------------------------------------------------------- |
| `400`  | `expected_revision_id_required` | `expectedRevisionId` missing or empty                                              |
| `400`  | `invalid_request`               | Body is not JSON or does not match the schema                                      |
| `404`  | `not_found`, `gone`             | Unknown, foreign or already deleted artifact                                       |
| `409`  | `wrong_kind`                    | The artifact is not `html`, `canvas` or `deck`, or the body names a different kind |
| `409`  | `concurrent_commit`             | `expectedRevisionId` is stale; the body carries `currentRevisionId`                |
| `413`  | `too_large`                     | The text (or the declared length) exceeds the artifact cap                         |

## Markdown source, revisions and restore

`GET /artifacts/{artifactId}/document` returns the editable source of a `markdown` artifact for its
owner **or** for an account it was shared with:

```json
{
  "artifactId": "3f0f0b1e-2b6b-4a5e-9b7b-6a1c2d3e4f50",
  "title": "Runbook",
  "kind": "markdown",
  "revisionId": "8c2d4a10-9e3f-4b6a-8f1d-2c3b4a596877",
  "revisionNumber": 3,
  "text": "# Runbook\n\nStep one.\n"
}
```

`PUT /artifacts/{artifactId}/document` saves the whole document. It is editor-only (the owner, or a
grant with the `editor` role) and requires the revision you started from, so a stale save never
overwrites newer work:

```sh
curl -sS -X PUT "$ARTIFLOW_ORIGIN/api/v1/artifacts/$ARTIFLOW_ARTIFACT_ID/document" \
  -H "Authorization: Bearer $ARTIFLOW_TOKEN" \
  -H "Content-Type: application/json" \
  --data-binary @- <<'JSON'
{
  "expectedRevisionId": "8c2d4a10-9e3f-4b6a-8f1d-2c3b4a596877",
  "text": "# Runbook\n\nStep one.\nStep two.\n"
}
JSON
```

```json
{
  "artifactId": "3f0f0b1e-2b6b-4a5e-9b7b-6a1c2d3e4f50",
  "revisionId": "aa71f0c4-5b2e-4b0f-9d6f-77e0d1c2b3a4",
  "revisionNumber": 4,
  "sizeBytes": 34,
  "sha256": "5d2c...a710"
}
```

| Status | Code                            | Cause                                                                     |
| ------ | ------------------------------- | ------------------------------------------------------------------------- |
| `400`  | `text_required`                 | `text` missing or empty                                                   |
| `400`  | `expected_revision_id_required` | `expectedRevisionId` missing or empty                                     |
| `403`  | `forbidden`                     | The caller can read but not edit the artifact                             |
| `409`  | `concurrent_edit`               | `expectedRevisionId` is not current; the body carries `currentRevisionId` |
| `409`  | `wrong_kind`                    | The artifact is not `markdown`                                            |
| `409`  | `no_current_revision`           | The artifact has no current revision to base a save on                    |
| `413`  | `too_large`                     | The document exceeds the artifact cap                                     |

`GET /artifacts/{artifactId}/revisions` returns history, newest first, at most 200 rows:
`{"revisions":[{"id":"…","revisionNumber":4,"sizeBytes":34,"createdAt":"…"}]}`.

`POST /artifacts/{artifactId}/revisions/{revisionId}/restore` appends the bytes of an old revision as a
**new** revision under the same rule: body `{"expectedRevisionId":"…"}`, answer
`{"artifactId":"…","revisionId":"…","revisionNumber":5,"restoredFrom":"…","sha256":"…"}`. A restore is
undoable for the same reason, and an old revision id that is not this artifact's answers
`404 revision_not_found`.

### Rename (dashboard route)

Renaming is not one of the `/api/v1` paths above. The dashboard calls
`PATCH /api/artifacts/{artifactId}/metadata` with `{"title":"…"}`, authenticated by the session cookie
and nothing else: the route has no bearer path. Like every cookie mutation it needs the exact `Origin`
and a JSON content type, checked before the session; it is mounted only when the process knows its
public origin, which is what the guard compares against.

```json
{
  "artifactId": "3f0f0b1e-2b6b-4a5e-9b7b-6a1c2d3e4f50",
  "title": "Runbook 2026",
  "currentRevisionId": "8c2d4a10-9e3f-4b6a-8f1d-2c3b4a596877",
  "revisionCount": 4
}
```

| Status | Code                         | Cause                                                |
| ------ | ---------------------------- | ---------------------------------------------------- |
| `400`  | `title_required`             | `title` is missing, not a string, or only whitespace |
| `400`  | `title_too_long`             | More than 200 characters                             |
| `403`  | `origin_not_allowed`         | `Origin` is not the instance origin                  |
| `404`  | `not_found`                  | Unknown, foreign or already deleted artifact         |
| `413`  | `too_large`                  | The body exceeds 64 KB                               |
| `415`  | `json_content_type_required` | The content type is not JSON                         |

Only the title and its timestamp change, so no revision is created and the answer reports the pointer
and count it did not touch: public links and comment threads keep working through a rename. `404`
covers "not yours" and "deleted" as well as "unknown" on purpose, so the answer never confirms that an
id exists on another account.

### Suggestions and the document view (dashboard route)

An edit suggestion is a proposed block edit an agent or a person leaves for the owner to decide. The
dashboard reads and decides them over three cookie routes; there is no bearer path for them and the
MCP tools `document_suggestions`, `document_decide` and `document_read` cover the agent side.

`GET /api/artifacts/{artifactId}/suggestions` lists every suggestion of the artifact in creation order,
for the owner **or** for an account it was shared with. `?status=` narrows it to `open`, `accepted`,
`rejected` or `withdrawn`, and `?tabId=` to one tab of the document, `main` when it is omitted.

```json
{
  "artifactId": "3f0f0b1e-2b6b-4a5e-9b7b-6a1c2d3e4f50",
  "suggestions": [
    {
      "id": "sg_4kf9d2m1x0qp7v3c5b8n6tza",
      "status": "open",
      "authorKind": "agent",
      "authorId": "agent-7c1",
      "createdAt": "2026-02-01T10:00:00.000Z",
      "asOf": "dd6c0b7ec3636ce36215fa26edd5465e70056658c15fc89531f6042ab8221242",
      "blocks": [
        {
          "blockId": "b_60307d78",
          "op": {
            "op": "replace_block",
            "blockId": "b_60307d78",
            "markdown": "Step two, rewritten.",
            "ifHash": "987bc8a4579b3738"
          }
        }
      ]
    }
  ]
}
```

`asOf` is the suggestion's own basis digest: send it back as `asOf` to decide exactly the version you
read. `blocks[].op` is the block operation the suggestion carries, with the same `ifHash` guard a
direct edit needs.

`POST /api/artifacts/{artifactId}/suggestions/{suggestionId}/decide` takes
`{"verdict":"accept"|"reject"|"withdraw","asOf":"…","tabId":"…"}` and is **editor-only**.
`tabId` defaults to `main` and has to be the tab the suggestion was made on, so a suggestion of another
tab answers `404 unknown_tab`. `accept` applies the
suggestion's operations to the draft, `reject` and `withdraw` only close it, and the answer carries the
decided suggestion plus `applied`: the resulting `seq`, the changed `blocks`, the `deletedBlocks` and
the `notices` an ordinary write reports. `applied` is `null` for a reject or a withdraw.

```json
{
  "artifactId": "3f0f0b1e-2b6b-4a5e-9b7b-6a1c2d3e4f50",
  "suggestion": { "id": "sg_4kf9d2m1x0qp7v3c5b8n6tza", "status": "accepted", "…": "…" },
  "applied": {
    "seq": 4,
    "blocks": [{ "id": "b_60307d78", "line": 3, "endLine": 3, "hash": "1f0a…", "rev": 4 }],
    "deletedBlocks": [],
    "notices": []
  }
}
```

| Status | Code                         | Cause                                                                                             |
| ------ | ---------------------------- | ------------------------------------------------------------------------------------------------- |
| `400`  | `verdict_invalid`            | `verdict` is not `accept`, `reject` or `withdraw`                                                 |
| `400`  | `tab_id_invalid`             | `tabId` is not a tab id shape                                                                     |
| `400`  | `as_of_invalid`              | `asOf` is present but not a string                                                                |
| `403`  | `forbidden`                  | The caller can read but not edit the artifact                                                     |
| `403`  | `origin_not_allowed`         | `Origin` is not the instance origin                                                               |
| `404`  | `unknown_tab`                | `tabId` names a tab the document does not hold                                                    |
| `404`  | `suggestion_not_found`       | Unknown suggestion, or one belonging to another artifact                                          |
| `409`  | `stale_suggestion`           | `asOf` is not this suggestion's current basis                                                     |
| `409`  | `suggestion_is_not_open`     | The suggestion was already accepted, rejected or withdrawn                                        |
| `409`  | `stale_block`                | An accepted operation's block changed; the body carries `blockId`, `currentHash` and `currentRev` |
| `415`  | `json_content_type_required` | The content type is not JSON                                                                      |

`GET /api/artifacts/{artifactId}/document-view` is the projection the editor decorates: one entry per
live block with its stable id, kind, line range, hash, rev, the block `text` cut from the current draft,
`intent` for a pending skeleton, and the open `suggestion` that targets it. It is read access, it
carries the text of each block and never the whole document, and it mints the block index of a document
that does not have one yet. `?tabId=` picks the tab it projects, `main` when it is omitted.

```json
{
  "artifactId": "3f0f0b1e-2b6b-4a5e-9b7b-6a1c2d3e4f50",
  "seq": 3,
  "kind": "markdown",
  "blocks": [
    {
      "id": "b_60307d78",
      "kind": "pending",
      "line": 3,
      "endLine": 3,
      "hash": "987bc8a4579b3738",
      "rev": 3,
      "text": "> [!pending] Fill this in",
      "intent": "Fill this in"
    },
    {
      "id": "b_91c4aa02",
      "kind": "paragraph",
      "line": 5,
      "endLine": 5,
      "hash": "2c7d…",
      "rev": 3,
      "text": "Step two.",
      "suggestion": { "id": "sg_4kf9d2m1x0qp7v3c5b8n6tza", "op": "replace_block", "markdown": "Step two, rewritten." }
    }
  ]
}
```

A block targeted by more than one open suggestion carries the first one; `op` is read off the
suggestion's operation, `markdown` is present only when that operation proposes text, and `placement`
says whether an `insert_blocks` proposal goes before or after the block it names. `text` is the block
content for its own `line`..`endLine` range, cut at 2,000 characters and marked `"truncated": true`
when it was cut, so the editor can paint the proposal next to the current text without reading the
document. A deleted block and a decided suggestion are never projected, so the view answers the
decorated document only. `409 wrong_kind` says the artifact is not a text document, and
`500 artifact_unavailable` says its text could not be read, which is refused rather than answered with
empty blocks.

### Tabs (dashboard route)

A Markdown artifact can hold several **tabs**, each with its own draft, sequence and published
revision. Every document route above takes the tab it addresses: `GET /api/artifacts/{id}/document`,
`PUT /api/artifacts/{id}/document`, `GET /api/artifacts/{id}/document-view` and
`GET /api/artifacts/{id}/suggestions` read `?tabId=`, and the decide body carries `tabId`. Omitting it
addresses `main`, the tab every document starts with. These five cookie routes manage the others:

| Method   | Path                                       | Body                                    | Success |
| -------- | ------------------------------------------ | --------------------------------------- | ------- |
| `GET`    | `/api/artifacts/{artifactId}/tabs`         | —                                       | `200`   |
| `POST`   | `/api/artifacts/{artifactId}/tabs`         | `{"tabId":"…","name":"…","position":2}` | `201`   |
| `PATCH`  | `/api/artifacts/{artifactId}/tabs/{tabId}` | `{"name":"…"}`                          | `200`   |
| `PUT`    | `/api/artifacts/{artifactId}/tabs/order`   | `{"tabIds":["main","…"]}`               | `200`   |
| `DELETE` | `/api/artifacts/{artifactId}/tabs/{tabId}` | —                                       | `200`   |

`GET` answers every tab in position order and is read access, like the document view:

```json
{
  "artifactId": "3f0f0b1e-2b6b-4a5e-9b7b-6a1c2d3e4f50",
  "tabs": [
    {
      "tabId": "main",
      "name": "Overview",
      "position": 0,
      "publishedSeq": 9,
      "currentRevisionId": "8c2d4a10-9e3f-4b6a-8f1d-2c3b4a596877"
    },
    {
      "tabId": "getting-started",
      "name": "Getting started",
      "position": 1,
      "publishedSeq": 0,
      "currentRevisionId": null
    }
  ]
}
```

`POST` answers `{"artifactId":"…","tab":{…}}` and opens the tab with an empty draft, sequence 0 and no
published revision; `PATCH` answers the same shape with the new name; `PUT` answers the whole list in the
order it was given; `DELETE` answers `{"artifactId":"…","tabId":"…"}` and drops the tab with its draft,
its pending operations and the revisions only that tab published. All four are **editor-only** and, like
every cookie mutation, need the exact `Origin` and a JSON content type.

| Status | Code                         | Cause                                                         |
| ------ | ---------------------------- | ------------------------------------------------------------- |
| `400`  | `tab_id_invalid`             | The tab id is not 1–32 lowercase letters, digits, `-` or `_`  |
| `400`  | `tab_name_invalid`           | The name trims to nothing or is longer than 120 characters    |
| `400`  | `tab_list_mismatch`          | `tabIds` does not name every tab of the document exactly once |
| `403`  | `forbidden`                  | The caller can read but not edit the artifact                 |
| `404`  | `unknown_tab`                | The tab id names a tab the document does not hold             |
| `409`  | `tab_exists`                 | The tab id is already taken on this document                  |
| `409`  | `main_tab_is_fixed`          | The `main` tab cannot be deleted                              |
| `409`  | `last_tab_is_fixed`          | The document would be left without a tab                      |
| `409`  | `wrong_kind`                 | The artifact is not `markdown`                                |
| `415`  | `json_content_type_required` | The content type is not JSON                                  |

### Export (dashboard route)

`GET /api/artifacts/{artifactId}/export` hands the document back as a downloadable file. It renders
with the same code the MCP `document_export` tool uses, so a download and an agent export of the same
text produce the same bytes. `format` is required and accepts `markdown`, `text`, `html`, `docx` or
`pdf`; `tabId` is optional and defaults to `main`. Read access is enough: the owner, an editor and a
reader share can all export.

| Format     | `Content-Type`                                                            | Extension |
| ---------- | ------------------------------------------------------------------------- | --------- |
| `markdown` | `text/markdown; charset=utf-8`                                            | `.md`     |
| `text`     | `text/plain; charset=utf-8`                                               | `.txt`    |
| `html`     | `text/html; charset=utf-8`                                                | `.html`   |
| `docx`     | `application/vnd.openxmlformats-officedocument.wordprocessingml.document` | `.docx`   |
| `pdf`      | `application/pdf`                                                         | `.pdf`    |

The response body is the file itself, not JSON. Three headers describe it:

- `Content-Type` is the format's mime type from the table.
- `Content-Disposition: attachment; filename="<stem>.<ext>"; filename*=UTF-8''<encoded>` names the
  download after the artifact title, lowercased and reduced to letters, digits and single hyphens,
  falling back to `document` when nothing survives; `filename*` carries the exact title.
- `Cache-Control: no-store` keeps every download out of a shared cache, because the export follows the
  document as it changes.

The text is the addressed tab's current draft, or its published revision when the tab has no draft,
which is what the document view shows. Pending skeleton blocks are omitted from every format, exactly as
`document_export` omits them: an unresolved skeleton is a placeholder, not document content.

```sh
curl -sS -b cookies.txt -o notes.docx \
  "$DASHBOARD_ORIGIN/api/artifacts/3f0f0b1e-2b6b-4a5e-9b7b-6a1c2d3e4f50/export?format=docx&tabId=main"
```

| Status | Code                   | Cause                                                        |
| ------ | ---------------------- | ------------------------------------------------------------ |
| `400`  | `unknown_format`       | `format` is missing or not one of the five listed formats    |
| `400`  | `tab_id_invalid`       | The tab id is not 1–32 lowercase letters, digits, `-` or `_` |
| `403`  | `forbidden`            | The caller can see the artifact but holds no read share      |
| `404`  | `not_found`            | The artifact id is not a readable artifact                   |
| `404`  | `unknown_tab`          | The tab id names a tab the document does not hold            |
| `409`  | `wrong_kind`           | The artifact is not `markdown`                               |
| `409`  | `no_current_revision`  | Neither the draft nor the tab revision could be resolved     |
| `500`  | `artifact_unavailable` | The stored revision or the tab list could not be read        |

## Comments

A comment is a generic entity whose anchor is discriminated by `kind`. Markdown accepts
`text-range` and `block` anchors, `html` accepts `element` and `page-point`, and `canvas` accepts
`board-point`, `artboard-point` and `interior-point`.
An anchor that does not belong to the artifact's kind is refused with `400 unsupported_anchor_kind`.
A scene anchor is resolved against the current scene before it is stored, so a node the scene does not
hold is `400 unknown_node`; a thread whose node is gone is listed with `orphaned: true`. A root comment always carries an
anchor, a reply never does: a root without one is `400 root_requires_anchor` and a reply that sends
one is `400 reply_has_no_anchor`.

| Kind             | Shape                                                                                                                                                                               | Document |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| `text-range`     | `{startLine, startCol, endLine, endCol, quotedText}` — 1-indexed, end-exclusive, over the Markdown source                                                                           | Markdown |
| `block`          | `{blockId, offset, quotedText}` — `offset` is 0-indexed UTF-16 inside that block's own content                                                                                      | Markdown |
| `element`        | `{selector, point:{x,y} in 0–1, textHint (≤120 chars), viewportWidth}`                                                                                                              | HTML     |
| `page-point`     | `{x in 0–1, y in pixels, viewportWidth}`                                                                                                                                            | HTML     |
| `board-point`    | `{boardId (frame), nodeId, x, y}` — x and y are fractions of the node's own box                                                                                                     | Canvas   |
| `slide-point`    | `{slideId, nodeId, x, y}` — same rules as `board-point`                                                                                                                             | Deck     |
| `artboard-point` | `{boardId (frame), revisionId, selector, textHint, x, y in 0–1, viewportWidth}` — a change request inside a live artboard, resolved against the frame's pinned source revision      | Canvas   |
| `interior-point` | `{frameId, nodeId, tag, digest, point:{x,y} in 0–1}` — a thread on an element inside a live artboard; `tag` is the element tag, `digest` its content and `point` a ratio of its box | Canvas   |

An `artboard-point` is how the Design viewer turns a selection inside a live artboard into a request
for the agent. It is accepted only when the frame holds that artboard at exactly that source
revision (`400 unknown_frame`, `400 unknown_source`, `400 revision_mismatch`) and when the caller can
read the source artifact (`403 source_unavailable`); the route never reads the source bytes. The
request reference is built by `packages/domain/src/design-request.ts` and separates the selection,
the person's request and the artifact content.

A `block` anchor names a stable document block by id, so it survives edits that move the block. It is
resolved against the current draft before it is stored: a block the draft does not hold, or a quote
that is not at `offset`, is `400 unknown_block`. Listing resolves a block anchor to `startLine`,
`startCol`, `endLine` and `endCol` alongside its own fields, and reports `orphaned: true` when the
block is gone or its quote moved. A `text-range` anchor whose quote falls inside exactly one live
block is rewritten as a `block` anchor on the next save; an ambiguous or missing quote stays a
`text-range`.

An `interior-point` names the frame, the element path, its tag, its content digest and a point inside
its box. Several threads can sit on the same element at different points. The tag is the minimum
identity next to the digest: a unique digest elsewhere is a move; the same tag on the route with another
digest is a content change that keeps the pin with the "element changed" notice; a different tag on the
route, or no node, with the digest nowhere is a disappearance that resolves the thread automatically
once a confirmed, complete snapshot of the artboard is read. Moving or resizing the element keeps the
thread with no notice.

`GET /artifacts/{artifactId}/comments` returns threads for anyone who can read the artifact. The
author is an entity: `{ id, name, image }`, never an email of another participant.

```json
{
  "canComment": true,
  "comments": [
    {
      "id": "0f2b1c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
      "authorId": "user_owner",
      "author": { "id": "user_owner", "name": "Owner", "image": null },
      "anchor": {
        "kind": "text-range",
        "startLine": 3,
        "startCol": 1,
        "endLine": 3,
        "endCol": 9,
        "quotedText": "Step one."
      },
      "body": "Is this still accurate?",
      "resolvedAt": null,
      "createdAt": "2025-02-04T10:01:00.000Z",
      "canDelete": true,
      "replies": []
    }
  ]
}
```

`POST /artifacts/{artifactId}/comments` accepts
`{"anchor":{"kind":"text-range","startLine":3,"startCol":1,"endLine":3,"endCol":9,"quotedText":"Step one."},"body":"…","expectedRevisionId":"8c2d4a10-9e3f-4b6a-8f1d-2c3b4a596877"}`
for a root, and `{"body":"…","parentId":"…"}` for a reply, answering `201 {"id":"…"}`.

A root must name the revision it was written against: the `revisionId` the viewer page it was written
from was served with, or the one the editor was last saved against. The value has to be the current
revision at insert time, so a comment written against a page that has since been republished is
refused instead of being anchored to text the writer never saw. Replies carry no revision of their own.
`parentId` may only name a root comment: replying to a reply is `400 nested_reply`. `text-range` quotes
are verified against the current revision; `element` and `page-point` anchors are validated for shape
only and evaluated in the client, so they never report staleness from the server.

| Status | Code                                          | Cause                                                                  |
| ------ | --------------------------------------------- | ---------------------------------------------------------------------- |
| `400`  | `body_required`                               | Empty comment body                                                     |
| `400`  | `invalid_anchor`, `anchor_mismatch`           | The anchor is malformed, selects no text, or its quote is not the text |
| `400`  | `unsupported_anchor_kind`                     | The anchor kind does not belong to the artifact's kind                 |
| `400`  | `root_requires_anchor`, `reply_has_no_anchor` | A root omitted its anchor, or a reply sent one                         |
| `400`  | `expected_revision_required`                  | A root omitted `expectedRevisionId` or sent a blank one                |
| `400`  | `nested_reply`                                | `parentId` names a reply                                               |
| `403`  | `forbidden`                                   | The caller cannot comment on this artifact                             |
| `404`  | `comment_not_found`                           | `parentId` is not a comment on this artifact                           |
| `409`  | `no_current_revision`                         | Nothing to anchor against                                              |
| `409`  | `revision_conflict`                           | `expectedRevisionId` is not the current revision; nothing is inserted  |
| `413`  | `too_large`                                   | `body` over 4000 characters or `quotedText` over 2000                  |

Readers keep read access: they list threads but get `403 forbidden` on every write. A comment root
stores the revision it named, which had to be the current one at insert time, and resolving records who
did it.

`POST /artifacts/{artifactId}/comments/{commentId}/resolve` and `…/unresolve` answer `200 {"id":"…"}`;
only a root comment can be resolved (`400 root_required` otherwise). `DELETE
/artifacts/{artifactId}/comments/{commentId}` answers `200 {"id":"…"}` for the artifact owner or the
comment's author (`403 forbidden` for anyone else) and drops a root's replies with it.

### Comments on a public link

A public link carries a `showComments` option, off by default. The owner toggles it with
`PATCH /artifacts/{artifactId}/links/{linkId}` and `{"showComments":true}`; every other caller is
`404`. When the option is on, `GET /share/{token}/comments` serves the threads of an `html` or `markdown`
link read-only, with `canDelete: false`, no private data and no email addresses. When it is off that
path is `404`. A `canvas` or `deck` link answers `404 {"error":"not_found"}` whatever the option
says: a scene mounts no comment surface — no host, no config, no bundle, and no pin on a public link —
and the refusal is byte for byte the answer an unknown token gets, so the path never tells a caller
which link it is. The path is `GET` only; there is no public write route, and no other public path
exposes comments.

## Invitations and public links

`GET /artifacts/{artifactId}/shares` lists invitations, oldest first, at most 200 rows, with
`{"id":"…","sharedWith":{"email":"…"},"createdAt":"…"}` per row and the recipient's user id in
`sharedWithUserId`.

`POST /artifacts/{artifactId}/shares` with `{"email":"teammate@example.com"}` invites an **existing
account** and answers `201 {"id":"…","sharedWith":{"email":"…"},"createdAt":"…"}`.

| Status | Code                  | Cause                                                |
| ------ | --------------------- | ---------------------------------------------------- |
| `400`  | `invalid_email`       | The address is not a plausible email                 |
| `400`  | `invalid_recipient`   | The address belongs to the owner                     |
| `404`  | `recipient_not_found` | No account with that address exists on this instance |
| `404`  | `not_found`           | The artifact is not yours                            |
| `409`  | `already_shared`      | That account already has access                      |

Invitations grant **read** access; this API has no role parameter. `DELETE
/artifacts/{artifactId}/shares/{shareId}` answers `200 {"ok":true}` and the account loses access at
once.

A public link is one URL that anyone can open without an account. Management is owner-only:

```sh
curl -sS -X POST "$ARTIFLOW_ORIGIN/api/v1/artifacts/$ARTIFLOW_ARTIFACT_ID/links" \
  -H "Authorization: Bearer $ARTIFLOW_TOKEN"
```

```json
{
  "id": "6b1f2a3c-4d5e-4f60-8a71-92b3c4d5e6f7",
  "url": "https://artifacts.example.com/share/rT9k…43chars",
  "token": "rT9k…43chars"
}
```

**The token and URL are returned once and are not recoverable.** Only a SHA-256 of the token is stored,
so `GET /artifacts/{artifactId}/links` lists `{"id":"…","createdAt":"…","revokedAt":null}` rows with no
token and no URL. Losing the URL means rotating the link.

- `POST /artifacts/{artifactId}/links` creates a link (`201`, shape above).
- `POST /artifacts/{artifactId}/links/{linkId}/rotate` revokes the old link and returns a successor in
  one step (`201`, same shape).
- `DELETE /artifacts/{artifactId}/links/{linkId}` revokes it (`200 {"ok":true}`, or
  `409 already_revoked`).

Links do not expire on their own, and a link always serves the artifact's current revision. The
browser side of this flow is in [Share with a person](/docs/guides/invite-people/).

## Delete an artifact

`DELETE /artifacts/{artifactId}` answers `200 {"ok":true}` for the owner. Deletion is a soft delete that
takes effect on the next request: the artifact disappears from your list, its public links stop
resolving, and it is no longer readable by anyone it was shared with. A malformed, foreign, already
deleted or unknown id is the same `404 not_found`.

## Browser URLs

Two viewer URLs are not part of `/api/v1` but are what you hand to a person:

| URL                                      | Credential                                                                                           |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `$ARTIFLOW_ORIGIN/artifact/{artifactId}` | A dashboard session, **or** a bearer token with `artifacts:read`; the document page needs `?embed=1` |
| `$ARTIFLOW_ORIGIN/artifact/{id}/compare` | A dashboard session, or a bearer token; `?from={revisionId}&to={revisionId}` picks the two versions  |
| `$ARTIFLOW_ORIGIN/share/{token}`         | None; the token is the whole credential, and the page is `noindex`                                   |

`/artifact/{artifactId}` has no signed-in viewer page. A request that carries a dashboard session answers
`302` to the app: `/view/{artifactId}` for `html`, `/canvas/{artifactId}` for `canvas`, `/deck/{artifactId}`
for `deck` and `/edit/{artifactId}` for `markdown`. A deck is read-only there: it is never sent to the
canvas editor. The `html`, `canvas` and `deck` redirects carry the viewer's own parameters along (`revision`
and `view` for `html`; `page`, `frame`, `view`, `width` and `revision` for a scene). A `markdown` redirect
carries `revision` only and drops every other parameter, because the editor has no pages, frames or widths.

`?embed=1` is the one exception: it serves the document page — the document inside the same sandbox, no bar,
no comments host or bundle, no bridge or pins, no management menu — which is what an embedding integration
asks for. Any `embed` value other than `1` is not an embed and redirects like a plain request.

A request that carries an `Authorization` header is served that same document page with or without
`?embed=1`, because a bearer token has no dashboard session to hand off to. Its access rules do not change:
an unverifiable token gets the `401` challenge envelope above, and a verified token without `artifacts:read`
answers `401 {"error":"insufficient_scope"}` with a `WWW-Authenticate: Bearer error="insufficient_scope",
scope="artifacts:read"` header, with or without `embed`.

On `/artifact/{artifactId}`, sending an `Authorization` header disables the cookie fallback entirely: no
header falls back to the dashboard session, and no session answers `401 {"error":"unauthorized"}`.

`/artifact/{artifactId}/compare?from={revisionId}&to={revisionId}` draws two revisions of a `canvas` or a
`deck` side by side. The page is a bar with the artifact title, an `A v{number}` and a `B v{number}` label
and one **Back to the app** link to `/canvas/{artifactId}?revision={to}` or `/deck/{artifactId}?revision={to}`
— the revision side B shows — followed by the two panes. It carries no management menu, no versions menu and
no comments, and it is `noindex`. A `html` or `markdown` artifact answers `409` with a page saying the
comparison needs a Design with at least two publications; an unknown, foreign or deleted artifact, a
malformed or unknown revision id, and a `?frame` neither side has are the same `404` page.

`GET /api/artifacts/{artifactId}/document?revision={revisionId}` answers a published markdown revision
instead of the live draft. The body is the document response with `readOnly: true` and the revision's own
`revisionId` and `revisionNumber`:

```json
{
  "artifactId": "4e2b…",
  "title": "Notes",
  "kind": "markdown",
  "revisionId": "9f31…",
  "revisionNumber": 7,
  "text": "# Notes\n\nThe published text.\n",
  "readOnly": true
}
```

A revision that belongs to another artifact, an id that is not an id and a revision the artifact does not
have are all `404 {"error":"revision_not_found"}`; a stranger gets the same `404 {"error":"not_found"}` as
the plain read. The access rules are otherwise the read rules: the owner and anyone the artifact is shared
with may read it. Without `revision`, the endpoint answers the draft with its tabs and `seq` exactly as
before, and a `html` artifact still answers `409 {"error":"not_html"}`.

`/share/{token}?meta=1` answers that link's metadata as JSON instead of the page:

```json
{
  "revisionNumber": 4,
  "sha256": "5d2c…a710",
  "sizeBytes": 3481,
  "kind": "html",
  "comments": true
}
```

The five keys are `kind`, `revisionNumber`, `sha256`, `sizeBytes` and `comments`. `comments` is the
effective flag — the link's own option combined with the kind — so a `canvas` or `deck` link reports
`false` whatever the option says. An unknown or revoked token, an artifact without a current revision
and any `meta` value other than `1` are the same `404` page the page itself answers. The response is
`no-store` and `noindex`, and the public viewer polls it to notice a new revision or a link that
stopped resolving.

## Error model

Every response carries an `x-request-id` header — the caller's own value when it sent one, a generated
uuid otherwise. There are two error shapes.

**Route refusals** are a JSON object with an `error` code:

```json
{ "error": "not_found" }
```

Some of them add the field a client needs to recover: `maxBytes` on `too_large`, `currentRevisionId` on
`concurrent_edit`, `reason` on an internal failure. Unknown failures answer
`500 {"error":"internal_error","requestId":"…"}` with no stack trace and no driver text.

**Credential refusals** happen before any route runs and come from the OAuth resource-server challenge:
`401` with a `WWW-Authenticate` header and a JSON-RPC error envelope, which is what an MCP-shaped
client library already understands:

```text
WWW-Authenticate: Bearer resource_metadata="https://artifacts.example.com/.well-known/oauth-protected-resource/api/v1",
  scope="artifacts:read artifacts:write comments:write shares:manage"
```

```json
{ "jsonrpc": "2.0", "error": { "code": -32000, "message": "…" }, "id": null }
```

A missing, malformed, expired or wrong-audience token all land here. A verified token that carries no
subject answers `401 {"error":"invalid_token"}` instead.

| Status | Codes                                                                                                                                                                                                                                                                   |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `400`  | `invalid_request`, `text_required`, `expected_revision_id_required`, `body_required`, `quote_required`, `invalid_anchor`, `anchor_mismatch`, `nested_reply`, `root_required`, `invalid_email`, `invalid_recipient`, `invalid_target`, `invalid_grant` (OAuth endpoints) |
| `401`  | `invalid_token`, `unauthorized` (route-level; see the challenge envelope above)                                                                                                                                                                                         |
| `403`  | `insufficient_scope`, `forbidden`                                                                                                                                                                                                                                       |
| `404`  | `not_found`, `recipient_not_found`, `comment_not_found`, `revision_not_found`, `gone`                                                                                                                                                                                   |
| `405`  | `method_not_allowed`                                                                                                                                                                                                                                                    |
| `409`  | `conflict`, `concurrent_edit`, `concurrent_commit`, `wrong_kind`, `no_current_revision`, `already_shared`, `already_revoked`                                                                                                                                            |
| `413`  | `too_large`                                                                                                                                                                                                                                                             |
| `500`  | `internal_error`, `artifact_unavailable`, `error`, `storage`, `gone`, `expired`                                                                                                                                                                                         |

A token that verifies but lacks the scope a route needs is the one challenge the API itself raises:
`403 {"error":"insufficient_scope"}` with the required scope named in the header:

```text
WWW-Authenticate: Bearer realm="api", scope="artifacts:write",
  resource_metadata="https://artifacts.example.com/.well-known/oauth-protected-resource/api/v1"
```

A client should re-read the resource metadata, obtain a token with that scope, and retry. A permission
denial that more scope cannot fix stays a plain `403 forbidden` with no challenge.

Two request rules round this out:

- Send credentials only in `Authorization`. The API refuses any request carrying its internal identity
  header `x-artiflow-principal` with `400 invalid_request`.
- v1 needs no `Origin` header and no exact-origin check; that guard belongs to the cookie surface. JSON
  request bodies still need `Content-Type: application/json`.

## Next

- [API authentication](/docs/api/authentication/) covers discovery, the OAuth 2.1 flow and scopes.
- [Artifacts and revisions](/docs/use/how-it-works/) explains revisions, kinds and the access model.
- [Share with a person](/docs/guides/invite-people/) shows the same invitations and links in the dashboard.
- [Connect an agent](/docs/connect/mcp/) covers the MCP surface, including the write tool whose 1 MiB
  single-call cap differs from this API's artifact cap.
