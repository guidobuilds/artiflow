---
title: Read internal notifications
description: Open the notifications panel, see activity grouped by intervention, mark it read and understand who can see what.
quadrant: how-to
reader: user
sidebar:
  order: 12
next:
  link: /docs/use/
  label: Back to the overview
---

Internal notifications tell you about activity on the artifacts you own or share: an invitation, a
comment mention, a comment assignment, a reply, a stored suggestion, a decision on a suggestion and a
generation that stopped with pending sections. There is no email; the panel is the only inbox.

## Prerequisites

- You are signed in on the dashboard.
- Someone shared an artifact with you, mentioned or assigned you in a comment, proposed or decided a
  suggestion on your artifact, or an agent generation on your artifact stopped with pending sections.

## Steps

1. Find **Notifications** in the sidebar. When something is unread it carries a count.
2. Choose **Notifications**. The panel lists groups, newest first. Each group names the artifact and
   summarizes the people, their channel (Web, MCP, Plugin or API) and what they did.
3. Read the group. Activity from one intervention, such as the several suggestions or the mention and
   assignment an agent produced in one MCP session, appears as one group with its event count.
4. Choose **Mark as read** on one group, or **Mark all as read** for the whole panel.
5. Reload the page. Read state is stored per person, so the group stays read and the count stays
   gone.
6. Choose the artifact title in a group to open it.

## Verify it worked

- [ ] Each intervention appears once with its event count, not as one row per event.
- [ ] Marking read clears the count, and reloading keeps it cleared.
- [ ] If an owner removes your access to the artifact, its notifications disappear from your panel.
- [ ] A repeated action, such as replaying the same decision, never adds the notification twice.

## Limits

- Notifications are for the signed-in person only. An agent can list the same groups with the
  `artifact_list_notifications` MCP tool using an `artifacts:read` token, and never sees another
  person's notifications.
- The panel never shows document text: a notification carries the artifact title, actors, kinds and
  ids, nothing from the document, a comment body or a pending reservation.
