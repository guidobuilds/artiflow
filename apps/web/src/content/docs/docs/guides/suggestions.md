---
title: Review a suggested edit
description: Propose edits in Suggesting mode, read the proposal beside the original and current text, then accept, reject or withdraw it alone or as a group.
quadrant: how-to
reader: user
sidebar:
  order: 6
next:
  link: /docs/guides/export/
  label: Export a document
---

A suggestion is a proposed edit stored beside a Doc, not applied to it. The text stays as it is until
someone accepts the proposal. Owners, editors and commenters can propose suggestions in a Docs v2
document; agents can also store them over MCP. This guide reviews and decides suggestions.

## Prerequisites

- A Doc with at least one open suggestion, or a Docs v2 Doc where you can open **Suggesting**.
- View access to read the document. **Suggesting** needs edit or comment access, and accepting or
  rejecting a suggestion needs edit access.

## Propose an edit in Docs v2

1. Open the Docs v2 document and choose **Suggesting** in the top bar. The mode is offered to the
   owner, editors and commenters; a reader stays in **Viewing**.
2. Edit the text as you normally would. The change is shown as a pending proposal and is sent when you
   pause; the notice reads `Suggestion pending; it will be sent when you pause.` and then `Suggestion
sent for review.` The saved draft does not change.
3. To withdraw your own open proposal, undo the pending change in the editor or withdraw it from the
   suggestions panel. The text returns to the saved version.

## Review suggestions in Docs v2

1. Open the Doc on the tab the suggestion targets and choose **Show suggestions** beside the comments
   control. The **Suggestions** panel lists only that tab's proposals; the **Suggestions** count
   reflects the open ones.
2. Read each card. It names the author and channel (`Web`, `MCP`, `Plugin` or `API`), its category and
   intervention, and shows **Original**, **Proposed** and, when the document moved, **Current** text.
   A diverged card explains that accepting would overwrite newer work and offers **Reject** or
   **Withdraw** instead of **Accept**.
3. Choose **Accept** or **Reject** on a card, or choose **Withdraw** on your own open proposal. Only
   the owner and editors see **Accept** and **Reject**; a commenter can withdraw only a proposal they
   authored. Every decision is atomic: accepting applies the stored guarded operations, or refuses the
   whole decision when the content changed.
4. To review a whole batch, choose a **Group suggestions by** value: **Block**, **Section**,
   **Category**, **Author** or **Intervention**, filter by **Suggestion status** (**Open**, **All
   statuses**, **Accepted**, **Rejected** or **Withdrawn**), then choose **Accept group** or **Reject
   group**. A group is decided atomically and never partially applies.
5. Agents use the same model through `document_v2_suggest`, `document_v2_suggestions` and
   `document_v2_decide`. A suggestion can carry an `intervention` label so several changes from one
   agent run group together.

## Review suggestions in a legacy Markdown Doc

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

Agents use `document_suggest`, `document_suggestions` and `document_decide` for these proposals.

## Verify it worked

- [ ] Accepting changed the document and raised the version.
- [ ] Rejecting left the text unchanged and removed the card.
- [ ] The **Suggestions** count went down, and **No open suggestions on this tab.** or **No
      suggestions to review.** appears when none is left.
- [ ] Reloading the Doc shows the same result.
- [ ] In Docs v2, a diverged proposal shows **Original**, **Proposed** and **Current** and cannot be
      accepted until it is rejected or withdrawn.

## Troubleshooting

| Message                                                                                                                                 | Meaning                                                               | Fix                                                                                           |
| --------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| **That block changed since the suggestion was written, so accepting it would overwrite newer work.**                                    | The legacy document moved after the proposal was drafted              | Ask the agent to propose again against the current text                                       |
| **The document changed since this suggestion was made. Compare original, proposed and current text before deciding.**                   | A Docs v2 target changed after the proposal                           | Review **Original**, **Proposed** and **Current**, then reject it or ask for a fresh proposal |
| **The suggestion changed since this page loaded. Reload it and decide again.**                                                          | The proposal was decided or replaced elsewhere                        | Reload the page and review the current list                                                   |
| **The suggestion changed; refresh the list and try again.**                                                                             | The Docs v2 proposal changed elsewhere                                | Refresh the list and decide again                                                             |
| **This suggestion was already decided. Reload the document to see its outcome.**                                                        | Someone accepted or rejected it first                                 | Reload the document                                                                           |
| **That suggestion is no longer open.**                                                                                                  | Someone decided it before your click                                  | Reload and review the current list                                                            |
| **Only the author can withdraw this suggestion.**                                                                                       | You tried to withdraw another person's proposal                       | Reject it if you are an owner or editor; otherwise ask the author                             |
| **A protected block cannot be changed by this channel.**                                                                                | The target block is protected against direct writes from this channel | Decide from the dashboard or ask the owner to unprotect the block first                       |
| **You can read this document but not review its suggestions.** / **You do not have permission to decide suggestions in this document.** | The account cannot edit this Doc                                      | Ask the owner to decide or to share edit access                                               |
| The count does not appear on **Suggestions**                                                                                            | The tab has no open suggestion                                        | Switch tabs; a suggestion belongs to the tab it targets                                       |

## Related

- [Use tabs in a document](/docs/guides/tabs/) explains why the panel follows the tab.
- [Docs v2](/docs/artifacts/docs-v2/) covers modes, protection and review permissions.
- [Fill a pending section](/docs/guides/pending-sections/) is the other way an agent leaves work for you.
- [Edit a document in the browser](/docs/guides/edit-document/) covers the editor the proposal lands in.
