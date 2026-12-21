---
title: Artifact model
description: The rows, IDs, revision rules and URLs behind every artifact, from the current revision pointer to a pinned public link.
quadrant: explanation
reader: contributor
sidebar:
  order: 3
next:
  link: /docs/internals/pages/
  label: Page artifacts
---

An artifact is one logical object with one owner. Its bytes live in object storage, its metadata and
revision history live in PostgreSQL, and its URL is a stable identifier that survives every new
revision. The schema and the URL rules are shared by every kind, so this page applies whether you are
reading a Page, a document, a Design or a Deck.

## The artifact row

`artifacts` in `apps/api/src/adapters/postgres/db/artifact-schema.ts` is the anchor row. The columns
that matter to a contributor are:

| Column                   | Meaning                                                                                                                           |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| `id`                     | The artifact ID, a canonical lowercase UUID stored as text.                                                                       |
| `ownerId`                | The account that owns the artifact; it references `user.id` and cascades on delete.                                               |
| `title`                  | The display title, or `null` before one is set.                                                                                   |
| `kind`                   | The format chosen at creation. A check constraint limits it to the values in `ARTIFACT_KINDS`.                                    |
| `currentRevisionId`      | The revision the viewer serves by default. It references `artifactRevisions.id` and is set to `null` if that revision disappears. |
| `publishedSeq`           | The last sequence the main tab published; the draft can be ahead of it.                                                           |
| `observedSizeBytes`      | The size the server observed, capped at `MAX_ARTIFACT_BYTES`.                                                                     |
| `deletedAt`              | The soft-delete marker. Reads exclude a row whose value is not `null`.                                                            |
| `createdAt`, `updatedAt` | Timestamps used by the library ordering.                                                                                          |

`apps/api/src/domain/commits.ts` owns the writes. `createArtifactWithRevision` inserts the artifact and
its first revision in one transaction. `setRevisionCas` compares `currentRevisionId` before it inserts
the next revision, so two writers cannot both replace the same head.

## The revision row

`artifactRevisions` is the history. A revision is immutable: no code updates a row after it is inserted,
and restoring an old version inserts the old bytes as a new row.

| Column             | Meaning                                                                                                                           |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| `id`               | The revision ID, a canonical lowercase UUID.                                                                                      |
| `artifactId`       | The artifact this revision belongs to.                                                                                            |
| `tabId`            | The document tab, defaulting to `main`. A Design and a Deck use the main tab.                                                     |
| `revision`         | The revision number within the artifact and tab.                                                                                  |
| `formatVersion`    | The content format version: 1 for a legacy Markdown draft, 2 for Docs v2 (`DOCUMENT_FORMAT_VERSION` and `DOC_V2_FORMAT_VERSION`). |
| `seqFrom`, `seqTo` | The operation sequence range a frozen snapshot covers.                                                                            |
| `sizeBytes`        | The stored byte count, capped at `MAX_ARTIFACT_BYTES`.                                                                            |
| `sha256`           | Lowercase hex SHA-256 of the bytes. A check constraint enforces the shape.                                                        |
| `storageKey`       | The object key in storage.                                                                                                        |
| `blockIndex`       | The block index for a Markdown document, or the scene index for a scene.                                                          |
| `createdAt`        | When the revision was inserted.                                                                                                   |

A unique index on `(artifactId, tabId, revision)` keeps one row per number. `revisionHistory` in
`apps/api/src/domain/revisions.ts` reads the newest rows for one tab and caps the list at
`REVISION_HISTORY_LIMIT` (200).

## IDs, keys and digests

The identifiers are not interchangeable:

| Value                | Shape                    | Source                                                                                                            |
| -------------------- | ------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| Artifact ID          | UUID                     | `randomUUID()` in `writeArtifact` / `createArtifactWithRevision`, or an ID the caller supplies with `artifactId`. |
| Revision ID          | UUID                     | Generated when a revision row is inserted.                                                                        |
| Revision storage key | `artifacts/<uuid>`       | `newRevisionStorageKey()` in `apps/api/src/domain/storage/artifact-store.ts`.                                     |
| Asset storage key    | `assets/<sha256>`        | `assetStorageKey()` in the same file.                                                                             |
| Staging key          | `staging/<sha256>`       | `stagingStorageKey()` in the same file.                                                                           |
| Content digest       | Lowercase hex SHA-256    | Recomputed by `digestOf` before every revision write.                                                             |
| Public link token    | 43 characters, base64url | `generateLinkToken()` in `apps/api/src/routes/sharing.ts`. The database stores only `tokenHash`.                  |

The storage key is an opaque object name. The SHA-256 is the integrity check: `putRevisionAtKey`
recomputes it and refuses a mismatch, and `getRevision` verifies it again after the read.

## One artifact, many revisions

Publishing from an agent, autosaving in the browser and restoring an old version all append a
revision. None of them rewrites an earlier row.

- `artifacts.currentRevisionId` points at the revision a normal read serves.
- The version button in the top bar and the **Version history** list count the same per-tab revision
  numbers.
- Restoring a revision appends its content as a new revision. `restoreDocument` in
  `apps/api/src/domain/documents/service.ts` is the implementation; the restore route is
  `POST /api/artifacts/:id/revisions/:revisionId/restore`.
