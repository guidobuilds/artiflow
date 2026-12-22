---
title: Recover access
description: Get an administrator back, reset a password, block a person or remove an account from the server.
quadrant: how-to
reader: administrator
next:
  link: /docs/admin/commands/
  label: Server commands
---

Needs server access.

Use this page when the dashboard cannot help: nobody can administer the server, a person has to be blocked and you cannot sign in, or an account has to be removed for good. If an administrator can still sign in, use [Manage people](/docs/admin/manage-people/) or [Remove someone's access](/docs/admin/remove-access/).

```text title="Prompt for your agent"
Help me recover administrator access to my Artiflow in /opt/artiflow. First list the current administrators and tell me the result. Do not print .env.prod or other secrets. Do not create links yourself, give me the command to run. Show me each command that changes an account and wait for my OK.
```

The commands below run in the `api` container. Start each one with:

```sh
docker compose --env-file .env.prod -f docker-compose.prod.yml exec api
```

They need release 0.9.0 or later. See [Server commands](/docs/admin/commands/).

## Get an administrator back

Nothing stops the last administrator from being demoted or deactivated.

1. Run `arti admin list`. No output means there is no administrator.
2. Run `arti admin grant person@example.com` for an existing, active account.
3. If the person has no account, run `arti user invite person@example.com`, let them finish signing up, then grant.

Granting the role does not reactivate a deactivated account. Use `arti user activate person@example.com` for that.

## Reset a password

```sh
arti user reset-password person@example.com
```

Send the printed link to the person privately. When [email delivery](/docs/admin/email/) is on, the command also emails the link and reports the result on standard error. It works once, for 1 hour, and a new link cancels the earlier one.

## Sign-in itself is broken

If company single sign-on fails and administrators still have another method, open `/login?fallback=1` on your Artiflow address. No command changes sign-in methods. If every method was turned off, the commands here cannot turn one back on, so test a new method before turning off the old one.

## Block someone now

```sh
arti user deactivate person@example.com
```

This blocks sign-in, ends their sessions, disconnects their agents and turns off the public links to their artifacts. Their content stays. `arti user activate` lets them sign in again, but does not bring back the links or agent connections.

## Remove an account for good

:::caution
A purge cannot be undone. [Back up](/docs/admin/backup-restore/) first. If you only need to stop access, deactivate instead.
:::

Choose what happens to their artifacts.

```sh
arti user purge person@example.com --reassign-to owner@example.com
arti user purge person@example.com --delete-content
```

The first moves their artifacts, comments and the access they gave to another account. Public links keep working. The second deletes their artifacts, the comments they wrote anywhere (including on other people's artifacts) and the access they gave to others.

The command asks you to type the address again. A different answer changes nothing.
