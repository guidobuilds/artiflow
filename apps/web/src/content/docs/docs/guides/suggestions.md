---
title: Review a suggested edit
description: Read an edit an agent proposed for a Doc, then accept it, reject it, or withdraw your own proposal.
quadrant: how-to
reader: user
sidebar:
  order: 6
next:
  link: /docs/guides/export/
  label: Export a document
---

A suggestion is a proposed edit stored beside a Doc, not applied to it. The text stays as it is until
someone accepts the proposal. This guide reviews and decides open suggestions on a tab.

## Prerequisites

- A Doc with at least one open suggestion. An agent writes suggestions; the dashboard does not create
  them.
- Edit access on the Doc.

## Steps

1. Open the Doc on the tab the suggestion targets. The **Suggestions** button sits at the end of the
   floating tools bar and always shows; when that tab has open suggestions it carries their count.
2. Choose **Suggestions**. The **Suggestions** panel lists each proposal as a card with its author,
   **Agent** or **Person**, and the date.
3. Read the card. It names the operation, **Replace**, **Insert**, **Delete** or **Move**, the line it
   targets and the proposed text.
4. Choose the check to accept the proposal and apply it to the current tab, or the cross to reject it
   and keep the document as it is. Accepting reloads the document with the change applied. Only an
   owner or editor sees these two actions.
5. Choose the undo action to withdraw a proposal you wrote. It is offered only on your own open
   proposals.
6. Choose **Refresh suggestions** to check for a proposal that arrived while the panel was open.

## Verify it worked

- [ ] Accepting changed the document and raised the version button by one.
- [ ] Rejecting left the text unchanged and removed the card.
- [ ] The **Suggestions** count went down, and **No open suggestions on this tab.** appears when none is left.
- [ ] Reloading the Doc shows the same result.

## Troubleshooting

| Message                                                                                              | Meaning                                           | Fix                                                     |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------------- | ------------------------------------------------------- |
| **That block changed since the suggestion was written, so accepting it would overwrite newer work.** | The document moved after the proposal was drafted | Ask the agent to propose again against the current text |
| **The suggestion changed since this page loaded. Reload it and decide again.**                       | The proposal was decided or replaced elsewhere    | Reload the page and review the current list             |
| **This suggestion was already decided. Reload the document to see its outcome.**                     | Someone accepted or rejected it first             | Reload the document                                     |
| **You can read this document but not review its suggestions.**                                       | The account cannot edit this Doc                  | Ask the owner to decide, or to share edit access        |
| The count does not appear on **Suggestions**                                                         | The tab has no open suggestion                    | Switch tabs; a suggestion belongs to the tab it targets |

## Related

- [Use tabs in a document](/docs/guides/tabs/) explains why the panel follows the tab.
- [Fill a pending section](/docs/guides/pending-sections/) is the other way an agent leaves work for you.
- [Edit a document in the browser](/docs/guides/edit-document/) covers the editor the proposal lands in.
