---
title: Comment on an artifact
description: "Start a thread on a page, document, design or deck, reply to it, resolve it, and find a thread whose anchor changed."
quadrant: how-to
reader: user
sidebar:
  order: 3
next:
  link: /docs/guides/tabs/
  label: Use tabs in a document
---

A comment thread is anchored to a place in the artifact: an element on a page, a passage in a
document, an artboard in a design, or a slide in a deck. This guide starts a thread, replies to it and
closes it.

## Prerequisites

- The artifact in your library, and an account that can comment: the owner, or an account invited
  with **Can comment** or **Can edit**. A **Can view** invitation cannot comment.
- The artifact open on the surface for its type.

## Steps

1. Start comment mode on the surface:
   - On a Page, choose **Add comment (C)** in the bottom bar, or press `C`.
   - In a Doc, select the passage and choose **Comment on this** in the floating selection menu,
     choose **Add comment** in the tools bar, or press `C` when the cursor is not in the text.
   - In a Design or on a Deck, choose **Comment** on the stage. Choose **Done** when you have placed the
     pin.
2. Place the anchor:
   - On a Page, click the element or the point the thread belongs to.
   - In a Doc, the passage you selected is the anchor.
   - In a Design or on a Deck, click the artboard, element or slide.

   A numbered pin appears where you clicked, and **New comment** opens with the quoted selection. In a
   Doc the selection carries a comment mark and the thread opens in the comments panel beside the text.

3. Write the comment and choose **Comment**. The pin keeps its number and the thread opens with your
   name and the quote.
4. Open a pin and type in **Reply…**, then choose **Reply**. Replies stay one level below the thread,
   so a reply to a reply is not offered.
5. Choose **Resolve** when the thread is settled. Resolved threads stay in the artifact and can be
   reopened with **Reopen**. On a Doc, **Show resolved comments** in the comments panel shows or hides
   them.
6. Delete your own comment with **Delete** on the thread or on your reply. Deleting a root removes its
   replies.

## Verify it worked

- [ ] The pin count or the top-bar count went up by one.
- [ ] The thread shows your name, the quoted text and the comment body.
- [ ] Reloading the artifact, or opening it in another session, shows the same pin and thread.
- [ ] A resolved thread shows **Resolved** and can be reopened.

## Troubleshooting

| Symptom                                                         | Likely cause                                             | Fix                                                                      |
| --------------------------------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------ |
| No **Comment** control appears                                  | The account cannot comment on this artifact              | Ask the owner, or comment from the owner's account                       |
| A thread shows **Text changed**                                 | The document changed since the comment was written       | Read the thread; the quote is kept from the version it was written on    |
| A thread on a Page shows **Element changed**                    | The element's text or appearance changed                 | The pin stays on the element; resolve the thread if it no longer applies |
| **This artifact was republished while your draft was open.**    | A new revision landed while you were writing             | Finish or cancel the comment; the page reloads as soon as you do         |
| **The page changed. Click where you want to comment** on a Page | A new revision landed before the comment was sent        | Click the new place to keep the text; `Esc` discards it                  |
| The comment is refused with a length error                      | The body is over 4000 characters, or the quote over 2000 | Shorten the text and send it again                                       |

## Related

- [Pages](/docs/artifacts/pages/) and [Docs](/docs/artifacts/markdown/) describe the anchors for each
  type.
- [Edit a document in the browser](/docs/guides/edit-document/) covers the editor around comments.
- [Share with a person](/docs/guides/invite-people/) explains what each role can do.
