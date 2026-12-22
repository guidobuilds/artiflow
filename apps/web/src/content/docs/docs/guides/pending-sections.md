---
title: Fill a pending section
description: Recognise the placeholder sections an agent leaves in a Doc and get them filled with real content.
quadrant: how-to
reader: user
sidebar:
  order: 5
next:
  link: /docs/guides/suggestions/
  label: Review a suggested edit
---

A new Doc an agent creates starts with the required progressive flow as soon as its title and type are
known, before drafting or researching: the agent plans one placeholder per section and fills each one
in as soon as its content is ready. When the sections were not known at the start, the agent appends
them to the plan as they become known, and each one shows as a placeholder until it is filled. This
guide shows how a placeholder looks, how the owner gets it filled, and how to tell that no placeholder
is left.

## Prerequisites

- A Doc whose agent created it with planned sections, opened in the editor.
- The agent that wrote the Doc, still connected.

## Steps

1. Open the Doc. A placeholder is a boxed block with **Pending** above the intent, such as
   **Upgrade steps**. A placeholder with no intent reads **Waiting for content**.
2. Ask the agent to fill that section, naming it: "Fill the pending section Upgrade steps in Q3
   release notes, and leave the rest of the document alone."
3. Let the agent replace the block. It answers with a `pending_ended` notice that names the block it
   filled.
4. Reload the Doc, or let the live session pick up the revision. The section now reads as normal text
   and the **Pending** label is gone.
5. Repeat for each placeholder you want filled. Ask the agent which sections are still pending if you
   want a list.

## Docs reservations

A new Docs Doc receives the same plan as typed placeholder nodes. The placeholder keeps a
`[!pending] <label>` marker, an editable paragraph or another planned block type, and its node id is
the reservation id. The editor shows each reservation as a placeholder card with a
`Planned: <label>` badge, which reads `Agent is writing: <label>` on the one being written. Ask the agent to fill it: the agent calls `document_apply` with
`replace_markdown` or `replace_node` on that node, alone or in a batch, and the reply reports
`completedReservationIds` and `remaining`. Closing the generation removes the remaining pending
placeholders and clears the private intent; a placeholder you edited or deleted is withdrawn and never
overwritten. Pending reservations never reach the public link, public API, events or downloads.

## Why the placeholder is visible

A placeholder is not an empty section. Its marker stays in the document text until the block is
replaced, so editors working in the artifact see that the section is unfinished instead of finding a
blank space. Public live links omit pending placeholders along with their labels and intents, and
exports leave a pending block out entirely, so neither a visitor nor a downloaded file ever contains
a half-written section. If a person edits a placeholder the agent never delivered, changing its author
does not make it delivered or public: that human text stays out of the public generation view, API,
fragments, events and downloads (the signed-in collaborator draft keeps it) both while the session is
active and after it closes, until an authorized publication. A correction to a block that was already
delivered does appear live, splitting a delivered paragraph keeps both halves public, and the deleted
text never comes back. Splitting an undelivered placeholder or joining a delivered block with a private
one never makes the private side public. A pinned link stays on its version.

## When a placeholder is withdrawn

A placeholder is single use: it is filled once or not at all. If you delete it or replace its text
before the agent fills it, that section is withdrawn. The agent reads the session, leaves the
withdrawn placeholder out and retries only the sections that are still pending, without recreating or
renaming the one you removed. Delivered content is never rewritten by the agent, so your own edits
around a filled section stay where you put them.

## Verify it worked

- [ ] The boxed block and its **Pending** label are gone.
- [ ] The section now has the prose you asked for.
- [ ] The version badge is one higher than before.
- [ ] A Markdown export includes the new section.

## Troubleshooting

| Symptom                                                      | Likely cause                                                   | Fix                                                           |
| ------------------------------------------------------------ | -------------------------------------------------------------- | ------------------------------------------------------------- |
| The section still shows **Pending** after the agent edits it | The agent changed the text without replacing the pending block | Ask it to fill the pending section by replacing that block    |
| The agent refuses with `stale_block`                         | The block changed after the agent read it                      | Ask the agent to read the document again, then retry the fill |
| An export still skips the section                            | The block is still pending                                     | Fill it first; an export drops every pending block            |
| No placeholder is visible, but the document looks short      | The agent never created that section                           | Ask the agent to add it, then fill it                         |

## Related

- [Use tabs in a document](/docs/guides/tabs/) explains where a pending section lives.
- [Review a suggested edit](/docs/guides/suggestions/) is the other way an agent proposes a change.
- [Export a document](/docs/guides/export/) covers what the download leaves out.
