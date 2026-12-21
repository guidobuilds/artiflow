---
title: MCP tool reference
description: All 40 Artiflow MCP tools with their exact arguments, success payloads, typed errors and limits, checked against the server implementation.
quadrant: reference
reader: integrator
sidebar:
  order: 3
next:
  link: /docs/api/mcp-transfers/
  label: Staged transfers and commit
---

Artiflow registers **40** MCP tools on one endpoint, `POST /mcp`. This page is the
complete contract: field names, required and optional arguments, defaults, validation, success
payloads, error kinds and limits. It describes the code, not an earlier draft of it.

Sixteen Doc tools read, edit, propose, publish, export, version and tab a structured Doc; fourteen tools move artifact bytes, resolve or label an artifact, manage comments and notifications, or run progressive generation sessions shared by Docs and canvases; four tools work on a canvas scene; one announces where an agent is about to write, one draws a canvas or deck for a host viewer, one stores an image by its digest, and one answers the rules every other tool depends on, on demand.

Configuration, consent and per-client setup are in [Connect an agent](/docs/connect/mcp/).

## Endpoint contract

- `POST` is the only method; `GET` and `DELETE` answer `405` with `Allow: POST`, and a request whose
  `Accept` omits `application/json` or `text/event-stream` answers `406` (`-32000`).
- The transport is Streamable HTTP with one request per call and no session id.
- `Authorization: Bearer` is the only accepted credential; a dashboard cookie gets the RFC 9728
  challenge instead.
- `Host` must be on the instance's exact allowlist, and a present `Origin` must be the public origin,
  otherwise `403`.
- Request bodies are capped at 2 MiB, measured from `Content-Length` before the body is read.

## Scopes and identity

Every call is re-authorized inside the tool, so a transport that accepted the token is not the last
word: a token without a subject is refused with `invalid_token`, and a token missing the scope the
tool needs is refused with `insufficient_scope` naming that scope.

| Scope             | Tools                                                                                                                                                                                                                                                                                                      |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `artifacts:write` | the mutating tools: upload, commit, write, rename, edit, every comment mutation, every generation session write, and every document, Docs, version, restore, tab, scene and asset write                                                                                                                    |
| `artifacts:read`  | `howto`, `artifact_get`, `artifact_get_scene`, `artifact_generation_get`, `artifact_list_comments`, `artifact_list_notifications`, `artifact_resolve_link`, `document_read`, `document_history`, `document_suggestions`, `document_export`, `document_tabs`, `scene_outline`, `scene_system`, `scene_read` |

The token's subject **is** the owner. No tool accepts an owner or user id, and every artifact,
upload and comment is resolved inside that owner's scope; a foreign row reads as `not_found`
rather than a permission error.

## Result envelope

A successful call returns one text content item holding JSON:

```json
{ "content": [{ "type": "text", "text": "{\"artifactId\":\"…\",\"revisionId\":\"…\"}" }] }
```

`artifact_write` and `artifact_commit` additionally return the same object as `structuredContent`
and carry `_meta.ui.resourceUri` pointing at the viewer resource
`ui://artiflow/artifact-viewer` (`text/html;profile=mcp-app`). Hosts that implement MCP Apps render
the artifact inline from that resource and, when the reply carries `url`, the viewer requests the
host open that canonical Artiflow link through `ui/open-link`; it keeps an **Open in Artiflow**
fallback button, and the agent keeps working instead of opening a browser. Hosts that do not
implement MCP Apps ignore `_meta` and keep the JSON above, so nothing breaks when the preview or
automatic open is unavailable. Only those two committed writes carry MCP Apps metadata.

Those two replies also carry `url` when the viewer origin is configured, and so does
`artifact_generation_start`; not every creation does (`document_create`, for imports, carries
none). The link opens the artifact's viewer. A Page and a Design share that route, because the viewer
decides what to draw from the stored kind, so the link never changes when an artifact is revised.

`artifact_generation_start` carries no MCP Apps metadata (`_meta`); its canonical `url` arrives as
plain JSON. Opening is scoped to a successful new progressive start: open that canonical url once
immediately unless the client is known to have already opened it automatically, because a client
supporting links does not mean it opens them automatically. If no capability to open exists or
opening fails, show the person the immediately clickable link at once and continue working. Never
wait for the page to load, never validate it in a browser and never open it again on a retry or
repeated call. Other calls that return a link (updates, reads, writes, commits, imports, HTML/decks)
do not ask the agent to open it.

`document_create`, `document_apply`, `document_suggest`, `document_decide`, `document_publish`,
`scene_apply`, `asset_upload` and the three `artifact_generation_*` tools also return their payload as `structuredContent`, but carry no viewer `_meta` (and, for `artifact_generation_start`, no MCP Apps metadata at all): there is no artifact page to render
for a draft, a frame list or an image digest.

A refusal is still a tool result, with `isError: true` and a JSON body of the form
`{ "error": "<kind>", "message": "<reason>", "guide": "refusal.<code>", …extra }`. Arguments that
fail the declared schema never reach the handler: the protocol layer answers a JSON-RPC error instead,
so a typed error is always about an argument the schema accepts but the operation rejects.

A refused call changed nothing. The body names what was rejected, and `guide` names the `howto` topic
that explains the code, so one `howto` call answers what to do next, for every code the tools emit:
`howto` with `topic: "refusal.concurrent_edit"` returns the meaning of the code, when it happens and the
fix. `recovery`, when it is present, adds the read that rebuilds the call. Send the whole corrected call
again; never resend the same one and never retry blind.

## Progressive generation sessions

`artifact_generation_start`, `artifact_generation_get` and `artifact_generation_update` drive the
required primary creation of a NEW Doc (kind `doc`, the default) or Design (kind `canvas`); the four kinds are `html`, `doc`, `canvas` and `deck`. Start from
one session plan, and they are the first creation call for such an artifact as soon as its title and
kind are known, before drafting, researching or waiting for a plan. `artifact_generation_start`
creates the artifact, its first valid revision, the draft at sequence 0 and pending reservations from
`title`, `kind`, a required `idempotencyKey` and an optional `outline` of up to 20 labels with optional
canvas `placement` rectangles. Omit `outline` while the sections or screens are unknown; never send
`outline: []`, which refuses with `outline_is_empty`. It returns the session snapshot, `draftSeq` as
the `baseSeq` `document_apply` or `scene_apply` takes, and `url` when the viewer origin is configured.
`artifact_generation_update` applies one atomic mutation with `idempotencyKey` and optional
`expectedProgressSeq`: `activity`, `intent`, `append`, `withdraw`, `cancel`, `fail`, `complete` or
`resume`. `append` grows the plan later when sections or screens become known after an outline was
omitted or the scope grows. `append` can also advance the draft, so use the latest `draftSeq` from the
update reply (or `artifact_generation_get`) as `baseSeq` for the next delivery. `progressSeq` advances
once per semantic mutation and `shareableSeq` only when the confirmed shareable view changes.
`artifact_generation_get` reads the session by `artifactId` or `sessionId` (exactly one) and reconciles
pending Doc reservations whose placeholder node was deleted or consumed by a person, marking them
withdrawn persistently and dropping only those placeholders from the confirmed shareable view; it
recovers a lost reply or reconciles withdrawals and is never used to re-read delivered content.

