---
title: Docs
description: What a Markdown document artifact is for, how it renders and edits in the browser, and where its comments and exports live.
quadrant: reference
reader: user
sidebar:
  order: 3
next:
  link: /docs/artifacts/canvas/
  label: Designs
---

A **Doc** is a Markdown document. Artiflow keeps the source text, renders it for reading and edits it
in the browser, so a Doc is the type to choose when the content will change after it is published.

## When to choose a Doc

Choose a Doc when the result is text that people will read, review and change: notes, a specification,
a report that needs comments, a document you will hand over as a Word file or PDF.

Choose a [Page](/docs/artifacts/pages/) instead when the result is one visual screen, and a
[Design](/docs/artifacts/canvas/) when the work has several screens.

## Reading and editing

Opening a Doc from the library goes straight to the editor. The editor is a rich-text surface with a
formatting toolbar, a tab switcher, comments, **Version history**, **Export** and, when a proposal is
waiting, the suggestions panel. A reader who was invited to the artifact opens the same document with
**View only**, and nothing saves.

When you can edit, the state next to the title tells you where the document is:

| State        | Meaning                                                                   |
| ------------ | ------------------------------------------------------------------------- |
| **Saved**    | The document and the current revision are the same                        |
| **Saving**   | A save is in flight                                                       |
| **Unsaved**  | Changes exist in this tab and the server has not accepted them yet        |
| **Conflict** | The document moved on while you were editing, so the editor stops writing |
| **Live**     | The editor is in a live session, and edits merge with the other sessions  |

Autosave appends a revision as you type. Open the same Doc in a second tab or browser and both
sessions share one document: you see the other session's cursor and selection in its own colour, with
its name on it. If live collaboration cannot connect, the editor says so and keeps autosaving, so you
can keep working.

## While an agent writes

Every new Doc an agent creates starts this way as soon as its title and type are known, before any
drafting or research, and the agent fills each section as soon as it is ready. When the sections are
not known at the start, the agent appends them to the plan as they become known, and each one shows as
a quiet placeholder before its text arrives. A line above the page says what the agent is doing:
preparing, writing a named section, working, waiting, finished, stopped or could not finish. The
section it is writing carries an **Agent** cursor, and the page scrolls to keep it in view. Scroll,
click or type and the page stops following you; **Follow Agent** picks it up again. The page never
scrolls while you are typing, and the cursor never takes focus or changes your selection.

You can keep writing above, between and below the placeholders while the agent works. Readers,
including anyone with a public link, see only the sections the agent has delivered, each one
appearing in turn. A delivered batch lands whole, so a section appears when the agent's batch arrives
rather than character by character; the line above the page is what reports presence and progress
while the agent works. A link pinned to a version stays on that version, and a revoked link stops
showing anything. With reduced motion turned on, nothing blinks, pulses or animates.

## What renders

- Headings, paragraphs, lists, tables, fenced code blocks, blockquotes, rules and links render as you
  expect. A bare URL becomes a link.
- Raw HTML in the source appears as text. Markdown cannot inject markup or a script.
- Text, tables and code travel well. A remote image or a web font does not load, because the document
  is served under a policy that allows only the instance's own assets. An image hosted on the
  instance can load.

## Comments on a Doc

Select text and choose **Comment** to start a thread anchored to that selection. The selection is
quoted as it appears in the source. If the text changes later, the thread is marked **Text changed**
instead of being moved to different words. You can reply (one level deep), resolve and reopen, and a
comment never changes the document or adds a revision. Bodies are capped at 4000 characters and quoted
selections at 2000.

The owner can comment. An invitation from the share dialog does not grant commenting, so an invited
reader sees the document without the comment tools.

## Versions and copies

**Version history** lists every revision newest first, with the current one marked. **Restore** on an
older version appends it as a new revision, so earlier versions stay in the list.

**Export** downloads the version you are looking at as **Markdown**, a **Word document (.docx)** or a
**PDF**. The draft is exported as it stands, so nothing has to be published first, and an unresolved
pending section is left out of the file. The filename comes from the artifact title, lowercased and
reduced to letters, digits and single hyphens.

## What it does not do yet

- **No raw HTML or scripts.** The source stays inert.
- **No remote assets.** A remote image or web font renders as missing.
- **No page layout.** A Doc is one column of prose; use a Page for a designed screen.
- **No editor for suggestions.** You review and decide proposals here; an agent writes them.
- **No per-section access.** Sharing covers the whole document and all of its tabs.

## Related

- [Edit a document in the browser](/docs/guides/edit-document/) covers autosave, live sessions and
  conflicts step by step.
- [Export a document](/docs/guides/export/) covers the three download formats.
- [Pages](/docs/artifacts/pages/) are the type for a single visual screen.
