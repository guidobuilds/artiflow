---
title: Invite people to Artiflow
description: Create a single-use invitation link so a new person can set up an account.
quadrant: how-to
reader: administrator
next:
  link: /docs/admin/manage-people/
  label: Manage people
---

Browser only. An invitation is the way to create an account yourself. With single sign-on, accounts can also be created at first sign-in (see [Set up single sign-on](/docs/admin/single-sign-on/)). Public sign-up is closed.

## Send an invitation

1. Open the account menu and choose **Administration**, then **Invitations**.
2. Enter the person's address in **Email** and choose **Issue invitation**.
3. Copy the link right away. It is shown only once, and reloading the page loses it.
4. Send the link to the person yourself, unless [email delivery](/docs/admin/email/) is on: then the same call also emails the link.

The link works once, expires after 24 hours and only creates an account for that address. The person opens it, enters a name and a password, and lands in their library. They start as a member. To make them an administrator, see [Manage people](/docs/admin/manage-people/).

![The Create your account page with the invited email filled in, a Name field, the password rules and a Password field.](../../../../assets/docs/register.png)

## Replace or cancel a link

The **Invitations** page lists the links that are still waiting, with who issued them and when they expire.

- **Regenerate** creates a new link and stops the old one.
- **Revoke** stops the link.

An expired, used or revoked link shows one general message asking for a new invitation.

Inviting the address of a deactivated account reactivates that account. Completing the invitation sets a new password and keeps the existing name.

## The first account

A new server has no accounts, so the first invitation is made on the server. See [Install Artiflow](/docs/admin/install/).
