---
title: Tabs, pending sections and suggestions
description: Split a Markdown document into tabs, leave skeleton sections for an agent to fill, and review a proposed edit before it reaches the draft.
quadrant: how-to
reader: user
sidebar:
  order: 3
next:
  link: /docs/connect/mcp/
  label: Connect an agent
---

A Markdown document can hold several tabs, can start with sections that are only an intent, and can
receive an edit as a proposal instead of a write. This guide covers those three, and how each one
reaches an export.

## Tabs

A tab is its own draft: its own sequence, its own block index, its own published revision. One artifact
therefore carries a document and its translations, or a guide and its appendix, without splitting them
into separate artifacts and separate links.

Every document starts with one tab, `main` — `document_create` and `artifact_write` both open it. Any
document call that omits `tabId` addresses `main`.

### Switch tabs

The editor lists the document's tabs in a bar above the page. Choosing one reloads the editor on that
tab and keeps it in the URL as `?tab=<tabId>`, so a link you copy opens the same tab. A missing or
unrecognised `?tab=` falls back to `main`. A tab shows its `name`; a tab with no name shows `Main` for
`main` and `Tab <position + 1>` for the others.

Because each tab is a separate draft, a `seq`, a `baseSeq` and a block id belong to the tab that
produced them: reading `main` and applying to `getting-started` is a `baseSeq` mismatch, not a merged
edit. Each tab also publishes on its own, so one tab can be further ahead than another.

A tab id is 1–32 characters: lowercase letters, digits, `-` and `_`, starting with a letter or a digit.
The name is a label of up to 120 characters and travels separately, which is why `main` can be renamed.

### Create, rename, reorder and delete

The editor switches tabs today; the rest is available through the agent tools and the dashboard routes.

| Tool                   | Input                                    | HTTP route                                |
| ---------------------- | ---------------------------------------- | ----------------------------------------- |
| `document_tabs`        | `{ artifactId }`                         | `GET /api/artifacts/{id}/tabs`            |
| `document_tab_create`  | `{ artifactId, tabId, name, position? }` | `POST /api/artifacts/{id}/tabs`           |
| `document_tab_rename`  | `{ artifactId, tabId, name }`            | `PATCH /api/artifacts/{id}/tabs/{tabId}`  |
| `document_tab_reorder` | `{ artifactId, tabIds }`                 | `PUT /api/artifacts/{id}/tabs/order`      |
| `document_tab_delete`  | `{ artifactId, tabId }`                  | `DELETE /api/artifacts/{id}/tabs/{tabId}` |

`document_tab_create` opens the tab with an empty draft at sequence 0 and no published revision, so its
first read is empty text rather than `not_found`; `position` places it among the others and appends it
last when omitted. `document_tab_reorder` takes every tab the document holds, exactly once, and rewrites
positions from 0 — a list that misses a tab, repeats one or names one that does not exist refuses with
`tab_list_mismatch` and changes nothing.

Four rules protect the list:

- `main` cannot be created again or deleted; both refuse with `main_tab_is_fixed`.
- A document keeps at least one tab, so deleting its last one refuses with `last_tab_is_fixed`.
- A tab id already taken on that document is `tab_exists`.
- Renaming is always allowed as long as the name is not empty and not over 120 characters.

Deleting a tab drops it with its draft, its pending operations and the revisions only that tab published.
The artifact, its other tabs and their published revisions stay as they were.

## Pending sections

A document can be created with an outline instead of content: one section per intent, written as the
title heading plus one pending block per section.

```markdown
# Release notes

> [!pending] What shipped

> [!pending] Upgrade steps

> [!pending] Open issues
```

Those blocks are indexed with `kind: "pending"` and their `intent`, so `document_outline`,
`document_query` and `document_read` report each one before it has any prose, and the create answer
repeats them with the stable id each one already has. A `document_query` with `kind: "pending"` finds
exactly the sections that still wait for their content.

An agent fills a section by replacing that block id, which is what `document_apply`'s `replace_block`
is for. The block keeps its id and stops being pending, and the batch answers a `pending_ended` notice
naming it:

```json
{ "notices": [{ "code": "pending_ended", "ids": ["b_9c2e5a70"] }] }
```

Accepting a suggestion that fills one reports the same notice. Until then the marker stays in the
document text, so an unfinished section is visible to every reader rather than silently empty.

## Suggestions

A suggestion is data, not an edit: an agent — or a person — stores an ordered proposal and the draft
keeps its text and its sequence until someone accepts it.

### Propose without writing

`document_suggest` takes `artifactId`, an optional `tabId` and 1–50 `ops`. Every operation must be a
block operation and every one must carry its own non-empty `ifHash`, because a proposal that cannot be
checked against the block it was drafted on is not a proposal:

