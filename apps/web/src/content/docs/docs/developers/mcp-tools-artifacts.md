---
title: MCP tools for artifacts and uploads
description: Endpoint contract, scopes, reply shape and the tools that write, read, rename and upload artifacts over MCP.
quadrant: reference
reader: developer
next:
  link: /docs/developers/mcp-tools-docs/
  label: MCP tools for Docs
---

Artiflow registers **40** MCP tools on one endpoint, `POST /mcp`. Sixteen Doc tools work on a structured Doc; sixteen tools move artifact bytes, resolve or label an artifact, manage comments and notifications, or run progressive generation sessions; four tools work on a canvas scene; one announces where an agent is about to write, one draws a canvas or deck for a host viewer, one stores an image by its digest, and one answers the rules on demand.

The other tools are documented in [Docs](/docs/developers/mcp-tools-docs/), [Designs and Decks](/docs/developers/mcp-tools-designs/) and [comments and notifications](/docs/developers/mcp-tools-comments/). Refusal codes are in [Responses, errors and version conflicts](/docs/developers/errors/), and progressive sessions in [Create step by step](/docs/developers/step-by-step/).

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

A successful call returns a text content item holding JSON. Replies built through the shared reply helper also return the same object as `structuredContent`. When a reply carries content written by someone else, it adds a `provenance` field listing those paths and a second text item with the rule for external content. Some replies add `versionState`.

```json
{ "content": [{ "type": "text", "text": "{\"artifactId\":\"...\",\"revisionId\":\"...\"}" }] }
```

`artifact_write` and `artifact_commit` carry `_meta.ui.resourceUri` pointing at the viewer resource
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

A refusal is still a tool result, with `isError: true` and a JSON body of the form
`{ "error": "<kind>", "message": "<reason>", "guide": "refusal.<code>", ...extra }`. Arguments that
fail the declared schema never reach the handler: the reply is a tool result with `isError: true` and a
plain validation message, not that JSON body, so a typed error is always about an argument the schema
accepts but the operation rejects. A tool name the server does not have answers with a JSON-RPC error.

A refused call changed nothing. The body names what was rejected, and `guide` names the `howto` topic
that explains the code, so one `howto` call answers what to do next, for every code the tools emit:
`howto` with `topic: "refusal.concurrent_edit"` returns the meaning of the code, when it happens and the
fix. `recovery`, when it is present, adds the read that rebuilds the call. Send the whole corrected call
again; never resend the same one and never retry blind.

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

The endpoint's `initialize` result, or `server/discover` on protocol revision `2026-07-28`, also carries `instructions`: a short paragraph naming the three
outputs, telling a client to call `howto` with the topic a description it is about to use names
before the first write of that kind, and sending a host with no skill installed to the `workflow`
topic first.

## Skills

The server implements the MCP Skills extension, `io.modelcontextprotocol/skills`. A client that supports
it finds the working flow without installing anything:

| Skill URI                              | Covers                                                  |
| -------------------------------------- | ------------------------------------------------------- |
| `skill://creating-artifacts/SKILL.md`  | which kind to open and the steps for each one           |
| `skill://designing-artifacts/SKILL.md` | the steps for a Design or a deck, from scene to handoff |
| `skill://using-artiflow/SKILL.md`      | what the platform can do and what it leaves out         |

- The extension's list method returns the three entries, each with its frontmatter and the digest and
  size of its files. Its get method returns one entry by URI, and a resource read returns the text.
- Any valid access token for `/mcp` can read them. They need no extra scope.
- The extension is in beta. Some clients read skills only on protocol revision `2026-07-28`, which
  `/mcp` serves next to the earlier ones. Whether a skill is offered, and whether the person has to
  approve it, is up to the client.
- A client without the extension loses no rules: `howto` serves the contract, and its `workflow` topic
  serves the flow.

## Staged transfer tools

The three-tool upload path, with a worked example, is on
[staged transfers](/docs/developers/large-files/). Signature summary:

- `artifact_start_upload`: `declaredSizeBytes` (1-16,777,216), `declaredSha256` (64 lowercase hex),
  optional `title` (1-200) and `uploadId` (1-100, default `upload-<uuid>`). Returns
  `{ uploadId, status, declaredSizeBytes, declaredSha256, expiresAt }`. The same `uploadId` with the
  same declaration is idempotent; a different declaration is `conflict` / `upload_declaration_mismatch`.
