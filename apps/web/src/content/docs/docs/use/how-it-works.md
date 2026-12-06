---
title: Artifacts and revisions
description: How Artiflow stores artifacts, what a revision is, which kinds exist today, who can read an artifact, and how its URLs behave.
quadrant: explanation
reader: user
sidebar:
  order: 2
next:
  link: /docs/artifacts/pages/
  label: HTML pages
---

An **artifact** is one published document owned by one account. It has a kind, an optional title, a
stable id, and an ordered list of **revisions**.

## One artifact, many revisions

- A revision is immutable. A write or an edit appends a new revision and moves the artifact's current
  pointer; nothing rewrites history in place.
- Each revision is stored under a key of its own, not under its digest, and the server hashes
  the bytes it receives rather than trusting a digest supplied by the client. Every read re-hashes
  and compares with the digest recorded on the revision.
- An update must name the revision it started from. If the artifact moved on, the write is refused
  with the current revision id instead of overwriting someone else's work.
- Restoring an old revision appends a new revision, so an undo is itself undoable.

## Kinds available today

| Kind             | What you get                                                                                                                                                                                                              |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `html` (default) | A **Page**: one self-contained page. Inline CSS and JavaScript run inside a sandboxed frame; comments anchor to an element or a point.                                                                                    |
| `markdown`       | UTF-8 text rendered by the viewer, editable in the dashboard, line-editable and commentable over MCP as well.                                                                                                             |
| `canvas`         | A **Design**: one self-contained scene of pages and artboards, each artboard carrying its own HTML, opened in its own canvas space and edited element by element in the dashboard. See [Canvas](/docs/artifacts/canvas/). |
| `deck`           | The same scene format, with slides in order and a presentation view. See [Deck](/docs/artifacts/deck/).                                                                                                                   |

A Page and a Design are the two creation outputs: the request or the person chooses one, and both
open through the same viewer route. A deck's comments anchor to a node; a Design's anchor to an artboard or to an element inside a live
artboard. See [Canvas](/docs/artifacts/canvas/) and [Deck](/docs/artifacts/deck/).

## Limits

| Limit                       | Value                       |
| --------------------------- | --------------------------- |
| One `artifact_write` call   | 1 MiB of decoded UTF-8 text |
| Largest artifact            | 16 MiB                      |
| Largest staged upload chunk | 1 MiB                       |

Content above the single-call cap is published through the staged upload tools
(`artifact_start_upload`, `artifact_put_chunk`, `artifact_commit`), which need disk access in the client.

## Access model

Artifacts are private to their owner until the owner shares them. Every request re-checks ownership or
an active grant against a live artifact, and a missing, deleted, foreign or revoked target answers the
same not-found page, so the viewer never confirms that an artifact exists.

| Who                  | How they get in                   | What they can do                                                                                                                                                                           |
| -------------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Owner                | Signed-in session on the instance | Read, update through the agent, edit where the kind allows, comment, share, delete                                                                                                         |
| Invited account      | Email invitation from the owner   | The grant's role: `reader` views, `commenter` also comments, `editor` also edits kinds the dashboard can edit. A new invitation is a reader. The artifact appears under **Shared with me** |
| Anyone with the link | Owner turns on a public link      | Read the current revision, no account needed                                                                                                                                               |

A grant is `reader`, `commenter` or `editor`. The dashboard invitation creates a reader. An editor can edit kinds the dashboard can edit, and a commenter can comment. A public link stays view-only.

## URLs

| URL                                                   | Serves                                                                     |
| ----------------------------------------------------- | -------------------------------------------------------------------------- |
| `https://artifacts.example.com/`                      | Library: artifacts you own plus those shared with you                      |
| `https://artifacts.example.com/artifact/<artifactId>` | Sends a signed-in request to the app; `?embed=1` serves the document alone |
| `https://artifacts.example.com/share/<token>`         | Public link, no session required                                           |
| `https://artifacts.example.com/edit/<artifactId>`     | Markdown editor for the owner or an editor grant                           |
| `https://artifacts.example.com/canvas/<artifactId>`   | Canvas space for the owner or an editor grant                              |
| `https://artifacts.example.com/deck/<artifactId>`     | Read-only deck presentation, including for the owner                       |
| `https://artifacts.example.com/view/<artifactId>`     | HTML page with its comments, versions and actions, inside the app          |

`/artifact/<id>` has no signed-in viewer page. With a dashboard session, an HTML page, a design, a markdown
page or a deck sent there answers `302` to `/view/<id>`, `/canvas/<id>`, `/edit/<id>` or `/deck/<id>`, because
every kind is read on its own surface in the app. A deck never opens an editor. The redirect keeps what the
link names to show (`revision=<id>`, `view=`, and for a scene `frame=`, `page=` and `width=`); a markdown
redirect keeps `revision` and drops the rest, since the editor has no pages or frames.

`?embed=1` is the only request served a page: the document alone, no bar, no comments host, config or
bundle, no bridge or pins, and no management menu. Anything else, `embed=0` included, redirects. A bearer
token has no session to hand off to, so it always gets that same document page. A public link ignores both
queries and always serves the artifact's current revision, not the revision that existed when the link was
created.

Comparing two revisions is `/artifact/<id>/compare?from=<revisionId>&to=<revisionId>`: a bar with the title,
an `A` and a `B` label and a **Back to the app** link, and the two panes below it. It is served only for a
design or a deck with at least two publications.

## Titles

`title` is optional and holds 1–200 characters. A viewer bar falls back to "Untitled artifact" when it is
missing, so send a title with every write: the library list, the public link and the comparison page are
labelled with it.

## Next

- [HTML pages](/docs/artifacts/pages/) and [Markdown documents](/docs/artifacts/markdown/) describe what
  each kind can do.
- [Edit and revise](/docs/guides/editing/) covers revisions from both sides.
