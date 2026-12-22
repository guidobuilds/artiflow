---
title: Manage people
description: Find an account, change its name, email or role, send a password reset link and close sessions.
quadrant: how-to
reader: administrator
next:
  link: /docs/admin/remove-access/
  label: Remove someone's access
---

Browser only. Open the account menu, choose **Administration**, then **Users**.

![The Users list showing one administrator and one member, both active.](../../../../assets/docs/admin-users.png)

## Find someone

Search by name or email, or filter by role, status and access method. The list shows 20 accounts per page. Choose **Edit** on a row to make changes.

## Change a name or email

Change **Name** or **Email** and choose **Save changes**. It takes effect at once, without verifying the new mailbox. Linked sign-in methods stay attached to the account.

## Change a role

Under **Role**, choose **Member** or **Administrator**. The change applies to the person's next action. Read the [lockout risks](/docs/admin/) before removing an administrator.

## Send a password reset link

1. Choose **Issue reset link**.
2. Copy the link right away. It is shown only once.
3. Send it to the person yourself, unless [email delivery](/docs/admin/email/) is on: then the reset link is also emailed to the account address.

The link works once and expires after 1 hour. A new link replaces the previous one. When the person sets a new password, all their sessions end and they sign in again. Deactivated accounts cannot get a link from this page.

## Close sessions

Choose **Open sessions** to see where the account is signed in. **Close** ends one session and **Close all sessions** ends them all. The person has to sign in again on those browsers. Their password and work stay as they are. To cut all access, including connected agents, [remove their access](/docs/admin/remove-access/).

## Password rules

Under **Password policy** you set the minimum length (8 to 128, default 12) and whether uppercase letters, lowercase letters, numbers and symbols are required. All four are required by default. New rules apply the next time a password is set. Existing passwords keep working.
