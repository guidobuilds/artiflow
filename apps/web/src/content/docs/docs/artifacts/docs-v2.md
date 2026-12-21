---
title: Docs v2
description: How a structured Doc stores typed blocks, tables with formulas, Mermaid diagrams, math, images, tabs and review state, and how it exchanges with Markdown.
quadrant: reference
reader: user
sidebar:
  order: 4
next:
  link: /docs/artifacts/canvas/
  label: Designs
---

**Docs v2** is the structured document format for a Doc. The artifact kind stays `markdown` on the API
and in the library, but a format 2 draft stores a tree of typed blocks with stable node ids instead of
a single Markdown string. This page lists what a Docs v2 document holds, which formats move content in
and out, and what stays on the legacy Markdown path.

On an instance with `ARTIFLOW_DOC_V2_NEW_DOCS=1`, a new Doc created from the dashboard or by a
progressive agent session starts as a Docs v2 document. Existing Docs keep their format 1 Markdown
draft: nothing is migrated automatically.

## Docs v2, the legacy Doc and Markdown

Three things share the word "Doc". Keep them apart when you read a payload or choose a tool:

| Form                      | What it stores                                                                                        | Editor and tools                                                                                | How it starts                                                              |
| ------------------------- | ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| **Docs v2** (format 2)    | A tree of typed nodes with `n_` ids, attributes, marks, tables, images and tabs                       | The Docs v2 editor and the `document_v2_*` tools                                                | A new Doc when `ARTIFLOW_DOC_V2_NEW_DOCS=1`, or an import on that instance |
| **Legacy Doc** (format 1) | One GFM Markdown draft per tab with `b_` block ids; the compatibility path for the `document_*` tools | The previous Markdown editor and the `document_*` tools                                         | Existing Docs, and new Docs while the flag is off                          |
| **Markdown**              | A portable GFM text projection used to import and export                                              | Import, export, `document_v2_read` `mode: "markdown"`, `insert_markdown` and `replace_markdown` | Exchange only; it is not the stored identity of a Docs v2 draft            |

`document_v2_read` and `document_v2_apply` address format 2 only. A format 1 draft answers
`validation` / `version_mismatch` with `expectedFormatVersion: 2` and `actualFormatVersion: 1`, and the
v1 document tools refuse a format 2 draft the other way round. A format version outside 1 and 2 is
refused as `unsupported_document_version`: nothing degrades to Markdown silently.

## Blocks and inline content

A Docs v2 block has a `nodeId`, a type and its attributes. The editor inserts blocks from the **Insert**
menu, with `/` at the start of a line, or from the tools bar; the same content travels through
`document_v2_apply` as typed nodes or as Markdown snippets.

| Block                                 | What it holds                                                                                                |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Text                                  | A paragraph, the default block, with optional alignment                                                      |
| Heading 1 to Heading 6                | A heading level; the first heading can carry the document title                                              |
| Quote                                 | A blockquote containing other blocks                                                                         |
| Callout                               | A notice with kind Information, Warning, Error, Success, Note or custom, an optional title and nested blocks |
| Toggle                                | A collapsible section with a title, open or closed by default, and nested blocks                             |
| Bullet list, Numbered list, Task list | Nested items, a start number for ordered lists and checked state for tasks                                   |
| Code block                            | Literal source with a language, syntax highlight, line wrap, line numbers and a copy action                  |
| Mermaid diagram                       | A static diagram rendered from Mermaid source, with diagram and source views                                 |
| Math block                            | A LaTeX display formula rendered to accessible markup                                                        |
| Table                                 | Typed columns and rows with cells that hold blocks; see the next section                                     |
| Image                                 | An authorized raster asset by SHA-256 with alt text, caption, width, alignment and optional link             |
| Divider                               | A horizontal rule                                                                                            |
| Index                                 | A generated list of headings for the tab or the whole document, with selected levels                         |