- A public link shows the current revision unless the link has `pinnedRevisionId` set. A pinned link
  serves that revision, stops following new revisions, and hides comments.
- A write that started from an older revision is refused with the current revision instead of
  overwriting newer work.

## URLs

The instance origin is a placeholder in the table; use your own origin without a trailing slash.

| URL                                                                                             | Serves                                                                                                                                                                                                                                                                                |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `https://artifacts.example.com/` and `/library`                                                 | The signed-in library: artifacts you own and artifacts shared with you.                                                                                                                                                                                                               |
| `https://artifacts.example.com/artifact/<artifactId>`                                           | The browser entry point. Without a session, HTML accepts a login screen (`401`) and other clients keep JSON `401`. With a session it answers `403` denied, `404` missing, or `302` to the surface for the kind; with a bearer token, or with `?embed=1`, it serves the document page. |
| `https://artifacts.example.com/artifact/<artifactId>?revision=<revisionId>`                     | The same entry point pinned to one revision. A malformed or unknown revision answers the version screen with `404`; a bearer token keeps the previous refusal.                                                                                                                        |
| `https://artifacts.example.com/artifact/<artifactId>/compare?from=<revisionId>&to=<revisionId>` | Redirects to the in-app side-by-side comparison for a Design or a Deck; other kinds redirect to their normal view. Unknown versions, access refusals and missing artifacts answer their screens.                                                                                      |
| `https://artifacts.example.com/api/artifacts/<artifactId>/access`                               | Browser-session only. Answers `{"access":"allowed"\|"denied"\|"missing"}` with `cache-control: no-store`; a bearer token is `401`. Other artifact routes keep their `404` for both refused cases.                                                                                     |
| `https://artifacts.example.com/view/<artifactId>`                                               | An HTML Page inside the app, with comments, versions and actions.                                                                                                                                                                                                                     |
| `https://artifacts.example.com/edit/<artifactId>`                                               | The Markdown editor for the owner or an editor grant.                                                                                                                                                                                                                                 |
| `https://artifacts.example.com/canvas/<artifactId>`                                             | The canvas for the owner or an editor grant.                                                                                                                                                                                                                                          |
| `https://artifacts.example.com/deck/<artifactId>`                                               | The slide presentation. It is read-only, including for the owner.                                                                                                                                                                                                                     |
| `https://artifacts.example.com/share/<token>`                                                   | A public link, with no session required. A revoked or renewed link answers the turned-off screen; every other refusal answers the same missing screen.                                                                                                                                |
| `https://artifacts.example.com/share/<token>?meta=1`                                            | The JSON metadata the public viewer polls: revision number, SHA-256, kind, size, comment flag and the pinned flag.                                                                                                                                                                    |

`appSurfaceHref` in `apps/api/src/routes/library.ts` builds the redirect target and forwards the query
the surface understands: `revision` and `view` for an HTML Page, and `revision`, `view`, `frame`, `page`
and `width` for a scene. A Markdown redirect keeps `revision` and drops the rest, because the editor has
no pages or frames. A deck never redirects to an editor.

`?embed=1` is the only session request that is served a page instead of a redirect. That page has no
bar, no comments host, no comment bridge and no management menu. A bearer token has no session to hand
off to, so it always gets the page.

## Access

`readableArtifactPredicate` in `apps/api/src/adapters/postgres/artifact-access.ts` is the one predicate
for a signed-in read:

```text
artifacts.deletedAt is null
and (
  artifacts.ownerId = <userId>
  or exists (select 1 from artifactShares
             where artifactShares.artifactId = artifacts.id
               and artifactShares.sharedWithUserId = <userId>)
)
```

A public link is read through `artifactPublicLinks`: the row must match the SHA-256 of the token and
must have `revokedAt` null. Rotating a link inserts a new row, copies `showComments` and
`pinnedRevisionId`, and revokes the old row in the same transaction. A browser can ask
`GET /api/artifacts/:id/access`, authenticated by its session cookie only, to tell `denied` from
`missing` before it opens a surface. That answer is never exposed to bearer tokens and the other
artifact routes keep answering `404` for both cases. The HTML refusal screens are described by one
pure definition in `packages/domain/src/artifact-access.ts`, carry `cache-control: no-store` and
`vary: accept`, ship no scripts, and keep the viewer security policy and tokens.

## Viewer freshness

A server-rendered viewer polls its metadata endpoint every 8 seconds (`INTERVAL_MS` in
`viewerRefreshScript`, `apps/api/src/viewer/artifact.ts`). A signed-in page polls
`/api/artifacts/<id>` through `refreshPlan`; a public page polls `/share/<token>?meta=1`. A changed
revision number or SHA-256 reloads the page, unless the request is pinned to a revision, in which case
there is no poll.

The public metadata response reports `pinned` when the link names a revision. That is also what makes
the viewer show the pinned-version banner instead of the current version.

## Related

- [Page artifacts](/docs/internals/pages/) for the HTML write and the sandbox.
- [Document artifacts](/docs/internals/documents/) for drafts, operations and freezing.
- [Design artifacts](/docs/internals/designs/) for the scene format and interior edits.
- [Deck artifacts](/docs/internals/decks/) for slides over the same scene format.
