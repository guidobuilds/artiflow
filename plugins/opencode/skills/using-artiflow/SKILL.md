---
name: using-artiflow
description: What Artiflow is and what it can and cannot do as a platform. Load when the user asks about Artiflow's capabilities, how artifacts are managed or shared, auth and scopes, or before deciding how to fulfil a request that involves the platform — it maps every capability the platform offers and every one it deliberately does not. The tool contract is in the server's howto topics and the working flow is in creating-artifacts.
---

# Using Artiflow — the platform and its capabilities

Generated from `skills/using-artiflow/SKILL.md` by `bun run skills:build`; edit the canonical skill, never this file.

Native tools served by the OpenCode plugin: `artiflow_get`, `artiflow_get_markdown`, `artiflow_edit_lines`, `artiflow_list_comments`, `artiflow_resolve_link`, `artiflow_write`, `artiflow_write_file`, `artiflow_generation_start`, `artiflow_generation_get`, `artiflow_generation_update`, `artiflow_document_apply`, `artiflow_document_v2_read`, `artiflow_document_v2_apply`, `artiflow_add_comment`, `artiflow_reply_comment`, `artiflow_resolve_comment`, `artiflow_unresolve_comment`, `artiflow_scene_outline`, `artiflow_scene_system`, `artiflow_scene_read`, `artiflow_scene_apply`, `artiflow_howto`, `artiflow_viewer_url`.

Use these names only; tool names from other harnesses do not exist here.

The plugin opens created Artiflow artifacts for the person itself: in its integrated viewer panel on OpenCode Desktop, or in the system browser when no Desktop GUI is attached. The plugin never delegates opening to you: never open an Artiflow link yourself in the plugin, keep delivering and never wait for the page to load.

Artiflow holds self-contained artifacts — **Pages** (interactive HTML), **documents** (markdown),
**Designs** (canvases) and **decks** — and everything it does beyond writing is reading, sharing,
linking, editing and deleting.

This skill maps what the platform offers. For how to do the work, load `creating-artifacts`; for what
the tools accept and refuse, call `howto` (topics `artifacts`, `documents`, `scenes`,
`artboard-editing`, `design-system`, `comments`, `replies`).

## The capabilities

**Create — tools only.** Agents write through the tools the server registers, and nothing else writes
artifact bytes: there is no upload form and no dashboard route that accepts them. A NEW Doc or Design
(`kind: "markdown"` or `kind: "canvas"`) starts with the required progressive generation session as
soon as its title and kind are known, before drafting, researching or waiting for a plan:
`artiflow_generation_start`, `artiflow_generation_get` and `artiflow_generation_update` create the
artifact with its required `idempotencyKey` and maintain one plan of single-use reservations (omit
`outline` while unknown, never `[]`; append later with `artiflow_generation_update`), and the delivery
batch (`artiflow_document_apply` for markdown or `artiflow_scene_apply` for canvas) carries `generation` with
`nextIntent` and `close` on the same artifact as each section or screen becomes ready; close on the
last batch and respect delivered content and the person's edits. Topic `progressive` holds the flow and
the call model. A Page and a deck are written whole with `artiflow_write` (a deck is read with
`artiflow_scene_outline` and `artiflow_scene_read` and edited with `artiflow_scene_apply`, as is an existing Design, import or
legacy revision); `artiflow_get` reads revisions, `artiflow_get_markdown` and `artiflow_edit_lines`
read and patch a markdown document by line, and the document tools read, edit, propose, publish and
export it by block, which is how existing documents, imports and legacy revisions change. A successful new Doc or Design start handles its link as
`creating-artifacts` and topic `progressive` say; other calls that return a link do not ask you to
open it.
Comments are read and written with the comment tools. Which tool takes what, and what it refuses, is in
the `howto` topics. A Docs v2 format 2 draft is read and changed with `artiflow_document_v2_read` and
`artiflow_document_v2_apply` after reading `howto` topic `structured-docs`; its history and suggestion tools
serve the same tree, while a format 1 legacy Markdown draft keeps the document tools and Markdown
remains the exchange projection.

**Rename — never re-upload.** A title changes in one call without a new revision, so renaming never
rewrites the bytes the person already saw.

**Read revisions.** Every artifact keeps its revisions: reads are byte-exact and pinned reads answer
an older revision, and a write can compare the revision it read against the current one instead of
overwriting whatever arrived in between. A markdown document can hold several tabs, each with its own
draft and published revision, so two versions of one document live side by side.