- `artifact_put_chunk`: `uploadId`, `chunkIndex` (0-15) and `contentBase64` (1-1,398,104 characters,
  decoding to 1-1,048,576 bytes). Returns `{ uploadId, chunkIndex, sizeBytes, sha256, storageKey }`
  with the digest the server computed itself. Byte-identical retries are idempotent; different bytes
  for an already staged index are `conflict` / `chunk_payload_mismatch`.
- `artifact_commit`: `uploadId`, plus optional `artifactId` (canonical lowercase UUID), `title`
  (1-200), `expectedRevisionId` and `kind` (`"html"`, `"canvas"` or `"deck"`, and a Page when omitted; Docs cannot be committed this way; `"html"` commits a Page and `"canvas"` a Design).
  Returns the six revision keys shown below plus `url`, the link that opens the artifact's viewer.
  The staged stream is verified before any artifact row is written.

## `artifact_write`: one call, text only

The shortest path from content an agent already holds to a published artifact.

| Field                | Type                           | Required | Rules                                                   |
| -------------------- | ------------------------------ | -------- | ------------------------------------------------------- |
| `text`               | string                         | yes      | the whole document; at least 1 character                |
| `kind`               | `"html"`, `"canvas"`, `"deck"` | no       | omit it to create a Page                                |
| `artifactId`         | string                         | no       | canonical lowercase UUID; omit to create a new artifact |
| `title`              | string                         | no       | 1-200 characters                                        |
| `expectedRevisionId` | string                         | no       | present = update that revision; absent = create         |

The server encodes `text` as UTF-8 and measures the bytes: more than **1,048,576 bytes** is refused
with `too_large`, carrying `{ maxBytes, observedBytes }`. Larger or binary content goes through
[the staged transfer](/docs/developers/large-files/).

For a NEW Doc or Design, `artifact_generation_start` is the required primary creation call (see
[Create step by step](/docs/developers/step-by-step/)); `artifact_write` remains for
Pages, decks and canvases. `"doc"` is not an accepted `kind`, so it fails schema validation; create Docs with `artifact_generation_start` or `document_create`.

`canvas` and `deck` artifacts take a scene as their `text`; the [scene tools](/docs/developers/mcp-tools-designs/) then read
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
| `title`              | string | yes      | 1-200 characters, at least one non-whitespace |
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

| Field          | Type    | Required | Rules                                           |
| -------------- | ------- | -------- | ----------------------------------------------- |
| `artifactId`   | string  | yes      | 1-100 characters                                |
| `revisionId`   | string  | no       | that exact revision; omitted = current revision |
| `metadataOnly` | boolean | no       | answer metadata instead of the bytes            |

Returns `{ artifactId, revisionId, kind, sha256, sizeBytes, contentBase64 }`. A Doc also returns `title`, `revisionNumber` and `documentHtml` when the server can render it. With `metadataOnly: true` the reply is `{ artifactId, revisionId, revisionNumber, kind, sha256, sizeBytes, title }`. The bytes are re-read from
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
| `link` | string | yes      | 1-2000 characters; absolute or path |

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
| `artifactId` | string | yes      | 1-100 characters |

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

## Assets

A scene node of type `image` carries an `assetId` and no bytes: the picture is uploaded once, stored by
its digest and referenced from as many artifacts as need it. `asset_upload` is the only tool that stores
it.

### `asset_upload`: store one raster image

| Field           | Type   | Required | Rules                                                                  |
| --------------- | ------ | -------- | ---------------------------------------------------------------------- |
| `artifactId`    | string | yes      | canonical lowercase UUID of an artifact you own                        |
| `contentType`   | string | yes      | 1-200 characters; `image/png`, `image/jpeg`, `image/webp`, `image/gif` |
| `contentBase64` | string | yes      | the image bytes, base64                                                |

```json
{
  "artifactId": "6f1c3f2e-8f4a-4a1d-9d0e-6b0f3a2c9d11",
  "contentType": "image/png",
  "contentBase64": "iVBORw0KGgoAAAANSUhEUgAAASwAAAEsCAYAAAB5fY51AAAAAXNSR0IArs4c6QAAIABJ..."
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
