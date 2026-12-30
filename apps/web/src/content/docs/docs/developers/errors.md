---
title: Responses, errors and version conflicts
description: Read refusals from the HTTP API and MCP, and recover from a version conflict.
quadrant: reference
reader: developer
next:
  link: /docs/developers/large-files/
  label: Upload large files
---

## HTTP API

A refusal is a JSON object with an `error` code. Some add a field for recovery: `maxBytes` on
`too_large`, `currentRevisionId` on `concurrent_commit` and `reason` on an internal failure.

```json
{ "error": "too_large", "maxBytes": 16777216 }
```

| Status and code                                                         | Meaning                                                                                                                          |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `400 invalid_request`, `text_required`, `expected_revision_id_required` | The body or query is not valid                                                                                                   |
| `401 invalid_token`                                                     | Missing, malformed, expired or wrong-audience token. `WWW-Authenticate` points at `/.well-known/oauth-protected-resource/api/v1` |
| `403 insufficient_scope`                                                | The token lacks a scope, named in `WWW-Authenticate`                                                                             |
| `403 forbidden`                                                         | A permission that more scope cannot fix                                                                                          |
| `404 not_found`, `gone`                                                 | Missing or deleted                                                                                                               |
| `405 method_not_allowed`                                                | No such method and path under `/api/v1`                                                                                          |
| `409 concurrent_commit`                                                 | An artifact update used an old `expectedRevisionId`                                                                              |
| `409 concurrent_edit`                                                   | A Doc or scene apply used an old revision or draft sequence                                                                      |
| `409 operation_rejected`, `edit_rejected`                               | A scene save or an artboard element edit was refused; `reason` names it, such as `frame_locked` for a locked artboard            |
| `409 wrong_kind`                                                        | The request does not match the artifact kind                                                                                     |
| `413 too_large`                                                         | A size cap was exceeded                                                                                                          |

## MCP replies

A successful call returns a text content item holding JSON:

```json
{ "content": [{ "type": "text", "text": "{\"artifactId\":\"...\",\"revisionId\":\"...\"}" }] }
```

Replies also carry `structuredContent` with the same object. Replies that include content written outside
the call add `provenance` and a second text item, and some add `versionState`.

A refusal is a tool result with `isError: true` and a body of the form
`{ "error": "<kind>", "message": "<reason>", "guide": "refusal.<code>", ...extra }`. A refused call changed
nothing. Call `howto` with the topic in `guide`, for example `refusal.concurrent_edit`, to learn the fix.
`recovery`, when present, names the read that rebuilds the call. Arguments that fail the declared schema
get a JSON-RPC error instead.

| `error`                    | Typical cause                                                                                                                                                                                        |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `invalid_token`            | the access token carries no subject                                                                                                                                                                  |
| `insufficient_scope`       | the token lacks the scope the tool needs; the message names it                                                                                                                                       |
| `validation`               | an argument the schema accepted is invalid for the operation                                                                                                                                         |
| `invalid_artifact_id`      | `artifactId` is not a canonical lowercase UUID                                                                                                                                                       |
| `not_found`                | missing or foreign artifact, upload, revision or chunk                                                                                                                                               |
| `gone`                     | the artifact is soft-deleted                                                                                                                                                                         |
| `conflict`                 | declaration, payload, status, kind or storage state disagrees                                                                                                                                        |
| `expired`                  | the staging upload is past its TTL                                                                                                                                                                   |
| `too_large`                | a cap is exceeded; `maxBytes` is included when known                                                                                                                                                 |
| `digest_mismatch`          | bytes do not hash to the declared or recorded digest                                                                                                                                                 |
| `chunk_unavailable`        | a staged chunk is missing or fails its recorded digest                                                                                                                                               |
| `wrong_kind`               | a Doc tool on a non-Doc artifact, or a scene tool on a non-scene one                                                                                                                                 |
| `not_valid_utf8_markdown`  | the bytes cannot be valid UTF-8 text                                                                                                                                                                 |
| `concurrent_commit`        | the compare-and-set pointer moved (`artifact_write`, `artifact_commit`)                                                                                                                              |
| `concurrent_edit`          | the revision pointer or draft sequence moved (`document_apply`, `document_restore`, `scene_apply`)                                                                                                   |
| `invalid_operation`        | a document, Docs or scene operation was refused; `opIndex` or the reason names it                                                                                                                    |
| `invalid_scene`            | the stored canvas bytes are not a valid scene; `path` names the failure                                                                                                                              |
| `frame_locked`             | a locked artboard's name, geometry, page, inline HTML, nodes, node properties or overrides would change, or it would be removed; ask the person to unlock it, then unlock and edit in separate calls |
| `unknown_frame`            | a frame id the scene does not hold                                                                                                                                                                   |
| `unknown_node`             | a node id the scene does not hold                                                                                                                                                                    |
| `nothing_to_publish`       | `document_publish` with no operations pending                                                                                                                                                        |
| `unsupported_content_type` | `asset_upload` with a type that is not png, jpeg, webp or gif                                                                                                                                        |
| `artifact_unavailable`     | the asset store failed; retry the upload                                                                                                                                                             |
| `comment_not_found`        | unknown or foreign `commentId`                                                                                                                                                                       |
| `nested_reply`             | replied to a reply                                                                                                                                                                                   |
| `reply_is_not_root`        | resolved or reopened a reply                                                                                                                                                                         |
| `unknown_topic`            | `howto` with a topic id the server does not document                                                                                                                                                 |
| `doc_invalid`              | a Docs tree or operation failed validation; `pointer` and `nodeId` name the spot                                                                                                                     |
| `unavailable`              | a capability this deployment did not wire, such as the Docs write transport                                                                                                                          |
| `storage`                  | a storage write failed; retry the chunk or the commit                                                                                                                                                |
| `error`                    | an unexpected transaction failure; not retryable as a conflict                                                                                                                                       |

## Version conflicts

Writes are compare-and-set, so a stale write is refused and nothing is overwritten. Read the current
state, apply your change to it and send a new request. Do not resend the refused request unchanged.

| Write                                                           | Guard you send                 |
| --------------------------------------------------------------- | ------------------------------ |
| `PUT /api/v1/artifacts/{artifactId}` or `artifact_write` update | `expectedRevisionId`           |
| Doc apply                                                       | `baseSeq` and `idempotencyKey` |
| `scene_apply` and `document_restore`                            | See the tool's reference page  |