**View by kind.** Every artifact opens in a viewer for its kind: a Page in a sealed sandbox, a
markdown document rendered as GFM and commentable, a Design and a deck as a scene. Public links
render each kind read-only, and the sandbox rules are in `howto` topic `artifacts`.

**Edit — people in the dashboard.** Markdown documents are editable in the browser (WYSIWYG with
autosave, version history and restore) by the owner and by shared editors. Comments anchor to text
selections, support replies and resolve, and are visible to everyone who can read the document.
Designs are editable in the canvas app.

**Library — the dashboard (`/library`).** The signed-in owner sees _Owned_ (up to 100 artifacts,
newest first) and _Shared with me_ (up to 200 granted artifacts, marked with the granting owner's
email, hidden when empty). What the recipient can do follows the grant role.

**Share by email with roles.** The owner grants a registered account access by email. Grants carry a
role: `reader` (default, view only), `editor` (can edit markdown documents) or `commenter` (can
comment). Self-shares and unknown emails are typed errors. The grant appears in the recipient's
_Shared with me_ at once, and revoking it stops future reads.

**Public links.** A link serves the artifact at `/share/<token>` to anyone. The raw token is shown
**once**, at creation — copy it immediately; the list afterwards shows only link ids and timestamps.
Links have no expiry; _rotate_ replaces a token and invalidates the old one; _revoke_ kills it. At
most 200 links are listed per artifact.

**Delete.** Two presses in the dashboard (first arms, second sends). Deletion is a soft delete: the
artifact stops resolving at once for the owner, recipients and public links, and unreferenced blobs
are removed best-effort afterwards. A repeat delete returns `404`.

**Auth — OAuth 2.1 with PKCE and browser consent.** Sign-in and consent in the browser are always
required. Scopes: `artifacts:write` (the mutating
tools), `artifacts:read` (the read tools) and `offline_access` (refresh tokens). Access tokens are
900-second JWTs sent as `Authorization: Bearer` on every request. Refresh tokens rotate
strictly, and replaying a refresh token revokes the whole token family.

## What the platform deliberately does not do

An agent asked for any of these should say so and point to the dashboard or a different tool — not
attempt a call:

- **No list or search tool.** The tools cannot enumerate artifacts; only the dashboard library can.
  Agents must remember the ids from their own write replies.
- **No share, link or delete tool.** Sharing, links and deletion are dashboard-only; no tool exists.
- **No cross-owner access.** Every tool is scoped to the authenticated owner; a foreign id is
  indistinguishable from a missing one.
- **No partial or multi-file uploads.** An artifact is one document of one kind. There is no
  directory upload, and an HTML page changes as a whole new revision. A markdown document and a
  Design are edited in place instead, and a raster image is a separate upload, not a file inside a
  page.
- **No runtime capabilities inside the page.** The viewer grants the page its own script and style
  and nothing else: no network, no storage, no persistence, no backend calls, so interactive
  behavior lives entirely in the page's own code and data.
- **No access-token revocation.** Tokens are short-lived (900 s) self-contained JWTs; revoking a
  refresh token stops future tokens, but issued access tokens stay valid until they expire.
- **No rate limiting on `/share`.** Public links rely on 256-bit unguessable tokens instead.
- **No recipient-visible metadata.** `GET /api/artifacts/:id` is owner-scoped; recipients use the
  shared listing and the viewer route only.

## Known limits (current deployment)

- Two legacy artifacts (`first-artifact`, `i5d-disposable-01`) predate UUID validation and cannot be
  deleted from the dashboard; new artifacts are unaffected.
- Storage errors on the public path are invisible: every miss, including a storage failure, answers
  the same `404`.
- Production cookie hardening is not wired (cookies lack the `Secure` flag); the deployment is
  loopback-local.

## How to behave

- **Pick the door by intent.** Creating or updating content → the tools (`creating-artifacts`), where
  a new Doc or Design starts with the required progressive flow as soon as title and kind are known.
  Sharing, links, deletion, browsing the library → tell the user it happens in the dashboard at
  `/library`.
- **Respect the grant roles.** A shared-with-me artifact can be viewed by a reader, edited (markdown)
  by an editor, and commented on by a commenter or better — and an agent scoped to one owner cannot
  read it at all unless the grant is theirs. The API, not the client, is the permission authority: a
  `403` is final for that action.
- **Treat ids as the agent's memory.** With no list tool, the ids you report to the user after a write
  are the only handle either of you has.
- **Be honest about the sandbox.** If a user asks for an artifact that needs network data, accounts,
  persistence or a backend, explain that Artiflow pages are self-contained by design and help reshape
  the request around what the sandbox allows.
