---
title: Docs
description: What a structured Doc stores, how people read, edit, review and export it, and how Markdown moves content in and out.
quadrant: reference
reader: user
sidebar:
  order: 3
next:
  link: /docs/artifacts/canvas/
  label: Designs
---

A **Doc** is the document artifact. Its artifact kind is `doc`, its draft is a format 2 tree of typed
blocks with `n_` node ids, and Markdown is the interchange format used to move content in and out. There
is one editor and one document surface: no legacy draft format, flag, alias or fallback remains.

## What a Doc holds

The editor works on typed blocks with stable node ids. Blocks cover paragraphs, headings 1 to 6, quotes,
callouts, toggles, bullet and numbered lists, task lists, code blocks with language and copy controls,
Mermaid diagrams, LaTeX math, typed tables with formula columns and aggregates, authorized images with
alt text, caption, width and alignment, dividers and inserted indexes. Inline content supports marks,
links, inline math, internal references, dates, mentions, local select options and line breaks.

Limits per document are 25,000 nodes, depth 32, 4 MiB, 64 tables, 500 rows and 32 columns per table,
131,072 bytes of code or Mermaid, 8,192 bytes of math and 256 images.

## Editing, review and protection

The top bar offers three modes: **Editing**, **Suggesting** and **Viewing**. Editing and suggesting
follow the server permissions: owners and editors edit; commenters propose suggestions in Suggesting
mode; readers only view. Suggestions are grouped review proposals with original, proposed and current
previews, atomic accept, reject or own withdraw decisions, and divergence notices. Comments anchor to
text ranges, blocks, table cells, images or source lines of code, Mermaid and math blocks. Version
history records automatic versions, named versions, published revisions and block protection changes,
with filters, granular restore and no visual comparison. **Publish** freezes the current tab as a
revision. Blocks can be protected from agent edits only by a signed-in owner or editor. Agents read
and write the same structured draft through `document_read` and `document_apply`; an unavailable write
transport fails closed with `unavailable/doc_write_transport_required`.

## Exchange and import

Markdown is exchange only: the `render` projection used by export, `document_read` with
`mode: "markdown"`, and `insert_markdown`/`replace_markdown` operations. Export renders Markdown, plain
text, standalone HTML, Word and PDF through the shared reading model; the HTML export embeds authorized
images and never prints an asset digest of an unauthorized image. Imports accept Markdown, TXT,
sanitized HTML and CSV and create a structured Doc directly; DOCX and PDF import are deferred.

## Creating and finding Docs

A new Doc starts through the progressive agent session (`artifact_generation_start` with kind `doc`) or
from the dashboard **New** menu, or through `document_create` for direct and imported creation. Import
and manual creation write kind `doc` and a format 2 draft. A legacy `markdown` artifact from an earlier
installation is preserved but not read as a Doc: opening it in the editor shows that it is an
unsupported legacy document, and it is never converted or deleted.

## Related

- [Read, edit and review a document](/docs/guides/edit-document/) for the user flow.
- [Document suggestions](/docs/guides/suggestions/) for proposing and deciding edits.
- [Export a document](/docs/guides/export/) for the exchange formats.
- [Document artifacts](/docs/internals/documents/) for the draft, history and API contract.
