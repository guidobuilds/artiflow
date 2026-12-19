---
title: How it works
description: "The mental model for an Artiflow library: who owns an artifact, who can read, comment or edit it, what a revision is, and what sharing changes."
quadrant: explanation
reader: user
sidebar:
  order: 2
next:
  link: /docs/artifacts/
  label: Choose an artifact type
---

An **artifact** is one published object that one account owns. It has a type, a title, a current
version and a history of every version before it. Artiflow checks access every time someone opens an
artifact, so the same artifact can be private to you, shared with a few colleagues by role, or
readable by anyone holding a link.

## The library

The dashboard opens on **Library**. It lists the artifacts you own and the artifacts other people
shared with you.

- **Owned by me** and **Shared with me** filter the list. A shared row carries the owner's email.
- The type buttons **Pages**, **Docs**, **Designs** and **Decks** filter by artifact type.
- The sort control offers **Last updated**, **Created** and **Name**. The default groups rows under
  **Today**, **Yesterday**, **Previous 7 days** and **Earlier**.

Your agent publishes into this list. The library refreshes every 15 seconds, so a new artifact
appears without a reload, and the connect dialog shows **It arrived. You'll find it in your library.**

## One artifact, many revisions

A **revision** is one saved version of an artifact's content. Publishing from an agent, autosaving in
the browser and restoring an old version all append a revision; none of them rewrite an earlier one.

- The version button in the top bar (`v3`) and the **Version history** list count the same revisions.
- Restoring an old version appends its content as a new revision, so an undo is itself undoable.
- A public link shows the current revision, unless the owner pinned it to one version.

## Who can see an artifact

There are three ways to reach an artifact, and each one carries its own permission.

```text
your agent ── publishes ──> artifact <── reads ── owner (dashboard)
                                |
                                +── invitation ──> account on this instance (reader, commenter or editor)
                                |
                                +── public link ──> anyone with the URL (read-only)
```

| Who                  | How they get in                                         | What they can do                                                                                                                                         |
| -------------------- | ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Owner                | Signs in with the account that published the artifact   | Read it, edit it where its type has an editor, comment, restore a version, share it, delete it                                                           |
| Invited account      | The owner invites an email address and chooses its role | Read it as **Can view**, read and comment as **Can comment**, or also edit where the type has an editor as **Can edit**. It never shares or deletes.     |
| Anyone with the link | The owner turns on a public link                        | Read the version the link shows. No account, no editing, no commenting. Comments are visible only when the owner turned on **Show comments to visitors** |

## What it guarantees

- **One answer for a missing artifact.** An artifact that is deleted, not yours or no longer shared
  answers the same not-found page, so the viewer never confirms that it exists.
- **Access is checked on every open.** Removing an invitation or turning off a public link stops the
  next request, not only the next click in your browser.
- **History stays linear.** A save or a publish that started from an older revision is refused with
  the current one instead of overwriting newer work.
- **A public link stays read-only.** A visitor cannot comment, edit, see the version history or learn
  who else has access, even when the owner shows comments on the link.
- **The public link reads before scripts.** Its content is server-rendered: navigation, Play, widths
  and **Sign in** are plain links, and zoom, full screen and the popups are added by JavaScript.

## What it does not do

- **No folders or workspaces.** The library is one flat list, filtered by ownership and type.
- **No partial sharing.** A person either has read access to the whole artifact or none.
- **No recall.** Deleting an artifact or turning off a link stops new opens; a copy someone already
  opened elsewhere is not taken back.

## Related

- [Choose an artifact type](/docs/artifacts/) to pick the right output before you publish.
- [Share with a person](/docs/guides/invite-people/) to invite a colleague.
- [Publish a public link](/docs/guides/public-link/) to share with someone who has no account.
- [Restore an earlier revision](/docs/guides/restore-revision/) to undo a change.
