---
title: Share with a person
description: Invite an existing account to read an artifact, see who has access, and remove an invitation.
quadrant: how-to
reader: user
sidebar:
  order: 8
next:
  link: /docs/guides/public-link/
  label: Publish a public link
---

An invitation gives one person on the same instance read access to one artifact. This guide invites
that person, checks the list, and removes access again.

## Prerequisites

- The artifact is yours: only the owner shares or deletes it.
- The person has an account on the same Artiflow instance. An invitation does not create an account.

## Steps

1. Open the share dialog:
   - In the library, open the row menu (**⋯**, "More actions for the title") and choose **Share…**.
   - In the Markdown editor, choose **Share…** in the top bar.
   - On a Page or a Design, open the document menu on the title and choose **Share…**.
2. In **Share “title”**, type the person's email address under **Invite by email**. The hint reads
   **They need an account on this server. They can read, not edit.**
3. Choose **Share**. The address appears under **People with access** as **Reader**, with you as
   **Owner** above it.
4. Ask the person to open **Shared with me** in their own library. The row carries your email.
5. To remove access, choose **Remove** on that person's row. The account stops reading the artifact on
   its next open.

## What the invited person sees

- The artifact in **Shared with me**, opened read-only: a Doc in the editor with **View only**, a Page
  in its viewer, a Deck on its deck screen, a Design on a read-only canvas.
- No **Share…** and no **Delete…**. Their row menu offers **Open** and a disabled **Shared by** line
  that names the owner.
- No commenting. An invitation from this dialog is a reader invitation.

The access model also names an `editor` role and a `commenter` role, but no dashboard screen grants
them today. If your instance gives someone one of those roles, that person edits or comments according
to the role.

## Verify it worked

- [ ] **People with access** lists the address once, as **Reader**.
- [ ] The person sees the artifact under **Shared with me**.
- [ ] The person opens it and cannot edit or comment.
- [ ] After **Remove**, the row is gone and the artifact disappears from their **Shared with me**.

## Troubleshooting

| Message on the form                                        | Meaning                                                       | Fix                                                            |
| ---------------------------------------------------------- | ------------------------------------------------------------- | -------------------------------------------------------------- |
| **No user with that email address has an account here.**    | The address is not registered on this instance                | Check the spelling; ask your operator to invite the person      |
| **You cannot share an artifact with your own account.**     | You are already the owner                                     | Nothing to share; the artifact is already yours                 |
| **That account can already read this artifact.**            | An invitation already exists for that account                 | Check the list above the form                                   |
| **Enter one valid email address, then try again.**          | The field does not hold one email address                     | Type one address, without spaces or a second address            |
| **This artifact is not yours, or it no longer exists.**     | You are not the owner, or the artifact was deleted            | Share from the owner's account                                  |

A deactivated account cannot be invited: the form answers as if no account existed. An invitation made
before the account was deactivated keeps its row, so a reactivated account returns to the artifact it
already had. See [Recover access and remove a person](/docs/self-hosting/recovery/).

## Related

- [How it works](/docs/use/how-it-works/) explains owners, invitations and the access model.
- [Publish a public link](/docs/guides/public-link/) shares with someone who has no account.
- [Delete an artifact](/docs/guides/delete-artifact/) removes the artifact and every invitation.
