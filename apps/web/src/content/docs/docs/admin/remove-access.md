---
title: Remove someone's access
description: Deactivate an account so the person loses access at once, or delete it permanently from the server.
quadrant: how-to
reader: administrator
next:
  link: /docs/admin/log-events/
  label: Administrator log events
---

Browser only. Deactivating cuts a person's access and keeps their work. Permanent deletion, described at the end, needs server access.

## Deactivate an account

If the person is the only administrator, give someone else the role first.

1. Open **Administration**, then **Users**.
2. Choose **Edit** on the person's row.
3. Choose **Deactivate account**, read the dialog and confirm.

The person's row now shows **Deactivated**.

## What happens

- They can no longer sign in by any method.
- Their browser sessions end.
- Their connected agents and API clients stop working.
- Public links to their artifacts are turned off.
- Nobody can share anything new with them.

Nothing is deleted. Their artifacts and comments stay, and people they had shared with can still read them.

## Bring someone back

Choose **Reactivate account**. The person can sign in again and still has their work and access. Ended sessions, agent connections and public links do not come back. They sign in again, reconnect their agent and create any public link they still need.

## Delete an account permanently

Needs server access. This cannot be undone, so [take a backup](/docs/admin/backup-restore/) first. Choose one of these and run it where the [server commands](/docs/admin/commands/) work:

```sh
arti user purge person@example.com --reassign-to owner@example.com
arti user purge person@example.com --delete-content
```

`--reassign-to` moves their artifacts and comments to another existing account. `--delete-content` deletes their artifacts and every comment they wrote, including comments on other people's work, and removes access they had granted to others. The command asks you to type the address again before it runs.

If the person might come back, deactivate instead.