Inline content covers text with marks (bold, italic, underline, strike, highlight, subscript,
superscript, code and links), inline math, internal references to a node, dates and date ranges,
mentions, local select options (single or multiple) and line breaks. A mention is a label and an
optional user id; mentioning a person never grants access. Local select options belong to the block
that declares them; there is no shared status catalog across tables or tabs.

## Tables and formulas

Select a cell and open **Table data** from the tools bar to edit columns, filters, sorting and values,
or use **Table actions** for row and column operations. A table supports:

- Column types **Text**, **Number**, **Checkbox**, **Date**, **Select** and **Formula**.
- Insert, delete, move, merge and split rows and cells; set column widths and copy the table as
  Markdown or TSV; paste TSV into the data panel.
- Column aggregation **Sum**, **Count**, **Average**, **Min** or **Max**. Aggregation and formulas read
  numeric columns; **Count** also counts non-empty values of other column types.
- Filters by text or value (contains, equals, does not equal, greater than, greater or equal, less
  than, less or equal, empty or not empty), sorting, and a data grid that shows calculation errors.
- A formula is an arithmetic expression over numbers, `[key]` column references and `[Key]` names:
  `[c1] * [c2]`, `Cantidad * Precio` (the editor rewrites a column label or header to its `[key]`) or
  `SUM([price])`. It supports unary `+` and `-`, binary `+`, `-`, `*` and `/`, parentheses, and the
  functions `SUM`, `COUNT`, `AVG`, `MIN`, `MAX`, `ROUND` and `ABS`. A formula column computes once per
  row; a cycle, an unknown column, a non-numeric reference, division by zero or a bad number is shown
  as a calculation error in the table panel and does not change the stored text.

Limits per document are 64 tables, 500 rows per table and 32 columns per table. A formula is at most
512 characters, 128 tokens and 32 nested levels. Merged cells keep their span; Markdown projections
report typed columns, formulas, column widths and merged cells as losses.

## Mermaid, math and code

**Mermaid** blocks render without a remote service. Supported sources are `flowchart` or `graph` with
direction `TD`, `TB`, `LR`, `RL` or `BT`, and `sequenceDiagram` with participants, messages and notes.
A block accepts at most 200 nodes or participants, 400 edges, 8 nested subgraph levels, 160 characters
per label and 131,072 bytes of source. An invalid source keeps its text in the editor and shows an
error message with the reason; valid sources render as static SVG in the editor, the reader and every
export.

**Math** blocks and inline math use a bounded LaTeX subset: fractions, roots, subscripts and
superscripts, `\left` and `\right` delimiters, matrices and the environments `matrix`, `pmatrix`,
`bmatrix`, `Bmatrix`, `vmatrix`, `Vmatrix`, `cases`, `aligned`, `align` and `gathered`, Greek letters,
common operators, spacing and style commands. Sources are capped at 8,192 bytes, 32 nested levels and
512 nodes. An unsupported command or malformed expression keeps the source and shows an error; it
never loads a remote typesetter.

**Code blocks** list common languages in the toolbar (Plain text, TypeScript, JavaScript, JSON,
HTML/XML, CSS, Python, Shell, SQL, YAML, Markdown, Diff, Go, Rust, Java, C, C++, Mermaid and LaTeX)
and accept a short language token. **Toggle line wrap**, **Toggle line numbers** and **Copy code** act
on the block. A code block is capped at 131,072 bytes and 5,000 lines.

## Images

Use **Insert image** from the tools bar or the Insert menu, or the image settings panel to change an
image after it is placed. An image can come from three sources:

1. **Image file**: upload PNG, JPEG, WebP or GIF, up to 2 MiB.
2. **Image URL**: the server fetches the file, accepts only a same-origin `http` address or a public
   `https` address, refuses loopback, private, link-local, metadata and `.local` hosts, follows at most
   three redirects with an 8-second timeout, and stores the bytes as an artifact asset by SHA-256. A
   non-raster response or a response over 2 MiB is refused.
3. **Authorized asset**: reuse an asset already stored for the artifact.