Once a generation session exists for an artifact and tab, `document_apply` and `scene_apply` require a
`generation` block with that `sessionId`. Doc delivery accepts only `replace_markdown` or
`replace_node` operations on distinct live pending reservation node ids; canvas delivery accepts only
`add_frame` operations whose frame id is exactly one distinct pending canvas reservation, honoring its
planned placement. Deliver each section or screen as soon as it is ready, on the same artifact, in a
batch of one ready reservation or several that became ready together (for example 1+2+1). A batch
marks its reservations `completed`, optionally sets or clears `nextIntent`, optionally closes the
session, updates the confirmed shareable view without publishing the historical revision, and returns
`stored: true` plus `generation: { ...snapshot, contentSeq, completedReservationIds, remaining }`. A
refused batch writes nothing and carries `unavailable`, `remaining` and the session snapshot;
replaying the same `idempotencyKey` and payload returns `replayed: true` without writing or advancing
sequences. Leave delivered content and the person's edits alone, never revert them and never recreate
or rename a withdrawn reservation; omit it and retry only the pending ids.

The flow applies only to a new Doc or canvas. Pages, decks, existing revisions, existing artifacts and
imports keep their existing paths (`artifact_write` for Pages and decks, `document_create` for Doc
imports, and the document or scene tools for existing artifacts), and a generation session never
rewrites, renames or prototypes an existing artifact.

Descriptions and `howto` carry the flow, so a client with no skill installed discovers it from the
tools themselves: `artifact_generation_start` names the canonical viewer link, the required
`idempotencyKey`, optional `outline` and the progressive topic; `document_apply` and `scene_apply`
name the `generation` block and partial delivery; and `howto` topic `progressive` holds the
single-use placeholder rules, append, close, recovery and the new-start link opening rule. The agent
starts first with `title`, `kind` and the required `idempotencyKey` as soon as title and kind are
known, delivers each pending reservation as soon as its section or screen is ready, never touches
delivered content or a person's edits, and closes on the last batch with `close: true`. The confirmed
shareable view advances once per batch: readers see a delivered section or frame appear when its
batch lands, presence and activity come from the live routes, and a generation batch never publishes
the historical revision.

## The 40 tools

| Tool                          | Scope             | What it does                                                           |
| ----------------------------- | ----------------- | ---------------------------------------------------------------------- |
| `artifact_start_upload`       | `artifacts:write` | Declare a staged upload of up to 16 MiB                                |
| `artifact_put_chunk`          | `artifacts:write` | Stage one base64 chunk of up to 1 MiB                                  |
| `artifact_commit`             | `artifacts:write` | Verify the staged stream and commit it as an artifact                  |
| `artifact_write`              | `artifacts:write` | Write a whole Page, deck or canvas text artifact (not a Doc)           |
| `artifact_get`                | `artifacts:read`  | Read one revision as base64                                            |
| `artifact_resolve_link`       | `artifacts:read`  | Resume an artifact, artboard, page and pinned version from its link    |
| `artifact_update_metadata`    | `artifacts:write` | Rename an artifact: title only, no new revision                        |
| `artifact_get_scene`          | `artifacts:read`  | Render a canvas or deck as one HTML document for a host viewer         |
| `artifact_generation_start`   | `artifacts:write` | Start a progressive Doc or canvas generation session                   |
| `artifact_generation_get`     | `artifacts:read`  | Read a reconciled generation session snapshot                          |
| `artifact_generation_update`  | `artifacts:write` | Update activity, intent, plan or lifecycle of a generation session     |
| `artifact_edit_announce`      | `artifacts:write` | Announce where an agent is about to write inside an existing artifact  |
| `artifact_list_comments`      | `artifacts:read`  | List comment threads with replies                                      |
| `artifact_add_comment`        | `artifacts:write` | Comment on an artifact anchor                                          |
| `artifact_reply_comment`      | `artifacts:write` | Reply to a root comment                                                |
| `artifact_resolve_comment`    | `artifacts:write` | Mark a thread resolved                                                 |
| `artifact_unresolve_comment`  | `artifacts:write` | Reopen a thread                                                        |
| `artifact_list_notifications` | `artifacts:read`  | List the caller's internal notifications grouped by intervention       |
| `document_create`             | `artifacts:write` | Create a structured Doc from Markdown or typed text (imports)          |
| `document_read`               | `artifacts:read`  | Read a structured Doc draft by selector, range and page                |
| `document_apply`              | `artifacts:write` | Apply granular Doc JSON and Markdown operations with guards            |
| `document_history`            | `artifacts:read`  | List Doc versions, revisions and protection changes with filters       |
| `document_version_create`     | `artifacts:write` | Save every format 2 tab as a named Doc version                         |
| `document_restore`            | `artifacts:write` | Restore a Doc version at document, tab, section, block or cell scope   |
| `document_suggest`            | `artifacts:write` | Store a guarded Doc suggestion without changing the draft              |
| `document_suggestions`        | `artifacts:read`  | List Doc suggestions and grouped review views                          |
| `document_decide`             | `artifacts:write` | Accept, reject or withdraw a Doc suggestion or group atomically        |
| `document_publish`            | `artifacts:write` | Freeze the Doc draft as the published revision                         |
| `document_export`             | `artifacts:read`  | Render the Doc as markdown, text, HTML, Word or PDF                    |
| `document_tabs`               | `artifacts:read`  | List the tabs of one Doc and the revision each one serves              |
| `document_tab_create`         | `artifacts:write` | Open a new tab, with its own draft, on one Doc                         |
| `document_tab_rename`         | `artifacts:write` | Rename one tab                                                         |
| `document_tab_reorder`        | `artifacts:write` | Set the order of every tab of one Doc                                  |
| `document_tab_delete`         | `artifacts:write` | Delete one tab and the draft it holds                                  |
| `scene_outline`               | `artifacts:read`  | Outline a canvas scene as one entry per frame and the loose-node count |
| `scene_system`                | `artifacts:read`  | Read the design system: tokens, components and where each is used      |
| `scene_read`                  | `artifacts:read`  | Read one frame, or the loose canvas nodes when frameId is omitted      |
| `scene_apply`                 | `artifacts:write` | Apply an atomic batch of scene operations                              |
| `asset_upload`                | `artifacts:write` | Attach one raster image, stored once by its digest                     |
| `howto`                       | `artifacts:read`  | List the rule topics and the refusal guides, or answer one in full     |

## `howto`: the rules on demand

Every other tool's description is a short contract: what it does, its key parameters, what it returns
and the topic of rules it depends on, written as `Rules: howto topic "scenes".`. The rules themselves
(the invariants, the typed refusals, the caps and the order in which to read and write) live in eight
topics, so a description stays bounded and a client pays for the rules only when it writes. The
listing adds a ninth entry that explains the `refusal.<code>` shape rather than a topic of rules.

| Topic              | Covers                                                                                                                        |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `workflow`         | the working flow for each kind, and the four rules that keep the work honest                                                  |
| `artifacts`        | the four kinds, writing texts, staged uploads, viewer links, rename, assets                                                   |
| `structured-docs`  | Docs reads, guards, granular JSON and Markdown edits, suggestions, publishing, export, tabs, versions and the write transport |
| `scenes`           | the scene model, `scene_outline`, `scene_read`, batches, pages and delivery marks                                             |
| `progressive`      | required first creation, single-use reservations, append, partial delivery, close, recovery                                   |
| `artboard-editing` | element edits inside one inline artboard, digests and their refusals                                                          |
| `design-system`    | tokens, components and their use across the artboards of one Design                                                           |
| `comments`         | threads, their anchors, replies and resolution                                                                                |
| `replies`          | how every reply and refusal is shaped                                                                                         |

- `howto`: no arguments. Returns `{ topics: [{ id, summary }] }`, one entry per topic, plus one
  entry that explains the `refusal.<code>` shape a refusal points at. With `topic` it returns
  `{ id, body }` for that topic or for that refusal guide. A topic id the server does not document
  refuses with `unknown_topic`, the list of valid topic ids and a hint on how to ask for a guide.
  Read-only and `artifacts:read`.

