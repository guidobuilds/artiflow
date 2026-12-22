---
title: MCP tools for comments and notifications
description: Comment anchors, thread tools and the notification list available over MCP.
quadrant: reference
reader: developer
next:
  link: /docs/developers/errors/
  label: Responses, errors and version conflicts
---

## Comments

Comments attach to an owned artifact without creating a revision, and the writing tools refuse with
`wrong_kind` on an artifact whose kind does not accept comments. Reading needs `artifacts:read` and
writing needs `artifacts:write`; the owner, an editor and a commenter can comment, reply and resolve,
and a reader can read threads but never write. Mentions and assignments never grant access.

Anchors are discriminated by `kind`. The anchor schema is a union of `doc`, `element`, `page-point`, `board-point`, `slide-point`, `artboard-point` and `interior-point`.

| Kind             | Fields                                                                                                                      | Used on              |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| `doc`            | `tabId`, `nodeId`, `targetKind`, optional `start`, `end`, `line`, `region`, and `quotedText`                                | Docs                 |
| `element`        | `selector`, `point` (`x`, `y` from 0 to 1), `textHint` (up to 120 characters), `viewportWidth`                              | Pages                |
| `page-point`     | `x` from 0 to 1, `y` in pixels, `viewportWidth`                                                                             | Pages                |
| `board-point`    | `boardId`, `nodeId`, `x`, `y`                                                                                               | Designs              |
| `slide-point`    | `slideId`, `nodeId`, `x`, `y`                                                                                               | Decks                |
| `artboard-point` | `boardId`, exactly one of `revisionId` or `htmlDigest`, `selector`, `textHint` (one must be set), `x`, `y`, `viewportWidth` | Designs, HTML slides |
| `interior-point` | `frameId`, `nodeId`, `tag`, `digest` (16 hex characters), `point` (`x`, `y`)                                                | Designs              |

`element` and `page-point` anchors are validated for shape only and positioned by the client.

A Doc draft uses `doc`; an HTML page accepts `element` and
`page-point`; a canvas accepts `board-point`, `artboard-point` and `interior-point`; and a deck accepts
`slide-point` and `artboard-point` for an HTML slide. An `interior-point` names the frame, the
element path, its tag, its content digest and a point inside the element box. The tag and digest are
the identity: a unique digest elsewhere is a move, the same tag on the path with another digest marks
the thread as changed, and a different tag on the path with no matching digest resolves the thread as
disappeared.

The `doc` anchor used by Docs comments is
`{ kind: "doc", tabId, nodeId, targetKind, start?, end?, line?, region?, quotedText }`, and the
shared anchor schema accepts it on comment routes. `targetKind` is `text` (UTF-16 code-unit offsets
`start` and `end` into a text block, with `quotedText` equal to that slice), `line` (a 1-indexed line
of a `codeBlock`, `mermaidBlock` or `mathBlock` source with optional `start` and `end` inside the
line), `cell` (a `tableCell` or `tableHeader`), `image` (an `image` node with an optional `region` of
normalized `x`, `y`, `width` and `height` between 0 and 1) or `block` (any node; an empty quote is
filled from the node when the anchor is resolved). A comment belongs to a tab; the dashboard and HTTP
comment routes validate the anchor against the live tab, keep it attached through edits, and keep the
quote and thread on a deleted target so it can be relinked. A reply carries no anchor and inherits its
root's.

### `artifact_list_comments`

Input `{ artifactId, tabId? }`. On a Doc artifact, `tabId` narrows the roots to one tab and defaults
to `main`; a non-Doc artifact refuses a `tabId` with `unknown_tab` / `document_has_no_tabs`. Returns
`{ comments: [...] }`, one object per root comment:

```json
{
  "comments": [
    {
      "id": "...",
      "parentId": null,
      "tabId": "main",
      "authorId": "...",
      "author": { "id": "...", "name": "Ana", "image": null },
      "anchor": {
        "kind": "doc",
        "tabId": "main",
        "nodeId": "n_0123456789abcdef0123456789abcdef",
        "targetKind": "block",
        "quotedText": "## Release notes"
      },
      "body": "Add the version number here.",
      "resolvedAt": null,
      "createdAt": "2026-02-14T10:00:00.000Z",
      "replies": []
    }
  ]
}
```

