---
title: Comment on an artifact
description: Start a thread on a page, document, design or deck, reply to it, mention or assign people, react, relink a moved target and resolve it.
quadrant: how-to
reader: user
sidebar:
  order: 3
next:
  link: /docs/guides/tabs/
  label: Use tabs in a document
---

A comment thread is anchored to a place in the artifact: an element on a page, a passage or block in
a document, a table cell, an image or image region, an artboard in a design, or a slide in a deck.
This guide starts a thread, replies to it and closes it.

## Prerequisites

- The artifact in your library, and an account that can comment: the owner, or an account invited
  with **Can comment** or **Can edit**. A **Can view** invitation cannot comment.
- The artifact open on the surface for its type.

## Steps

1. Start comment mode on the surface:
   - On a Page, choose **Add comment (C)** in the bottom bar, or press `C`.
   - In a Docs v2 document, select text and choose **Comment** in the selection toolbar, choose **New
     comment** in the comments panel or the selection bar, or select a table cell, image, block or
     code, Mermaid or math line and comment on it. On an image you can also **Pick image region**.
   - In a legacy Markdown document, select the passage and choose **Comment on this** in the floating
     selection menu, choose **Add comment** in the tools bar, or press `C` when the cursor is not in
     the text.
   - In a Design or on a Deck, choose **Add comment (C)** in the tools bar, or press `C`.
2. Place the anchor:
   - On a Page, click the element or the point the thread belongs to.
   - In a Docs v2 document, the selection, cell, image or block you acted on is the anchor; a block
     that is not a text range anchors to the whole node.
   - In a legacy Markdown document, the passage you selected is the anchor.
   - In a Design or on a Deck, click the artboard, element or slide.

   A numbered pin appears where you clicked, and **New comment** opens with the quoted selection. In a
   Doc the selection carries a comment mark and the thread opens in the comments panel beside the
   text.

3. Write the comment and choose **Comment**. The pin keeps its number and the thread opens with your
   name and the quote. In Docs v2 you can also choose **Mention someone** and **Assign thread** before
   sending; mentioning or assigning a person never grants them access to the artifact.
4. Open a pin and type in **Reply…**, then choose **Reply**. Replies stay one level below the thread,
   so a reply to a reply is not offered.
5. In Docs v2, choose **React with …** or **Add reaction** with an emoji, **Edit comment** on your own
   comment, **Assign thread** on an open thread, and **Mark as read** to clear unread state. Edit or
   delete your own comment with **Edit comment** or **Delete**; the owner can delete any comment.
   Deleting a root removes its replies.
6. When a target disappears, Docs v2 keeps the quote and thread and marks it **Target lost. The quote
   and thread are kept.** Select the new target and choose **Relink to selection** to attach the
   thread again, or resolve it. A line comment on code, Mermaid or math source follows the line when
   the same quote appears once; otherwise it becomes orphaned for relinking.
7. Choose **Resolve** when the thread is settled. Resolved threads stay in the artifact and can be
   reopened with **Reopen**. On a Doc, **Show resolved comments** in the comments panel shows or hides
   them. In Docs v2, the **Show comments** / **Hide comments** control switches the panel on and off.

## Verify it worked

- [ ] The pin count or the top-bar count went up by one.
- [ ] The thread shows your name, the quoted text and the comment body.
- [ ] Reloading the artifact, or opening it in another session, shows the same pin and thread.
- [ ] A resolved thread shows **Resolved** and can be reopened.
- [ ] In Docs v2, an assignment shows **Assigned to …**, a reaction shows its count, and an orphaned
      thread offers **Relink to selection**.

## Troubleshooting

| Symptom                                                         | Likely cause                                                                              | Fix                                                                             |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| No **Add comment** control appears                              | The account cannot comment on this artifact                                               | Ask the owner, or comment from the owner's account                              |
| A thread shows **Text changed**                                 | The legacy document changed since the comment was written                                 | Read the thread; the quote is kept from the version it was written on           |
| A thread shows **Target lost. The quote and thread are kept.**  | The Docs v2 node was deleted or stopped matching the anchor                               | Select the new target and choose **Relink to selection**, or resolve the thread |
| A thread on a Page shows **Element changed**                    | The element's text or appearance changed                                                  | The pin stays on the element; resolve the thread if it no longer applies        |
| **This artifact was republished while your draft was open.**    | A new revision landed while you were writing                                              | Finish or cancel the comment; the page reloads as soon as you do                |
| **The page changed. Click where you want to comment** on a Page | A new revision landed before the comment was sent                                         | Click the new place to keep the text; `Esc` discards it                         |
| The comment is refused with a length error                      | The body is over 4000 characters, or the quote over 2000                                  | Shorten the text and send it again                                              |
| **A protected block cannot be changed by this channel.**        | A suggestion or decision targets a protected block from a channel not allowed to write it | Decide from the dashboard or ask the owner to unprotect the block               |

## Related

- [Pages](/docs/artifacts/pages/) and [Docs](/docs/artifacts/markdown/) describe the anchors for each
  type; [Docs v2](/docs/artifacts/docs-v2/) covers block, cell, image and line anchors.
- [Edit a document in the browser](/docs/guides/edit-document/) covers the editor around comments.
- [Read internal notifications](/docs/guides/notifications/) lists comment mentions, assignments and replies.
- [Share with a person](/docs/guides/invite-people/) explains what each role can do.