The endpoint's `initialize` result also carries `instructions`: a short paragraph naming the three
outputs, telling a client to call `howto` with the topic a description it is about to use names
before the first write of that kind, and sending a host with no skill installed to the `workflow`
topic first.

## Staged transfer tools

The three-tool upload path, with a worked example, is on
[staged transfers](/docs/api/mcp-transfers/). Signature summary:

- `artifact_start_upload`: `declaredSizeBytes` (1–16,777,216), `declaredSha256` (64 lowercase hex),
  optional `title` (1–200) and `uploadId` (1–100, default `upload-<uuid>`). Returns
  `{ uploadId, status, declaredSizeBytes, declaredSha256, expiresAt }`. The same `uploadId` with the
  same declaration is idempotent; a different declaration is `conflict` / `upload_declaration_mismatch`.
- `artifact_put_chunk`: `uploadId`, `chunkIndex` (0–15) and `contentBase64` (1–1,398,104 characters,
  decoding to 1–1,048,576 bytes). Returns `{ uploadId, chunkIndex, sizeBytes, sha256, storageKey }`
  with the digest the server computed itself. Byte-identical retries are idempotent; different bytes
  for an already staged index are `conflict` / `chunk_payload_mismatch`.
- `artifact_commit`: `uploadId`, plus optional `artifactId` (canonical lowercase UUID), `title`
  (1–200), `expectedRevisionId` and `kind` (`"html"` default, `"canvas"` or `"deck"`, or `"doc"` which
  routes Docs through `document_create`; `"html"` commits a Page and `"canvas"` a Design).
  Returns the six revision keys shown below plus `url`, the link that opens the artifact's viewer.
  The staged stream is verified before any artifact row is written.

## `artifact_write`: one call, text only

The shortest path from content an agent already holds to a published artifact.

| Field                | Type                                          | Required | Rules                                                   |
| -------------------- | --------------------------------------------- | -------- | ------------------------------------------------------- |
| `text`               | string                                        | yes      | the whole document; at least 1 character                |
| `kind`               | `"html"` \| `"doc"` \| `"canvas"` \| `"deck"` | no       | default `"html"`                                        |
| `artifactId`         | string                                        | no       | canonical lowercase UUID; omit to create a new artifact |
| `title`              | string                                        | no       | 1–200 characters                                        |
| `expectedRevisionId` | string                                        | no       | present = update that revision; absent = create         |

The server encodes `text` as UTF-8 and measures the bytes: more than **1,048,576 bytes** is refused
with `too_large`, carrying `{ maxBytes, observedBytes }`. Larger or binary content goes through
[the staged transfer](/docs/api/mcp-transfers/).