The image node keeps `alt`, `caption`, `width` (an integer from 1 to 8,192 pixels; the editor's resize
handle and width field clamp to 32 to 8,192), `alignment` (`left`, `center` or `right`), and an
optional safe `link`. The resize handle adjusts the width, **Copy image link** copies
the artifact asset address, **Download image** saves the stored bytes, and **Replace image** keeps the
node's settings. A missing or unauthorized asset renders as an unavailable placeholder with its alt
text; an export never prints its digest. Public links and downloads serve only assets referenced by
an authorized tab of that delivery.

## Editing, review and protection

The editor has three modes in the top bar: **Editing**, **Suggesting** and **Viewing**.

- **Editing** is available to the owner and an editor: changes apply to the draft, save
  automatically and publish as revisions.
- **Suggesting** is available to the owner, an editor and a commenter: typing produces a proposal
  instead of changing the draft. Proposals are sent when you pause, grouped per block, and can be
  withdrawn. See [Review a suggested edit](/docs/guides/suggestions/).
- **Viewing** is read-only for every role. A reader has only this mode, and the editor is marked
  read-only.

**Document side panel.** The side panel groups tabs, the heading outline, the insertable index and
search and replace. Choose **Tabs** to add, rename, duplicate, reorder, delete or recover a deleted tab.
Choose a heading in **Outline** to jump to it, move its complete section up or down, or insert an
internal reference to it. In **Index**, choose the heading levels and whether the index covers the
current tab or the whole document, then choose **Insert index**. In **Search and replace**, type
`Search text` and `Replace with`, choose **Case sensitive search**, move with **Previous match** and
**Next match**, or choose **Replace all**; protected blocks are skipped, the status line reports how
many matches were skipped, and one **Undo** reverts the whole replacement. `Cmd+F` or `Ctrl+F` focuses
the search field and highlights matches.

**Protection.** Select one or more blocks and use the block selection actions, or the block menu, to
choose **Protect from MCP edits** or **Unprotect from MCP edits**. Only a signed-in owner or editor
can change protection; an agent cannot protect or unprotect blocks. A protected block refuses direct
`document_v2_apply` changes with `invalid_operation` / `block_protected`, while a suggestion that a
person accepts through the dashboard follows the dashboard's permission and a suggestion decided
through an agent channel cannot bypass protection. Every protect and unprotect event is recorded in
the version history with its actor and channel.

**Presence and follow.** The **Document activity** region lists people in the current tab and any
active agent session separately from the save status. When an agent is writing, the target block is
marked and **Follow** scrolls with it; clicking in the editor or choosing **Stop following** returns
control to you. Live connections show each session's cursor and selection in its own colour.

**Comments.** A comment can anchor to a text range, a block, a table cell, an image (optionally a
region of the image), or a line of code, Mermaid or math source. Threads keep their quote and mark
the target as lost when the node disappears; **Relink to selection** attaches the thread to a new
target. Mention, assign, react, edit or delete your own comment, reply, resolve, reopen and read state
all work from the comments panel. See [Comment on an artifact](/docs/guides/comment/).

**History and publication.** **History** opens **Version history**: automatic versions, named versions,
published revisions and block protection changes, with filters for type, tab, channel and search.
**Save version** names a snapshot of every tab. Restore works at document, tab, section, block or cell
scope and creates a new automatic version without deleting history, restoring old permissions or
reviving an expired protection. **Publish** freezes the current tab as a published revision. There is
no visual comparison between versions. See [Restore an earlier revision](/docs/guides/restore-revision/).

**Notifications.** Comments, suggestions, decisions, invitations and a generation that stopped with
pending sections create internal notifications grouped by intervention. See
[Read internal notifications](/docs/guides/notifications/).

## Permissions