Roots come first, each with its replies nested under `replies`. A reply uses the same fields, sets
`parentId` to its root's id, inherits the root's `anchor`, and never nests further,
so its own `replies` is always empty. `resolvedAt` is an ISO timestamp or `null`. A Doc root
carries its `tabId`; a scene root also carries `orphaned` when its node left the scene.

### `artifact_add_comment`

Input `{ artifactId, anchor, body, tabId? }`, returns `{ id }`. The quote lives inside the anchor as
`quotedText`, never as a separate top-level field. `tabId` defaults to `main` on a Doc artifact and is refused
on other kinds.

| Rule   | Value                                                                                              |
| ------ | -------------------------------------------------------------------------------------------------- |
| `body` | non-blank, at most 4000 Unicode characters                                                         |
| quote  | when the anchor has one: non-empty, at most 2000 Unicode characters, must match the current source |
| anchor | a discriminated anchor validated against the current draft or source                               |

Refusals: `validation` with `body_required` or `invalid_anchor`; a missing or malformed anchor, including a
malformed `doc` quote (`doc_quote_required`), is refused by the declared anchor schema before the
handler runs; `too_large` with `comment_body_exceeds_cap`
/ `comment_quote_exceeds_cap` and `{ maxCharacters }`; `anchor_mismatch` when the quote no longer
matches; `unsupported_anchor_kind` when the artifact kind does not accept the anchor; `not_found`,
`gone` and `wrong_kind` for the document itself.

### `artifact_reply_comment`

Input `{ artifactId, commentId, body }`, returns `{ id }`. The reply inherits the root's anchor and
quote even if that quote is now stale, because a thread is about the text it was opened on.
Replying to a reply is refused with `nested_reply` and `{ status: 400 }`; an unknown or foreign
`commentId` is `comment_not_found`. A `commentId` that is not a canonical lowercase UUID is
`validation`.

### `artifact_resolve_comment` / `artifact_unresolve_comment`

Input `{ artifactId, commentId }`, returns `{ id }`. Sets or clears `resolvedAt` on a **root**
comment; a reply answers `reply_is_not_root` with `{ status: 400 }`.

### `artifact_list_notifications`

Input `{ limit? }` (`1..200`, default 200). Returns `{ unreadCount, groups: [...] }` with the
caller's own internal notifications, newest first, grouped by their artifact and intervention:

```json
{
  "unreadCount": 1,
  "groups": [
    {
      "groupKey": "artifact-id\u0000intervention:mcp-batch-1",
      "artifactId": "...",
      "artifactTitle": "Budget",
      "interventionKey": "intervention:mcp-batch-1",
      "kinds": ["mention", "assignment"],
      "count": 2,
      "unreadCount": 1,
      "latestAt": "2026-12-21T05:02:00.000Z",
      "readAt": null,
      "events": [
        {
          "id": "...",
          "kind": "mention",
          "actorId": "...",
          "actorKind": "agent",
          "actorName": "Ana",
          "surface": "mcp",
          "target": { "commentId": "..." },
          "createdAt": "2026-12-21T05:00:00.000Z",
          "readAt": null
        }
      ]
    }
  ]
}
```

The seven notification kinds are `invitation`, `mention`, `assignment`, `reply`, `suggestion`,
`decision` and `interruption`: a share grant, a comment mention, a comment assignment, a reply in a
thread, a stored suggestion, its decision and a generation closed with pending reservations. Events
from one MCP intervention share `interventionKey` and collapse into one group. A notification only
reaches a recipient who could read the artifact when it was recorded, and the list re-checks access
on every call: a revoked share, a deleted artifact or a deleted recipient removes it. `target` holds
ids only: never a document body, a quote, a note or a reservation. Marking read happens through the
web session route, not this read-scoped tool.

Each comment reports its author as `{ id, name, image }` and never an email address. Resolving a thread records who resolved it. A root without an anchor is refused.
