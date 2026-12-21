---
title: Share with a person
description: Invite an existing account to read, comment or edit an artifact, change their role, and remove their access.
quadrant: how-to
reader: user
sidebar:
  order: 8
next:
  link: /docs/guides/public-link/
  label: Publish a public link
---

An invitation gives one person on the same instance access to one artifact with a role: **Can view**,
**Can comment** or **Can edit**. This guide invites that person, changes the role, and removes access
again.

## Prerequisites

- The artifact is yours: only the owner shares or deletes it.
- The person has an account on the same Artiflow instance. An invitation does not create an account.

## Steps

1. Open the share surface:
   - In the library, open the row menu (**⋯**, "More actions for the title") and choose **Share…**. The
     window is titled **Share “title”**.
   - In a Doc editor, on a Page, on a Design or on a Deck, choose **Share** in the top bar. The
     window opens under the bar, anchored to the right.
2. In the email field, labelled **Email**, type the person's address. Choose the role for this
   invitation under **Role for the invitation**: **Can view**, **Can comment** or **Can edit**. It
   starts in **Can view**.
3. Choose **Invite**, or press Enter in the email field. Until the address looks like an email the
   button is grey with the reason **Write an email first**; while it sends it reads **One moment**.
   When it works the field empties and the person appears in the list with the chosen role.
4. Change a person's role with the select labelled **Role for their-email**. The old value stays on
   screen until the server confirms. Choose **Remove** in that select to take their access away at
   once.
5. Ask the person to open **Shared with me** in their own library. The row carries your email.

![The Share window for Untitled document: you as Owner, the invited accounts with their role selects, and the public link row reading Anyone with the link can view.](../../../../assets/docs/share-dialog.png)

## What the invited person sees

- The artifact in **Shared with me**, opened with their role. A **Can view** account sees a Doc in the
  editor whose status window says **You can view**, a Page in its viewer, a Deck on its deck screen, a
  Design on a read-only canvas. **Can comment** adds comments and, in a Docs v2 document, the
  **Suggesting** mode; **Can edit** adds editing, suggestion decisions, history restore and block
  protection where the type has an editor.
- No **Share** button and no **Delete** in the title menu. Their library row menu offers **Open** and
  a disabled **Shared by** line that names the owner.
- Changes apply on the next request, including within an open document: an editor changed to **Can
  view** can no longer write there.

## Verify it worked

- [ ] The people list shows the address once, with the chosen role.
- [ ] The person sees the artifact under **Shared with me**.
- [ ] The person can do what the role allows and nothing more.
- [ ] After **Remove**, the row is gone and the artifact disappears from their **Shared with me**.

## Troubleshooting

| Message on the form                                               | Meaning                                            | Fix                                                               |
| ----------------------------------------------------------------- | -------------------------------------------------- | ----------------------------------------------------------------- |
| **No user with that email address has an account here.**          | The address is not registered on this instance     | Check the spelling; ask your operator to invite the person        |
| **You cannot share an artifact with your own account.**           | You are already the owner                          | Nothing to share; the artifact is already yours                   |
| **That account already has access. Change its role in the list.** | An invitation already exists for that account      | Change the role in the people list instead of inviting them again |
| **Enter one valid email address, then try again.**                | The field does not hold one email address          | Type one address, without spaces or a second address              |
| **This artifact is not yours, or it no longer exists.**           | You are not the owner, or the artifact was deleted | Share from the owner's account                                    |

A deactivated account cannot be invited: the form answers as if no account existed. An invitation made
before the account was deactivated keeps its row, so a reactivated account returns to the artifact it
already had. See [Recover access and remove a person](/docs/self-hosting/recovery/).

## Related

- [How it works](/docs/use/how-it-works/) explains owners, invitations and the access model.
- [Publish a public link](/docs/guides/public-link/) shares with someone who has no account.
- [Delete an artifact](/docs/guides/delete-artifact/) removes the artifact and every invitation.
