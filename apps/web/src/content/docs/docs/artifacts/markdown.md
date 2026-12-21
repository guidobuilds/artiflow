---
title: Docs
description: What a Doc is, how Docs v2 and the legacy Markdown draft differ from Markdown exchange, and how a document is read, edited, reviewed and exported.
quadrant: reference
reader: user
sidebar:
  order: 3
next:
  link: /docs/artifacts/docs-v2/
  label: Docs v2
---

A **Doc** is the document artifact: text people read, edit, review and hand over. Its artifact kind is
`markdown` on the API and in the library. Artiflow has two draft formats under that kind, and Markdown
is also the format used to move content in and out.

## Doc formats

| Form                      | Stored content                                           | Where it is edited                                                         | Where it starts                                                            |
| ------------------------- | -------------------------------------------------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| **Docs v2** (format 2)    | Typed blocks, tables, images and tabs with `n_` node ids | The Docs v2 editor and `document_v2_*` tools                               | A new Doc when `ARTIFLOW_DOC_V2_NEW_DOCS=1`, or an import on that instance |
| **Legacy Doc** (format 1) | One Markdown draft per tab with `b_` block ids           | The previous Markdown editor and `document_*` tools                        | Existing Docs, and new Docs while the flag is off                          |
| **Markdown**              | Portable GFM text                                        | Exchange: import, export, Markdown projection and Markdown edit operations | Not stored as the identity of a Docs v2 document                           |

[Export a document](/docs/guides/export/) explains the exchange formats. A legacy Markdown document
is not converted to Docs v2 automatically, and a format 2 draft refuses the v1 document tools with
`version_mismatch` instead of falling back to Markdown.

## When to choose a Doc

Choose a Doc when the result is text that people will read, review and change: notes, a specification,
a report that needs comments, a document you will hand over as a Word file or PDF. Choose
[Docs v2](/docs/artifacts/docs-v2/) for structured content: nested tables with formulas, Mermaid
diagrams, math, images and per-tab review.

Choose a [Page](/docs/artifacts/pages/) instead when the result is one visual screen, and a
[Design](/docs/artifacts/canvas/) when the work has several screens.

## Docs v2

A Docs v2 document is a structured tree of blocks, inline content, attributes and marks. The editor is
a rich-text surface where people and agents edit the same document, with three modes, **Editing**,
**Suggesting** and **Viewing**, a side panel for tabs, outline, index and search and replace, and
review through comments, suggestions and version history. It supports callouts, toggles, task lists,
typed table columns with formulas and aggregates, Mermaid diagrams, LaTeX math, code blocks with
language and copy controls, and authorized images with alt text, caption, width and alignment.

**History** opens the Docs v2 version history, with automatic versions, named versions, published
revisions and block protection changes, granular restore and filters. **Publish** freezes the current
tab as a published revision. A reader sees the document read-only; a commenter can comment and propose
suggestions in **Suggesting** mode; editors and the owner edit, decide suggestions, restore versions
and protect blocks.

See [Docs v2](/docs/artifacts/docs-v2/) for the block model, formula grammar, diagram and math support,
image limits, permissions, and the Markdown projection with its reported losses.

## Legacy Markdown editor

A legacy Doc opens in the previous editor: a rich-text surface with the shared 52 px top bar, a
floating tools bar at the bottom, a **Tabs** button at the bottom left, the page zoom at the bottom
right, comments and, when a proposal is waiting, the suggestions panel. A reader who was invited to
the artifact opens the same document, the status button says **You can view**, and nothing saves. A
reader sees only **Suggestions** in the tools bar; a commenter sees **Suggestions** and **Add comment**.

**Read full screen** in the top bar, or **F**, shows the text alone on the whole screen: the top bar
turns its button into the X **Exit**, and the tools bar keeps only **Add comment** for the roles that
can comment (a reader gets no tools bar). The bars hide after a moment without movement and come back
on a move, a key, a touch or focus in the bar; the column keeps the zoom chosen before. **F**, **Esc**
or **Exit** leaves it, focus returns to **Read full screen**, and the address keeps `?view=read` so
reloading keeps the mode and going back leaves it. `Esc` closes an open comment draft or picking before
leaving.

The top bar carries the back link, the title menu, the status button, the version button, the people
who are here, the comments button and, for the owner, **Share**. The title menu offers **Rename** to
the owner, **Copy link to this artifact**, **Export** with the Markdown, Word, HTML, text and PDF
formats, **Reload**, **Shortcuts** and **Delete**. The version button reads `v1`, `v2` and so on and
toggles the history panel; a previous version opens read-only and the version button turns to
**Viewing version N. Open the history** with **Back to the current version** beside it.

The status button opens a window with the state of the document:

| Title                                           | Meaning                                                                            |
| ----------------------------------------------- | ---------------------------------------------------------------------------------- |
| **Saved and published**                         | The document and the current revision are the same, including in a live session    |
| **Saving**                                      | A save is in flight or edits are not sent yet                                      |
| **Couldn’t save**                               | The last save failed; your change is still here, with **Try again** and **Reload** |
| **Couldn’t restore**                            | Restoring would discard unpublished edits, so nothing changed; **Reload**          |
| **Someone changed the same part**               | Another writer saved first; your edits are kept and **Reload** is offered          |
| **Someone changed the same part**               | Live editing was refused, so autosave stopped; the window says autosave is stopped |
| **A newer version is available**                | A newer version waits while you have unsaved edits; load it to discard them        |
| **Live editing is off**                         | Live collaboration is unavailable or refused; autosave still runs where permitted  |
| **You can view** / **You can view and comment** | Your role cannot edit; the window says who can change it                           |
| **An agent is working**                         | An agent is writing; **Follow** resumes the view when you scrolled away            |