- a text operation refuses with `suggestion_op_is_not_a_block_operation`;
- a block operation without its guard refuses with `suggestion_op_needs_if_hash`;
- a guard that no longer matches the block refuses with `stale_block` and stores nothing.

The answer carries the `suggestionId`, its `status` of `open`, `members` with the blocks it was drafted
on, and `asOf`, which is the digest of the guarded blocks:

```json
{
  "suggestionId": "sg_mrmylr4q4wyx",
  "status": "open",
  "members": ["b_88adc324"],
  "asOf": "da1c87514a8affa941fd9f640493f44b5122917c5295f7ef090a9ea4ebf946af"
}
```

### See the proposal

In the editor, a pencil button appears in the top bar when the tab has open suggestions, labelled with
how many. The panel lists each one with its author, its date, the operation it proposes, the line it
targets and the proposed text, then **Accept** and **Reject**.

From an agent, `document_read` with `includeSuggestions: true` folds every open proposal into the text of
the blocks it targets on a `blockIds` read: the proposed text arrives inside
`<ins s="<suggestionId>">` and the text it would replace inside `<del s="<suggestionId>">`.

```json
"text": "<ins s=\"sg_mrmylr4q4wyx\">Ship it on Friday.</ins><del s=\"sg_mrmylr4q4wyx\">Ship it on Monday.</del>"
```

The marks are a projection over the draft: the stored text and its sequence stay as they were, and the
outline and line reads answer the draft untouched whether the flag is sent or not. `document_suggestions`
lists the proposals themselves, filterable by `status` and `tabId`; the dashboard's
`GET /api/artifacts/{id}/suggestions` reads the same list.

### Accept or reject

`document_decide` takes `suggestionId`, a `verdict` of `accept`, `reject` or `withdraw`, and optionally
the `asOf` you read:

- `accept` applies the stored operations through the same guarded batch `document_apply` runs, so the
  answer carries `seq`, `blocks`, `deletedBlocks` and `notices` exactly as an edit does.
- `reject` and `withdraw` only change the status: the draft text, its sequence and the operation log stay
  as they were, and `applied` is `null`.

`withdraw` is available through the tool and the dashboard route; the editor's panel offers Accept and
Reject.

### When the block changed

Every operation carries its guard, so an accept is checked before it writes:

- A block that changed after the proposal refuses the accept with `stale_block`, its `blockId`, the
  current hash and the current rev — and leaves both the draft and the suggestion untouched and open.
- An `asOf` that is not the stored digest refuses with `concurrent_edit` / `stale_suggestion`.
- A suggestion that is no longer open refuses with `suggestion_is_not_open`.

The editor sends the `asOf` it read with Accept and Reject for the same reason: a document that moved
underneath refuses instead of overwriting. The recovery is the same in every case: read the block again
and propose against its current hash.

## Export

The editor's **Export** menu in the top-right downloads the tab you are on as Markdown, a Word document
(`.docx`) or PDF. Every other format, and every export an agent makes, goes through the same renderer,
so a download and a `document_export` of the same text produce the same bytes.

| Format     | From the editor | `document_export` | What you get            |
| ---------- | --------------- | ----------------- | ----------------------- |
| `markdown` | yes             | yes               | `.md`, the stored text  |
| `text`     | —               | yes               | `.txt`, rendered plain  |
| `html`     | —               | yes               | `.html`, self-contained |
| `docx`     | yes             | yes               | `.docx`, Word document  |
| `pdf`      | yes             | yes               | `.pdf`                  |

`GET /api/artifacts/{artifactId}/export?format=…&tabId=…` serves the same file, with `tabId` defaulting
to `main`. Read access is enough to export: the owner, an editor and a reader share can all download.

The draft is exported as it stands, so nothing has to be published first. `markdown` is the stored text;
`text` renders that markdown as plain text; `html` is one self-contained document with its styles
embedded and no external asset; `docx` and `pdf` draw headings, paragraphs, bullet and ordered lists, code
blocks, blockquotes and tables.

The one thing left out is an unresolved pending block: a `> [!pending] …` marker and the blank line after
it are dropped from every format, because an unfinished section is a placeholder, not content. A document
whose pending blocks are all resolved exports byte-for-byte the draft text in `markdown`.

The download is named after the artifact title, lowercased and reduced to letters, digits and single
hyphens. The rendered file is capped at 16 MiB; anything bigger refuses with `too_large` instead of
handing back a partial file.

## Next

- [Edit and revise](/docs/guides/editing/) for autosave, history and comments.
- [MCP tools reference](/docs/api/mcp-tools/) for the full input of every tool named here.
- [HTTP API reference](/docs/api/http-api/) for the API a script or agent calls.