For a NEW Doc or Design, `artifact_generation_start` is the required primary creation call (see
[Progressive generation sessions](#progressive-generation-sessions)); `artifact_write` remains for
Pages, decks and canvases. `kind: "doc"` is refused with `document_kind_requires_document_tools`.

`canvas` and `deck` artifacts take a scene as their `text`; the [scene tools](#scene-tools) then read
and edit it by operation. The kind commits the output the person asked for, so name it plainly in
the reply: `"html"` is a **Page**, a report, dashboard, demo or tool used directly in its viewer, and
`"canvas"` is a **Design**, the space where mockups, screens and variants are compared and refined.

```json
{
  "text": "<!doctype html>\n<title>Release notes</title>\n<h1>Release notes</h1>\n<p>2026-02-14: search is faster.</p>",
  "kind": "html",
  "title": "Release notes"
}
```

```json
{
  "artifactId": "6f1c3f2e-8f4a-4a1d-9d0e-6b0f3a2c9d11",
  "revisionId": "0b7d9c31-2a4e-4d6f-8a19-3c5e7f2b1d84",
  "revisionNumber": 1,
  "sizeBytes": 107,
  "observedSizeBytes": 107,
  "sha256": "af9fb8489b7dd4143a6fa6c831fa868a9244ddfac54274137b455db6a7d4f873",
  "url": "https://artifacts.example.com/artifact/6f1c3f2e-8f4a-4a1d-9d0e-6b0f3a2c9d11"
}
```

Rules worth knowing before you call it:

- `expectedRevisionId` without `artifactId` is `validation` / `artifact_id_required_for_expected_revision`.
- Reusing an `artifactId` that already exists **without** `expectedRevisionId` is
  `concurrent_commit` carrying the live `currentRevisionId`: retry with that value as
  `expectedRevisionId` to append a revision.
- On an update, a supplied `kind` must equal the stored kind, otherwise `conflict` / `kind_mismatch`.
- A non-empty `title` renames the artifact; omitting it keeps the stored title.

## `artifact_update_metadata`: rename without republishing

| Field                | Type   | Required | Rules                                         |
| -------------------- | ------ | -------- | --------------------------------------------- |
| `artifactId`         | string | yes      | canonical lowercase uuid                      |
| `title`              | string | yes      | 1–200 characters, at least one non-whitespace |
| `expectedRevisionId` | string | no       | refuse unless the pointer still matches       |

Returns `{ artifactId, title, currentRevisionId, revisionCount }`: the persisted title plus the
untouched revision pointer and count, so a caller can verify that **no revision was created** and
no byte moved. Renaming keeps share links, access grants and revision history intact. To detect a
concurrent commit instead of reordering title and content changes, pass the `expectedRevisionId`
read from `artifact_get`; a stale pointer refuses with `concurrent_commit` /
`current_revision_changed` carrying the live pointer. Never rename by re-uploading content: that
creates a revision and rewrites bytes for nothing.

| `error`               | `message` (example)                                              | Meaning                    |
| --------------------- | ---------------------------------------------------------------- | -------------------------- |
| `invalid_artifact_id` | `artifactId must be a canonical lowercase uuid (8-4-4-4-12 hex)` | malformed id               |
| `invalid_title`       | `title must contain at least one non-whitespace character`       | blank title                |
| `not_found`           | `artifact_not_visible_to_owner`                                  | missing or foreign         |
| `gone`                | `artifact_deleted`                                               | soft-deleted artifact      |
| `concurrent_commit`   | `current_revision_changed`                                       | stale `expectedRevisionId` |

## `artifact_get`: read one revision

| Field        | Type   | Required | Rules                                           |
| ------------ | ------ | -------- | ----------------------------------------------- |
| `artifactId` | string | yes      | 1–100 characters                                |
| `revisionId` | string | no       | that exact revision; omitted = current revision |

Returns `{ artifactId, revisionId, sha256, sizeBytes, contentBase64 }`. The bytes are re-read from
storage, capped at 16 MiB and re-hashed against the revision digest, so a tampered or truncated
object is a typed error, never content:

| `error`                  | `message` (example)                              | Meaning                                     |
| ------------------------ | ------------------------------------------------ | ------------------------------------------- |
| `not_found`              | `artifact_not_visible_to_owner`                  | missing or foreign artifact                 |
| `not_found`              | `revision_not_found`                             | the artifact has no such revision           |
| `gone`                   | `artifact_deleted`                               | soft-deleted artifact                       |
| `too_large`              | `stored_object_exceeds_read_cap`                 | stored object is larger than the 16 MiB cap |
| `digest_mismatch`        | `stored_bytes_do_not_match_key_digest`           | stored bytes no longer match their digest   |
| `not_found` / `conflict` | `revision_not_stored` / `storage_request_failed` | object storage answer                       |

`artifact_get` does not validate the UUID shape: a malformed id simply resolves to `not_found`.
`artifact_write` and `artifact_commit` do validate it, as do the comment tools, because an id that
cannot be addressed later cannot be managed later either.

## `artifact_resolve_link`: resume what a link names

The floor for every textual client: paste the link a person sent and get back a reference the rest of
the tools accept.

| Field  | Type   | Required | Rules                               |
| ------ | ------ | -------- | ----------------------------------- |
| `link` | string | yes      | 1–2000 characters; absolute or path |

`link` is `https://<host>/artifact/<artifactId>` or that path alone, with any of `revision`, `frame`,
`page`, `view` and `width`. Returns
`{ artifactId, title, kind, revisionId, revisionNumber, pinnedRevision, url, target, missing }`, where
`target` is `null` for a Page and otherwise `{ view, width, frame, page }` with each element as
`{ id, name }` or `null`. `missing` is `null`, `"artboard"` or `"page"`: the link named a target the
artifact no longer holds, or a `frame`/`page` value that cannot address anything (longer than 200
characters or carrying control characters), and nothing was opened in its place. An empty value names
no target and is ignored. A Page has no artboards and no design pages, so on those kinds a named
`frame` is reported as a missing artboard and a named `page` is ignored. The web viewer draws a Page
itself either way, and never as a Design. Continue with `artifact_get` for the
bytes, `scene_outline` for what the Design holds and `scene_read` for one frame. A Design is stored
as a v2 scene: its artboards carry their HTML inside the scene, so `artifact_get_scene` and the viewer
draw them without reading another artifact. A new Design starts with one default page, and a v1 Design
is migrated when its draft is opened; if a pinned source cannot be read the open fails with the named
reason and nothing is written. `artifact_write` and `artifact_commit` store a v2 canvas as given and
migrate a v1 one.

| `error`            | `message` (example)       | Meaning                                      |
| ------------------ | ------------------------- | -------------------------------------------- |
| `invalid_link`     | `not_an_artifact_link`    | not an `/artifact/<id>` link                 |
| `invalid_link`     | `invalid_artifact_id`     | the id is not a canonical lowercase UUID     |
| `invalid_link`     | `invalid_revision_id`     | `revision` is not a canonical lowercase UUID |
| `not_found`        | `link_target_not_visible` | missing, foreign or soft-deleted artifact    |
| `not_found`        | `revision_not_found`      | the link pins a version the artifact lacks   |
| `unreadable_scene` | `malformed_scene`         | a Design whose stored scene cannot be read   |

It only reads: no revision is created and the pinned version is the one reported.

## `artifact_get_scene`: a canvas or deck drawn by the host

| Field        | Type   | Required | Rules            |
| ------------ | ------ | -------- | ---------------- |
| `artifactId` | string | yes      | 1–100 characters |

Returns `{ artifactId, revisionId, kind, documentHtml }`: the canvas or deck's current draft
rendered as one self-contained HTML document, the same document the instance's own viewer serves. A
canvas arrives as one surface holding its frames, with the frame index along the bottom and a fit
control; a deck arrives as one slide at a time with back, forward and the slide list, so a host
presents a deck instead of a scene dump. The document carries no editing control: a canvas or deck is
still edited in the dashboard or by the agent.

Images come from exactly one origin, the instance's own (`ARTIFLOW_PUBLIC_ORIGIN`), and only for a
digest the artifact owns: any other image draws as a placeholder with its digest, so the host never
loads a third party. Only `canvas` and `deck` are readable here. Any other kind answers
`wrong_kind` / `artifact_is_not_a_canvas` with `{ artifactId, kind }`, and stored bytes that are not
a scene answer `invalid_scene` with the failing path.

## Comments

Comments attach to an owned artifact without creating a revision, and the writing tools refuse with
`wrong_kind` on an artifact whose kind does not accept comments. Reading needs `artifacts:read` and
writing needs `artifacts:write`; the owner, an editor and a commenter can comment, reply and resolve,
and a reader can read threads but never write. Mentions and assignments never grant access.

Anchors are discriminated by `kind`. A Doc draft uses `doc`; an HTML page accepts `element` and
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
      "id": "…",
      "parentId": null,
      "tabId": "main",
      "authorId": "…",
      "anchor": {
        "kind": "doc",
        "tabId": "main",
        "nodeId": "n_0123456789abcdef0123456789abcdef",
        "targetKind": "block",
        "quotedText": "## Release notes"
      },
      "quotedText": "## Release notes",
      "body": "Add the version number here.",
      "resolvedAt": null,
      "createdAt": "2026-02-14T10:00:00.000Z",
      "replies": []
    }
  ]
}
```

Roots come first, each with its replies nested under `replies`. A reply uses the same fields, sets
`parentId` to its root's id, inherits the root's `anchor` and `quotedText`, and never nests further,
so its own `replies` is always empty. `resolvedAt` is an ISO timestamp or `null`. A Doc root
carries its `tabId`; a scene root also carries `orphaned` when its node left the scene.

### `artifact_add_comment`

Input `{ artifactId, anchor, body, tabId? }`, returns `{ id }`. The quote lives inside the anchor as
`quotedText`, never as a separate top-level field. `tabId` defaults to `main` on a Doc artifact and is refused
on other kinds.

| Rule   | Value                                                                     |
| ------ | ------------------------------------------------------------------------- |
| `body` | non-blank, at most 4000 Unicode characters                                |
| quote  | non-empty, at most 2000 Unicode characters, must match the current source |
| anchor | a discriminated anchor validated against the current draft or source      |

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
      "artifactId": "…",
      "artifactTitle": "Budget",
      "interventionKey": "intervention:mcp-batch-1",
      "kinds": ["mention", "assignment"],
      "count": 2,
      "unreadCount": 1,
      "latestAt": "2026-12-21T05:02:00.000Z",
      "readAt": null,
      "events": [
        {
          "id": "…",
          "kind": "mention",
          "actorId": "…",
          "actorKind": "agent",
          "actorName": "Ana",
          "surface": "mcp",
          "target": { "commentId": "…" },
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

## Doc tools

The sixteen Doc tools read and change one structured `doc` draft. The draft is a format 2 tree of
tabs, nodes, attributes and marks; there is no legacy format and nothing degrades to Markdown, which
is only the exchange projection. Passing a stored draft whose `formatVersion` is not 2 answers
`validation` / `version_mismatch` and never converts it.

### Doc content model

A Doc draft is a tabbed tree of typed blocks with a stable `nodeId` on every node (`n_` plus 32
hex digits): paragraphs, headings 1 to 6, blockquotes, callouts (`info`, `warning`, `error`, `success`,
`note`, `custom`), toggles, bullet and ordered lists, task lists, code blocks, Mermaid diagram blocks,
math blocks, tables with typed columns (`text`, `number`, `checkbox`, `date`, `select`, `formula` and
formula aggregates `sum`, `count`, `avg`, `min`, `max`), image nodes that name an authorized asset by
SHA-256, dividers and inserted indexes. Inline nodes are text with marks (`bold`, `italic`, `underline`,
`strike`, `highlight`, `subscript`, `superscript`, `code`, `link`), `mathInline`, `internalRef`, `date`,
`mention`, `localSelect` and `hardBreak`. Table formulas support `[key]` references, unary `+` and
`-`, binary `+`, `-`, `*`, `/`, parentheses, and `SUM`, `COUNT`, `AVG`, `MIN`, `MAX`, `ROUND` and
`ABS`; Mermaid supports flowchart and sequence diagrams; math accepts the bounded LaTeX subset the
renderer supports. Limits live in `DOC_V2_LIMITS` and are listed under [Limits](#limits).
[The Docs page](/docs/artifacts/markdown/) describes the block model, formula grammar, diagram and
math support, image rules and permissions for people; `packages/domain/src/doc.ts` owns the schema.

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
`observedBytes`. `mode: "markdown"` is the explicit B7 projection `{ markdown, losses }` for the whole tab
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
Doc B2 operations on `nodeId` or `path` (`insert_nodes`, `move_node`, `copy_node`, `replace_node`,
`delete_node`, `set_attrs`, `replace_range`, `format_range`, `split_node`, `merge_nodes` and the table
row/column operations) and two Markdown operations: `insert_markdown` (`parent`, `index`, `markdown`)
and `replace_markdown` (`node`, `markdown`), which convert the snippet through the B7 GFM adapter with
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

`document_create` creates a structured Doc from Markdown or another supported exchange format for
whole-document imports; it carries no viewer `url` and defaults to `kind: "doc"`. New Docs written
progressively start with `artifact_generation_start` and are delivered through `document_apply`.

### `document_history`, `document_version_create` and `document_restore`

`document_history` lists automatic and named versions, published revisions and block protection
changes with actor and channel. Filters narrow by `kind` (`named`, `automatic` or `protection`), `tabId`,
`surface`, `authorKind`, `authorId`, `from`, `to` and `search`; `versionId` returns that version's tabs
and states for copying. `document_version_create` saves a named version of every format 2 tab without
changing content or sequence. `document_restore` restores a named, automatic or published format 2
version at `document`, `tab`, `section`, `block` or `cell` scope as a new automatic version, keeps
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
the shared room authority that serializes writers per artifact, persists once and broadcasts the new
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

## Scene tools

A `canvas` or `deck` artifact renders a **scene**: versioned JSON. A `deck` scene is frames with nodes,
ordered as slides. A `canvas` scene in format 2 adds **pages**, and each artboard frame carries its own
`html` and `mode` instead of pointing at another artifact, so the scene holds the whole Design. Both
shapes keep the **canvas level**: the loose nodes that belong to no frame and paint on the page itself.
The scene shape, limits and validation rules are on [Canvas](/docs/artifacts/canvas/).

A new Design is created through `artifact_generation_start`, the required primary creation path for a
new markdown document or canvas; its pending canvas reservations are delivered through `scene_apply`
`add_frame` on the same artifact. A deck, an imported canvas or a legacy whole-canvas revision arrives
as artifact bytes (`artifact_write` or `artifact_commit` with `kind: "canvas"` or `kind: "deck"` and
the scene JSON as its content), and the three tools below work on the current draft of that artifact. `scene_apply` is the only writer. Any other artifact kind refuses with `wrong_kind` /
`artifact_is_not_a_canvas` and its `kind`, and stored bytes that are not a valid scene refuse every scene
read with `invalid_scene`, the failing `path` and the engine's reason (`malformed_scene`,
`unknown_node_type`, `duplicate_id`, `unsupported_property`, `too_deep`,
`node_limit`, `frame_limit`, `missing_format_version` or `unsupported_format_version`).

### `scene_outline`: the frame index

Input `{ artifactId }`. Returns the pages and frames with their bounds, never the node bodies or the HTML, plus the loose-node count:

```json
{
  "artifactId": "6f1c3f2e-8f4a-4a1d-9d0e-6b0f3a2c9d11",
  "revisionId": "0b7d9c31-2a4e-4d6f-8a19-3c5e7f2b1d84",
  "seq": 4,
  "formatVersion": 2,
  "frameCount": 1,
  "looseNodeCount": 0,
  "pageCount": 1,
  "pages": [{ "id": "flow", "name": "Booking flow", "frameCount": 1, "noteCount": 0 }],
  "frames": [
    {
      "id": "pick-time",
      "name": "Pick a time",
      "nodeCount": 0,
      "htmlBytes": 2528,
      "bbox": { "x": 0, "y": 0, "w": 390, "h": 844 }
    }
  ],
  "guides": null
}
```

An artboard whose HTML travels inside the scene adds `htmlBytes`, the size of that HTML, and never
its body; `scene_read` is what delivers the HTML itself. `bbox` is the union of the frame's node
boxes in scene coordinates, so an empty frame or an inline artboard reports its own rectangle. `looseNodeCount` is how many nodes sit on the canvas level, the ones that belong to no frame;
the frame entries are unchanged by their presence. The frame ids it returns are what `scene_read`
accepts; `seq` is the sequence `scene_apply` takes as `baseSeq`.

### `scene_read`: one frame, or the canvas level

| Field         | Type    | Required | Rules                                                                                 |
| ------------- | ------- | -------- | ------------------------------------------------------------------------------------- |
| `artifactId`  | string  | yes      | 1–100 characters                                                                      |
| `frameId`     | string  | no       | 1–200 characters; omit it to read the loose nodes                                     |
| `nodeIds`     | array   | no       | 1–200 node ids; omitted reads every node                                              |
| `includeHtml` | boolean | no       | `false` omits an inline artboard's HTML; `true` delivers it even past the read window |

With a `frameId`, one frame comes back:

```json
{
  "artifactId": "6f1c3f2e-8f4a-4a1d-9d0e-6b0f3a2c9d11",
  "revisionId": "0b7d9c31-2a4e-4d6f-8a19-3c5e7f2b1d84",
  "seq": 4,
  "frame": {
    "id": "checkout",
    "name": "Checkout",
    "x": 0,
    "y": 0,
    "w": 375,
    "h": 812,
    "bbox": { "x": 24, "y": 32, "w": 327, "h": 168 },
    "nodeCount": 1,
    "nodes": [{ "id": "title", "type": "text", "x": 24, "y": 32, "w": 200, "h": 32, "text": "Checkout" }]
  }
}
```

An inline artboard frame (a v2 Design) answers metadata instead of nodes, because its HTML can be up
to 1 MiB: `mode`, `htmlSha256` (the sha256 hex of the HTML) and `htmlBytes`, plus `html` itself. The
HTML comes with the frame only when it fits the 65,536-byte read window; `includeHtml: true` delivers
it anyway and `includeHtml: false` always omits it, so an agent can inspect a proposal without paying
for its body and then ask for the bytes. Nothing else is read: an inline artboard never resolves a
source artifact.

A v1 artboard frame answers its reference and its resolved state instead of nodes: `source` is
`{ artifactId, revisionId, mode }`, and `sourceState` adds the pinned `revisionNumber`, `status`
(`ready`, `unavailable`, `missing` or `not_html`) and the latest `currentRevisionId` /
`currentRevisionNumber` of the source page, so an agent can tell whether the proposal it is looking
at is the newest one without a second guess. A state the reader cannot resolve never fails the read:
the frame comes back with the source it stores and `status: "unavailable"`.

Without a `frameId`, the canvas level comes back as `canvas`, the same envelope the frame read uses:

```json
{
  "artifactId": "6f1c3f2e-8f4a-4a1d-9d0e-6b0f3a2c9d11",
  "revisionId": "0b7d9c31-2a4e-4d6f-8a19-3c5e7f2b1d84",
  "seq": 4,
  "canvas": {
    "nodeCount": 1,
    "nodes": [{ "id": "badge", "type": "rect", "x": 320, "y": 24, "w": 40, "h": 40, "fill": "#f59f00" }]
  }
}
```

`scene_outline` also reports `pageCount`, the `pages` entries with their frame and note counts, and
the `guides` spec (or `null`), so one read tells you how a Design is organized. The canvas level has
no id, name, geometry or `bbox`, because a loose node sits at scene coordinates with nothing around
it. `nodeIds` narrows both replies; an id the chosen level does not hold is `unknown_node`
/ `node_not_in_frame` or `node_not_in_scene` with its `nodeId`.

Node geometry is relative to its frame and `bbox` is absolute; a loose node's geometry is already
absolute scene geometry. One read returns at most **200 nodes** and **65,536 bytes** of frame or canvas
JSON; a wider request refuses with `too_large` / `read_window_exceeds_the_node_cap`
(`{ maxNodes, requestedNodes }`) or `read_window_exceeds_the_byte_cap` (`{ maxBytes, observedBytes }`)
instead of truncating. An absent frame id is `unknown_frame` / `frame_not_in_scene`.

### `scene_system`: tokens and reusable components

Input `{ artifactId }`. Answers the Design's shared system, and who uses it, so a change to the common
definition can be judged before it is made:

```json
{
  "artifactId": "6f1c3f2e-8f4a-4a1d-9d0e-6b0f3a2c9d11",
  "revisionId": "0b7d9c31-2a4e-4d6f-8a19-3c5e7f2b1d84",
  "seq": 4,
  "formatVersion": 1,
  "tokens": [{ "id": "primary", "kind": "color", "name": "Primary", "value": "#ff6a2b" }],
  "css": ":root{--af-color-primary:#ff6a2b}",
  "components": [
    {
      "id": "card",
      "name": "Card",
      "entries": [{ "selector": "#card-title", "textHint": "", "style": { "color": { "token": "primary" } } }],
      "usedBy": [{ "frameId": "checkout", "frameName": "Checkout" }]
    }
  ],
  "dangling": []
}
```

`kind` is `color`, `font-size` or `spacing`, and each value keeps the range every element override
already has: a colour the bridge accepts, a font size from 6 to 200, a spacing from 0 to 96. `css` is
the declaration the sealed bridge injects in every artboard of the Design, so a source page that opts
into `var(--af-color-primary)` follows the system; a page that does not is styled only where a component
or an element override names a token. `usedBy` is the usage registry: the artboards of this scene that
bound each component, by `frameId` and name. `dangling` lists artboards that name a component the system
no longer declares; they render as if it applied nothing. A Design with no system answers `tokens: []`,
`components: []`, `dangling: []` and `css: ""`, and any artifact kind that is not a canvas refuses with
`wrong_kind`.

### `scene_apply`: one atomic batch of operations

| Field            | Type    | Required | Rules                                                                       |
| ---------------- | ------- | -------- | --------------------------------------------------------------------------- |
| `artifactId`     | string  | yes      | 1–100 characters                                                            |
| `baseSeq`        | integer | yes      | ≥ 0, must equal the sequence you read                                       |
| `idempotencyKey` | string  | yes      | 1–100 characters; the same key applies once                                 |
| `ops`            | array   | yes      | 1–50 operations, applied in order                                           |
| `generation`     | object  | no       | optional progressive generation block: `{ sessionId, nextIntent?, close? }` |

Each operation is one of:

| Op                    | Fields                                                                                                                                                                                                                                   |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `add_frame`           | `frame` with `id`, `name`, `x`, `y`, `w`, `h` and either `nodes` or `html` + `mode`, optional `page`, `locked` and `delivery`                                                                                                            |
| `update_frame`        | `id`, and `props` with any of `name`, `x`, `y`, `w`, `h`, `html`, `mode`, `page`, `locked`, `delivery`                                                                                                                                   |
| `remove_frame`        | `id`                                                                                                                                                                                                                                     |
| `reorder_frame`       | `id`, and `index` in the global frame order (`0` is first, the last index the last in `scene_outline.frames`); moves a frame with nodes or HTML, including a locked one, keeps its geometry, metadata and page, and reorders deck slides |
| `add_node`            | `frameId`, and `node` with `id`, `type`, `x`, `y`, `w`, `h` and its fields                                                                                                                                                               |
| `update_node`         | `id`, and `props` with any node property except `id`                                                                                                                                                                                     |
| `move_node`           | `id`, `x`, `y`, optional `w` and `h`                                                                                                                                                                                                     |
| `reorder_node`        | `id`, and `index` inside its frame (`0` is the back, the last index the front)                                                                                                                                                           |
| `remove_node`         | `id`                                                                                                                                                                                                                                     |
| `add_canvas_node`     | `node` with `id`, `type`, `x`, `y`, `w`, `h` and its fields, added to the canvas level                                                                                                                                                   |
| `update_canvas_node`  | `id`, and `props` with any node property except `id`, plus `page` and `annotation`                                                                                                                                                       |
| `move_canvas_node`    | `id`, `x`, `y`, optional `w` and `h`                                                                                                                                                                                                     |
| `reorder_canvas_node` | `id`, and `index` on the canvas level (`0` is the back, the last index the front)                                                                                                                                                        |
| `remove_canvas_node`  | `id`                                                                                                                                                                                                                                     |
| `add_page`            | `page` with `id` and `name`, appended to the design pages                                                                                                                                                                                |
| `update_page`         | `id`, and `props` with `name`                                                                                                                                                                                                            |
| `remove_page`         | `id`; refuses with `page_not_empty` while a frame or note still belongs to it, and with `last_page` for the last page of a v2 Design                                                                                                     |
| `reorder_page`        | `id`, and `index` in the page order (`0` is first)                                                                                                                                                                                       |
| `set_system`          | `system` with `tokens` and `components`, or `null` to remove it                                                                                                                                                                          |
| `set_scene_delivery`  | `delivery` with `startFrameId` and `notes`, or `null` to remove it                                                                                                                                                                       |
| `apply_component`     | `frameId` of an artboard, and `componentId` of a component the scene declares                                                                                                                                                            |
| `remove_component`    | `frameId`, and the `componentId` to unbind from that artboard                                                                                                                                                                            |
| `replace_scene`       | `scene`: the escape hatch that replaces the whole scene, which must keep the document format version                                                                                                                                     |

An artboard is either a frame with `nodes` or an artboard whose HTML travels inside the scene
(`html`, a non-empty UTF-8 document, plus `mode`: `fixed` or `fluid`), never both. `html` and `mode`
are accepted only by a v2 scene: on a v1 scene they refuse with `legacy_format`; a frame that names
both `html` and `nodes` refuses with `artboard_html_conflict`; an empty or ill-formed `html` refuses
with `invalid_artboard_html`; one artboard over 1 MiB refuses with `artboard_html_too_large` and a
scene whose HTML passes 8 MiB with `artboard_total_too_large`. `props.page` moves an artboard between
pages, and `apply_component` on an inline artboard stores the html digest in its overrides.

Node types and their extra fields are `rect` (`fill`, optional `radius`), `text` (`text`, optional
`style`), `image` (`assetId`) and `path` (`d`, optional `fill`, `stroke`, `strokeWidth`). Geometry is
relative to the frame origin, a node may sit outside its frame at any coordinate, and a batch applies
in order. The `_node` operations address a node inside one frame; the `_canvas_node` operations address a
loose node on the canvas level, whose geometry is scene coordinates and whose order is the canvas
painting order. The five canvas operations are the only way to create, move, restack or delete that
level.

A Design also organizes its artboards into **pages** and carries workspace annotations that never
reach the prototype:

- A frame takes an optional `page`, the id of a declared `pages` entry, and an optional `locked`.
  While `locked` is true, the engine compares every locked frame of the base scene with the final
  one: a changed position, size, name, `source`, node set or node geometry (or a missing frame)
  refuses **the whole batch** with `frame_locked` and its `frameId`, writes nothing, and applies to
  any batch including `replace_scene`, the canvas save and every HTTP or MCP path that uses the
  engine. Text, fill and style updates stay allowed, and assigning the frame to another page is not
  a protected change. Unlocking is explicit: `update_frame` with `locked: false` is accepted, but
  moving or removing the frame or its nodes needs a later batch: the same batch that unlocks and
  moves is refused. Reordering a frame globally with `reorder_frame` is not a protected change: it
  keeps its geometry, metadata and page and is allowed while the frame is locked. A `replace_scene`
  that copies the document without touching the locked frame is accepted. Content with no `page`
  belongs to the first declared page, so a design without `pages`
  behaves as a single surface, and `remove_page` refuses with `page_not_empty` while the first page
  still holds that implicit content.
- A canvas-level node takes an optional `page` and an optional `annotation`: `kind` is `title` or
  `note`, and `targets` lists the frame ids the annotation explains. A `title` always targets at
  least two artboards; a `note` may target any number, including none. Annotations are hidden in
  Play, and they are never allowed inside a frame. Removing a frame a title explains
  refuses with `invalid_annotation` until the title is retargeted, so the batch never prunes targets
  silently.
- An **artboard** frame takes an optional `isInteractive` boolean that declares the artboard meant to
  be used, not only looked at. It is a mark and never a gate: an absent flag reads as `false`, the
  viewer still offers Play on every artboard, and the flag only drives the `Interactive` mark on the
  artboard bar. It exists on v2 artboard frames only, so `isInteractive` on a node frame or a value
  that is not a boolean refuses with `invalid_interactivity` and its `frameId`, and a v1 scene never
  carries one. Nothing is migrated: `scene_read` answers the flag on the frames that declare it and
  an absent flag stays absent instead of being written back as `false`.
- A Design records what a handoff carries: a frame takes an optional `delivery` of `approved` or
  `exploratory`, and the scene takes an optional `delivery` with `startFrameId` (the frame a
  reviewer opens first, which must name a marked frame of the same scene) and `notes`, at most 2000
  characters. `set_scene_delivery` stores the handoff or removes it with `null`, and
  `update_frame` with `props.delivery` marks one frame or clears it with `null`. A scene delivery
  naming a frame the scene does not hold refuses with `invalid_delivery` and its `frameId`, and one
  naming a frame with no mark, or clearing the mark of the start frame, refuses with
  `delivery_start_frame_unmarked` and its `frameId`, so no batch ever leaves a dangling start frame
  and a start is never silently replaced by another proposal. A frame with no mark is undecided: `scene_outline`
  answers `delivery` on the frames that declare one and, once the design marks a delivery, the
  handoff with its start frame, notes, the tally of approved, exploratory and undecided frames and
  `summary`, the same portable, deterministic text an export embeds, so a textual client can
  restate the delivery without the scene JSON. A design that never marks a delivery keeps exactly
  the reply it answered before. Exporting the copy is an editor action outside MCP:
  `GET /api/artifacts/:id/delivery` answers the manifest and the summary as JSON and
  `?format=html` downloads the sealed copy, both refusing a reader with `forbidden`.
- The scene takes an optional `guides` spec: `kind` (`columns`, `rows` or `grid`), `count` (1–24),
  optional `gutter`, `margin` and `color`. Guides are an overlay for the viewer only; they never
  change node geometry and never appear in Play or an export.
- The Design carries an optional **design system**: `tokens` (at most 60) and `components` (at most
  24). A token is `{ id, kind, name, value }` with `kind` `color`, `font-size` or `spacing`, a slug id
  and a value inside the range element overrides already allow, so no arbitrary CSS and no URL ever
  enters the bridge. A component is `{ id, name, entries }` with at most 20 entries, each an element
  locator (`selector` or `textHint`) and the same style fields an override carries. `set_system`
  replaces the whole system or removes it with `null`, `apply_component` binds one component to an
  artboard frame and `remove_component` unbinds it; a frame that is not an artboard refuses with
  `invalid_source`. A token inside a style is written `{ "token": "<id>" }` and resolves when the
  artboard renders, so changing a token reaches every proposal that references it while the source
  HTML and its revisions stay untouched. A component is a preset applied by the sealed bridge, never
  shared markup: an element edit stored on one proposal wins over the preset for the style properties
  it sets and keeps the rest of the preset for that element, which is how a local adjustment survives a
  change to the common definition while the common definition still updates everything the local edit
  does not fix. Removing a token strips the references it leaves behind, the way removing a component
  unbinds its instances. An entry that names a token the system no longer declares applies nothing for
  that field instead of guessing a value.

```json
{
  "artifactId": "6f1c3f2e-8f4a-4a1d-9d0e-6b0f3a2c9d11",
  "baseSeq": 4,
  "idempotencyKey": "checkout-move-card-1",
  "ops": [
    { "op": "update_node", "id": "title", "props": { "text": "Checkout, faster" } },
    { "op": "move_node", "id": "card", "x": 24, "y": 720 }
  ]
}
```

```json
{
  "artifactId": "6f1c3f2e-8f4a-4a1d-9d0e-6b0f3a2c9d11",
  "baseSeq": 4,
  "seq": 5,
  "applied": 2,
  "replayed": false,
  "publish": "published",
  "publishFailure": null,
  "published": true,
  "revisionId": "5c2b9a17-6d4e-4f0a-8b31-2f7d61c4e9a2",
  "publishedSeq": 5,
  "boxes": [
    { "id": "title", "frameId": "checkout", "x": 24, "y": 32, "w": 200, "h": 32 },
    { "id": "card", "frameId": "checkout", "x": 24, "y": 720, "w": 327, "h": 120 }
  ],
  "violations": []
}
```

`boxes` carries the absolute box of every node the batch touched, in scene order, so the result can be
judged without pixels. Every box names the `frameId` it sits in, so a loose canvas node is reported in no
box at all: it has no frame, and its geometry is already absolute scene geometry. Read the canvas level
with `scene_read` and no `frameId` to see the loose nodes a batch added or changed. `violations` is the
scene engine's report on the final scene and is empty today, because a batch that would leave an invalid
scene refuses instead of being applied.

The failure contract is the one `document_apply` has: `concurrent_edit` with `currentSeq` for a stale
`baseSeq`, and `invalid_operation` with `opIndex`, `currentSeq` and the named reason, the scene unchanged.
The named reasons are `unknown_frame`, `unknown_node`, `invalid_arguments`, `non_finite_number`,
`non_positive_size` and the scene validation reasons listed above. The same `idempotencyKey` replays the
same `seq` once. A batch publishes as it applies, so the person sees the change at once: `publish` is
`published`, `revisionId` names the revision the viewer serves and `publishedSeq` equals `seq`. A batch
whose snapshot could not be written answers `failed` with `publishFailure`, and the change stays saved in
the draft without being visible. `pending` appears only while a person's own edits are not yet frozen. A
replay applies nothing and answers the revision the batch already published. The answer also carries
`url`, the absolute link that opens the Design, so a textual client can open what the batch reports.

A live artboard is created or repinned through this tool: `add_frame` or `update_frame` with
`source: { artifactId, revisionId, mode }` (`mode` is `fixed` or `fluid`; `source: null` clears it).
The reference belongs to the frame and no user, so pointing at a page grants nobody access: the
Design revalidates read access every time it is opened. Publishing a newer revision of the page does
not change the artboard; repinning is one explicit `update_frame` for that frame alone.

## Assets

A scene node of type `image` carries an `assetId` and no bytes: the picture is uploaded once, stored by
its digest and referenced from as many artifacts as need it. `asset_upload` is the only tool that stores
it.

### `asset_upload`: store one raster image

| Field           | Type   | Required | Rules                                                                  |
| --------------- | ------ | -------- | ---------------------------------------------------------------------- |
| `artifactId`    | string | yes      | canonical lowercase UUID of an artifact you own                        |
| `contentType`   | string | yes      | 1–200 characters; `image/png`, `image/jpeg`, `image/webp`, `image/gif` |
| `contentBase64` | string | yes      | the image bytes, base64                                                |

```json
{
  "artifactId": "6f1c3f2e-8f4a-4a1d-9d0e-6b0f3a2c9d11",
  "contentType": "image/png",
  "contentBase64": "iVBORw0KGgoAAAANSUhEUgAAASwAAAEsCAYAAAB5fY51AAAAAXNSR0IArs4c6QAAIABJ…"
}
```

```json
{
  "sha256": "9a3f5c1d7e0b2468ac9f1e3d5b7c20468a0e2f4b6d8c0a2e4f6b8d0c2e4a6f8b",
  "sizeBytes": 18432,
  "contentType": "image/png"
}
```

The reply's `sha256` is the digest a scene's `image` node names as its `assetId`, so the same picture is
stored once however many nodes point at it. The server decodes and hashes the bytes itself: re-sending
identical bytes answers the same digest and stores no second object. Content types are trimmed and
lowercased; **svg is refused on purpose** with `unsupported_content_type` / `content_type_not_raster`,
because it is a document that can carry script. The payload is capped at **1,569,792 raw bytes**
(1,533 KiB), the most a 2 MiB MCP request body can carry once base64 and the envelope are counted,
and a bigger image is `too_large` with `{ maxBytes, maxEncodedChars, encodedChars }`: downscale it rather
than send it. A failed store is `artifact_unavailable` / `asset_storage_failed`; an `artifactId` that is
not a canonical UUID is `invalid_artifact_id`, and a missing, foreign or deleted one is `not_found` or
`gone`.

## Error kinds

| `error`                    | Typical cause                                                                                      |
| -------------------------- | -------------------------------------------------------------------------------------------------- |
| `invalid_token`            | the access token carries no subject                                                                |
| `insufficient_scope`       | the token lacks the scope the tool needs; the message names it                                     |
| `validation`               | an argument the schema accepted is invalid for the operation                                       |
| `invalid_artifact_id`      | `artifactId` is not a canonical lowercase UUID                                                     |
| `not_found`                | missing or foreign artifact, upload, revision or chunk                                             |
| `gone`                     | the artifact is soft-deleted                                                                       |
| `conflict`                 | declaration, payload, status, kind or storage state disagrees                                      |
| `expired`                  | the staging upload is past its TTL                                                                 |
| `too_large`                | a cap is exceeded; `maxBytes` is included when known                                               |
| `digest_mismatch`          | bytes do not hash to the declared or recorded digest                                               |
| `chunk_unavailable`        | a staged chunk is missing or fails its recorded digest                                             |
| `wrong_kind`               | a Doc tool on a non-Doc artifact, or a scene tool on a non-scene one                               |
| `not_valid_utf8_markdown`  | the bytes cannot be valid UTF-8 text                                                               |
| `concurrent_commit`        | the compare-and-set pointer moved (`artifact_write`, `artifact_commit`)                            |
| `concurrent_edit`          | the revision pointer or draft sequence moved (`document_apply`, `document_restore`, `scene_apply`) |
| `invalid_operation`        | a document, Docs or scene operation was refused; `opIndex` or the reason names it                  |
| `invalid_scene`            | the stored canvas bytes are not a valid scene; `path` names the failure                            |
| `unknown_frame`            | a frame id the scene does not hold                                                                 |
| `unknown_node`             | a node id the scene does not hold                                                                  |
| `nothing_to_publish`       | `document_publish` with no operations pending                                                      |
| `unsupported_content_type` | `asset_upload` with a type that is not png, jpeg, webp or gif                                      |
| `artifact_unavailable`     | the asset store failed; retry the upload                                                           |
| `comment_not_found`        | unknown or foreign `commentId`                                                                     |
| `nested_reply`             | replied to a reply                                                                                 |
| `reply_is_not_root`        | resolved or reopened a reply                                                                       |
| `unknown_topic`            | `howto` with a topic id the server does not document                                               |
| `doc_invalid`              | a Docs tree or operation failed validation; `pointer` and `nodeId` name the spot                   |
| `unavailable`              | a capability this deployment did not wire, such as the Docs write transport                        |
| `storage`                  | a storage write failed; retry the chunk or the commit                                              |
| `error`                    | an unexpected transaction failure; not retryable as a conflict                                     |

## Limits

| Limit                                                      | Value                                                                                             |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| One `artifact_write` call                                  | 1,048,576 decoded bytes (1024 KiB)                                                                |
| Largest artifact                                           | 16,777,216 bytes (16 MiB)                                                                         |
| Largest staged chunk                                       | 1,048,576 decoded bytes, indices `0`–`15`                                                         |
| `contentBase64` length                                     | at most 1,398,104 characters                                                                      |
| Staging TTL                                                | 60 minutes from upload creation                                                                   |
| One `document_create` call                                 | 1,048,576 decoded bytes                                                                           |
| Operations per `document_apply` call                       | 50                                                                                                |
| One `document_read` window                                 | 50 entries or blocks, and 65,536 bytes (262,144 bytes of projected Markdown)                      |
| Docs document                                              | 25,000 nodes, depth 32, 4,194,304 bytes, 1,048,576 text bytes                                     |
| One Docs table                                             | 500 rows, 32 columns, 64 tables per document                                                      |
| One Docs formula                                           | 512 characters, 128 tokens, 32 nested levels                                                      |
| One Docs code or Mermaid source                            | 131,072 bytes; Mermaid 200 nodes or participants, 400 edges, depth 8                              |
| One Docs math source                                       | 8,192 bytes, 32 nested levels, 512 nodes                                                          |
| Docs images                                                | 256 per document, each asset 2,097,152 bytes, width 1 to 8,192 pixels (editor clamps 32 to 8,192) |
| Operations per `document_apply` or `document_suggest` call | 50                                                                                                |
| Document snapshot                                          | every 100 pending operations or ten minutes; `document_publish` forces one                        |
| Scene revision                                             | one per `scene_apply` batch, published when the batch applies                                     |
| One `document_export` reply                                | 16,777,216 rendered bytes (16 MiB)                                                                |
| One `scene_read` window                                    | 200 nodes or 65,536 bytes of frame or canvas JSON                                                 |
| Operations per `scene_apply` call                          | 50                                                                                                |
| Tokens per design system                                   | 60                                                                                                |
| Components per design system                               | 24                                                                                                |
| Element presets per component                              | 20                                                                                                |
| Components bound to one artboard                           | 8                                                                                                 |
| One `asset_upload` payload                                 | 1,569,792 raw bytes (2,093,056 base64 characters)                                                 |
| Comment body / quote                                       | 4000 / 2000 Unicode characters                                                                    |
| MCP request body                                           | 2 MiB                                                                                             |

The single-call cap and the artifact cap are different limits on purpose:
`artifact_write` keeps one tool argument bounded to a single chunk, while an artifact itself may
grow to 16 MiB through [the chunk stream](/docs/api/mcp-transfers/). The instance-wide caps
are collected on [Limits](/docs/api/limits/).

## What the tools cannot do

There is no tool to list, search, share or delete artifacts, and none to create, revoke or read a public
link: those are dashboard actions, so an agent can never widen access to an artifact on its own.
`document_publish` is not a share: it freezes a document's own draft into a revision that the viewer and
any existing link already serve. No tool lists revisions either; `artifact_get` with `metadataOnly` reads
the metadata of one revision, and nothing enumerates them.

Canvas and deck editing is by operation only. `scene_apply` is the one writer, and it addresses frames
and nodes by id, so every edit needs the id a `scene_outline` or `scene_read` returned. The canvas level
is addressed the same way: a loose node id comes from `scene_read` with no `frameId`, and the five
`_canvas_node` operations create, change, restack and delete it. Scene bytes
carry no image data: `asset_upload` stores the picture once, by digest, and an `image` node names that
digest as its `assetId`.

Uploads also expose no abort or cleanup tool: an abandoned upload expires after the TTL.

`document_export` only renders outwards: no tool imports a Markdown, Word, PDF or HTML file back into a
document, so a file a client produces is not evidence of what the draft holds.

## Next

- [Staged transfers and compare-and-set commits](/docs/api/mcp-transfers/) for content above
  1 MiB.
- [Connect an agent](/docs/connect/mcp/) for client configuration and sign-in.
- [Artifacts and revisions](/docs/use/how-it-works/) for the model behind these tools.