Autosave appends a revision as you type. Open the same Doc in a second tab or browser and both
sessions share one document: you see the other session's cursor and selection in its own colour, with
its name on it. The people icons in the top bar name who is here. If the connection drops, the status
button shows **You’re offline** and keeps autosave working.

## While an agent writes

Every new Doc an agent creates starts this way as soon as its title and type are known, before any
drafting or research, and the agent fills each section as soon as it is ready. When the sections are
not known at the start, the agent appends them to the plan as they become known, and each one shows as a
quiet placeholder before its text arrives. The status button opens a window that says what the agent
is doing: preparing, writing a named section, working or waiting. When the agent finishes, stops or
could not finish, the status window says so before returning to the saved state. The section it is
writing carries an **Agent** cursor, and the page scrolls to keep it in view. Scroll, click or type and
the page stops following you; **Follow** in the status window picks it up again. The page never scrolls
while you are typing, and the cursor never takes focus or changes your selection.

You can keep writing above, between and below the placeholders while the agent works. A live public
link with generation shown follows the delivered sections: an agent's section appears as its batch
lands, and a human correction to a block that was already delivered appears live instead of the
deleted text. Splitting a delivered paragraph with Enter keeps both halves in the public generation view
through edits, reload, undo, redo and closing. Text typed into a placeholder the agent never delivered,
paragraphs added outside delivered sections, and a block made by joining a delivered block with a
private one stay out of the public generation view until an authorized publication. Signed-in
readers and collaborators keep the current authorized draft, and the owner and editors keep the
reservation plan and private intent; pending labels and private intents never reach the public link.
A delivered batch lands whole, so a section appears when the agent's batch arrives rather than
character by character; the status window is what reports presence and progress while the agent
works. A link pinned to a version stays on that version, and a revoked link shows that it was turned
off. With reduced motion turned on, nothing blinks, pulses or animates.

## What renders

- Headings, paragraphs, lists, tables, fenced code blocks, blockquotes, rules and links render as you
  expect. A bare URL becomes a link.
- Raw HTML in the source appears as text. Markdown cannot inject markup or a script.
- Text, tables and code travel well. A remote image or a web font does not load, because the document
  is served under a policy that allows only the instance's own assets. An image hosted on the
  instance can load.

## Comments on a Doc

Select text and choose **Comment on this** in the floating menu, or **Add comment** in the tools bar, to
start a thread anchored to that selection. The selection is quoted as it appears in the source. If the
text changes later, the thread is marked **Text changed** instead of being moved to different words.
You can reply (one level deep), resolve and reopen, and a comment never changes the document or adds a
revision. Bodies are capped at 4000 characters and quoted selections at 2000. Resolved threads are shown
or hidden with **Show resolved comments** in the comments panel.

The owner, and anyone invited with **Can comment** or **Can edit**, can comment. A **Can view**
invitation cannot comment, so that reader sees the document without the comment tools. A Docs v2
document adds anchors on blocks, table cells, image regions and code, diagram or math lines, plus
mentions, assignment and reactions; see [Comment on an artifact](/docs/guides/comment/).

## Versions and copies

**Version history** lists every revision newest first, with the current one marked. **Restore** on an
older version appends it as a new revision, so earlier versions stay in the list. A Docs v2 document
also records named versions, automatic versions and block protection changes; see
[Restore an earlier revision](/docs/guides/restore-revision/).

**Export** in the title menu downloads the version you are looking at as **Markdown**, a **Word
document (.docx)**, a standalone **HTML document**, **plain text** or a **PDF**. Word keeps native
tables and links, HTML opens offline with styles embedded, and text keeps tables and link addresses
readable. The draft is exported as it stands, so nothing has to be published first, and an unresolved
pending section is left out of the file. For Docs v2, Markdown is the projection of the structured
tree and reports what it cannot carry. The filename comes from the artifact title, lowercased and
reduced to letters, digits and single hyphens. **Import document** in the library creates a new Doc
from Markdown, TXT, sanitized HTML or CSV; DOCX/PDF import and native backup remain deferred.

## What it does not do yet

- **No raw HTML or scripts.** The source stays inert.
- **No remote assets.** A remote image or web font renders as missing in the legacy viewer; Docs v2
  imports an image URL into an authorized asset instead of loading it at render time.
- **No page layout.** A Doc is one column of prose; use a Page for a designed screen.
- **No Suggesting mode in the legacy editor.** Agents propose edits there; in Docs v2, editors and
  commenters can propose them in **Suggesting** mode.
- **No DOCX/PDF import or native backup yet.** Import accepts Markdown, plain text, sanitized HTML
  and CSV; other formats are refused for now.
- **No per-section access.** Sharing covers the whole document and all of its tabs.

## Related

- [Docs v2](/docs/artifacts/docs-v2/) covers structured blocks, tables, formulas, diagrams, math, images and permissions.
- [Edit a document in the browser](/docs/guides/edit-document/) covers autosave, live sessions and conflicts step by step.
- [Export a document](/docs/guides/export/) covers the download formats, import limits and exchange examples.
- [Pages](/docs/artifacts/pages/) are the type for a single visual screen.
