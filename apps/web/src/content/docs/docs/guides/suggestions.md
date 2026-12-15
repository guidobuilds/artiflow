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

1. Open the Doc on the tab the suggestion targets. A pencil button appears at the end of the
   formatting toolbar when that tab has open suggestions, labelled **1 open suggestion** or **3 open
   suggestions**.
2. Choose the pencil. The **Open suggestions** panel lists each proposal with its author, **Agent** or
   **Person**, and the date.
3. Read the card. It names the operation, **Replace**, **Insert**, **Delete** or **Move**, the line it
   targets and the proposed text.
4. Choose **Accept** to apply the proposal to the current tab, or **Reject** to keep the document as
   it is. Accepting reloads the document with the change applied.
5. Choose **Withdraw** to remove a proposal you wrote. It is offered only on your own open proposals.
6. Choose **Refresh suggestions** to check for a proposal that arrived while the panel was open.

## Verify it worked

- [ ] Accepting changed the document and raised the version button by one.
- [ ] Rejecting left the text unchanged and removed the card.
- [ ] The toolbar count went down, and **No open suggestions on this tab.** appears when none is left.
- [ ] Reloading the Doc shows the same result.

## Troubleshooting

| Message                                                                                              | Meaning                                           | Fix                                                     |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------------- | ------------------------------------------------------- |
| **That block changed since the suggestion was written, so accepting it would overwrite newer work.** | The document moved after the proposal was drafted | Ask the agent to propose again against the current text |
| **The suggestion changed since this page loaded. Reload it and decide again.**                       | The proposal was decided or replaced elsewhere    | Reload the page and review the current list             |
| **This suggestion was already decided. Reload the document to see its outcome.**                     | Someone accepted or rejected it first             | Reload the document                                     |
| **You can read this document but not review its suggestions.**                                       | The account cannot edit this Doc                  | Ask the owner to decide, or to share edit access        |
| The pencil does not appear                                                                           | The tab has no open suggestion                    | Switch tabs; a suggestion belongs to the tab it targets |

## Related

- [Use tabs in a document](/docs/guides/tabs/) explains why the panel follows the tab.
- [Fill a pending section](/docs/guides/pending-sections/) is the other way an agent leaves work for you.
- [Edit a document in the browser](/docs/guides/edit-document/) covers the editor the proposal lands in.
