---
title: Administrator overview
description: What an administrator does in Artiflow, which tasks need server access, and how to avoid locking everyone out.
quadrant: explanation
reader: administrator
next:
  link: /docs/admin/invite-people/
  label: Invite people to Artiflow
---

Browser only. This page explains the two kinds of administrator work and the risks to know before you change anything. Server tasks, listed further down, also need access to the machine that runs Artiflow.

## Work you do in the browser

If your account has the administrator role, open the account menu in your library and choose **Administration**. From there you can:

- [Invite people](/docs/admin/invite-people/)
- [Manage people](/docs/admin/manage-people/): names, roles, password reset links and sessions
- [Remove someone's access](/docs/admin/remove-access/)
- [Choose how people sign in](/docs/admin/sign-in-methods/), including [Google or GitHub](/docs/admin/google-github/) and [single sign-on](/docs/admin/single-sign-on/)
- [Set up email delivery](/docs/admin/email/) for invitations and password reset links

Every account starts as a member. All administrators have the same rights.

## Work that needs server access

Another person may look after the server. These tasks are theirs: [plan](/docs/admin/requirements/), [install](/docs/admin/install/), [upgrade](/docs/admin/upgrade/), [back up and restore](/docs/admin/backup-restore/), [check health](/docs/admin/server-health/) and [recover access](/docs/admin/recover-access/).

## Do not lock yourself out

:::caution

- **The last administrator is not protected.** You can remove your own role or deactivate the only other administrator, and Artiflow will not stop you. Keep at least two administrators. Someone with server access can [restore the role](/docs/admin/recover-access/).
- **Every sign-in method can be turned off.** No server command turns one back on. Keep at least one method working and test it before you end your session.
- **The encryption key protects your provider secrets.** If it is changed or lost, Google or GitHub can disappear from the sign-in page while still showing as enabled, and a stored email credential stops being readable. Back the key up with your database.
  :::

If something already went wrong, start at [Fix a server or sign-in problem](/docs/admin/fix-a-problem/).