| Action                                             | Owner | Editor | Commenter | Reader |
| -------------------------------------------------- | ----- | ------ | --------- | ------ |
| Read the document and its tabs                     | Yes   | Yes    | Yes       | Yes    |
| Edit text, tables, images and tabs                 | Yes   | Yes    | No        | No     |
| Propose suggestions in Suggesting mode             | Yes   | Yes    | Yes       | No     |
| Accept or reject suggestions and groups            | Yes   | Yes    | No        | No     |
| Withdraw own open suggestion                       | Yes   | Yes    | Yes       | No     |
| Comment, reply, mention, assign, react and resolve | Yes   | Yes    | Yes       | No     |
| Save, restore and publish versions                 | Yes   | Yes    | No        | No     |
| Protect and unprotect blocks                       | Yes   | Yes    | No        | No     |
| Manage sharing, public links and deletion          | Yes   | No     | No        | No     |

The server checks the same rules again on every request. A role changed while the document is open
takes effect on the next request. Agents acting with a token use the owner or editor role of the
account behind the token and the scopes `artifacts:read` and `artifacts:write`; suggestions need write
scope, and the actor records the credential's channel (`MCP`, `Plugin` or `API`) or `Web`.

## Exchange with files

A Docs v2 tab exports as **Markdown**, standalone **HTML document**, **Word document (.docx)**,
**Plain text (.txt)** or **PDF**, exactly as the draft stands. Pending placeholders, private comments,
suggestions, reservation notes and tabs outside the allowed scope never enter the file. An authorized
image is embedded in HTML and PDF; a missing image becomes a placeholder without its digest. Word
carries the image's alt text and caption as text.

The **Markdown** export is a projection, not a copy of the stored tree. It keeps headings, lists,
quotes, tables, links, code, Mermaid code fences, math fences and inline math, callout markers such as
`> [!INFO] Title`, toggle markers such as `> [!TOGGLE+] Title`, task lists, and images as
`![alt](artiflow-asset://<sha256> "caption")`. It reports the formatting it cannot carry: typed or
formula columns, column widths, merged cells, image width, alignment and link, inline marks beyond
GFM, dates, mentions and local selects. Format 2 `document_v2_read` with `mode: "markdown"` returns the
same projection plus its `losses` array, and `document_v2_apply` accepts `insert_markdown` and
`replace_markdown` through the same adapter.

Import accepts Markdown, TXT, sanitized HTML and CSV from the library **New** menu and the dashboard
import route. Files are capped at 1 MiB; a CSV table is capped at 500 rows, 32 columns and 4,000
characters per cell. HTML is sanitized on the server: scripts, styles, frames, event handlers, remote
media and unsafe links are dropped. Markdown images must use an `artiflow-asset://<sha256>` locator;
a remote image is refused instead of fetched. DOCX, PDF and rich-text formats such as RTF and ODT are
deferred and refused with `import_format_unsupported`; a native backup format is not available.
[Export a document](/docs/guides/export/) carries worked examples of each exchange format.

## What it does not do yet

- **No arbitrary formulas between cells or tables.** Formulas stay inside one table and reference
  columns, not single cells of another table; charts are out of scope.
- **No external diagrams or math services.** Mermaid and math render locally from a bounded subset,
  and an unsupported source shows an error instead of loading a service.
- **No visual comparison of versions.** Version history lists, reads and restores versions only.
- **No per-tab access.** Sharing covers the whole document; a public delivery selects tabs.
- **No DOCX or PDF import and no native backup file.** Import supports Markdown, TXT, sanitized HTML
  and CSV only.
- **No email notifications.** Notifications live in the dashboard and through the notifications tool.

## Related

- [Docs](/docs/artifacts/markdown/) covers the legacy Markdown editor and the format overview.
- [Edit a document in the browser](/docs/guides/edit-document/) walks through editing a Doc step by step.
- [Review a suggested edit](/docs/guides/suggestions/) and [Comment on an artifact](/docs/guides/comment/) cover review.
- [Export a document](/docs/guides/export/) lists formats, import limits and exchange examples.
- [MCP tool reference](/docs/api/mcp-tools/) documents `document_v2_read`, `document_v2_apply` and the rest of the Docs v2 tools.
