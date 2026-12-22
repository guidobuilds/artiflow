---
title: Check server health
description: Check that your Artiflow server is working, read its log and find the cause of a fault.
quadrant: how-to
reader: administrator
next:
  link: /docs/admin/fix-a-problem/
  label: Fix a server or sign-in problem
---

Needs server access.

Two web addresses and one log tell you whether Artiflow is working and why it is not.
`https://artifacts.example.com` is a placeholder for your address.

```text title="Prompt for your agent"
Something is wrong with our Artiflow at <address>: <what you see>. Diagnose it without changing
anything: no restarts, edits, migrations or deletes. Check health and version, the status of the
services and their recent logs. Remove passwords, keys, tokens, private links and email addresses
from anything you show me. Tell me the most likely cause with the evidence, then propose a fix and
wait for my OK.
```

Replace `<address>` with your Artiflow address and `<what you see>` with the problem. Your agent needs
access to the server to read logs. You approve any fix.

## Check health and version

```sh
curl -sS https://artifacts.example.com/api/health
# {"status":"ok","checks":{"database":"ok","storage":"ok"}}
curl -sS https://artifacts.example.com/api/version
# {"version":"0.11.0","revision":"<git sha>"}
```

The health address answers `200` when both the database and the file storage respond. Otherwise it
answers `503` with `"status":"degraded"` and marks the failing check as `"error"`. It never includes a
connection address or password, so you can point an uptime monitor at it.

If the version differs from `ARTIFLOW_VERSION` in `.env.prod`, the old release is still running.
`docker compose ps` also shows the health of the `api` service, which is checked every 30 seconds.

## Read the log

From `/opt/artiflow`:

```sh
docker compose --env-file .env.prod -f docker-compose.prod.yml logs -f api
docker compose --env-file .env.prod -f docker-compose.prod.yml logs migrate
```

At startup the API logs the address it listens on, your public address and which sign-in methods are
on. A bad setting produces `[api] configuration error:` followed by the variable name. The service
then restarts and repeats the error until you fix `.env.prod`.

Lines starting with `[staging-gc]`, `[revision-gc]` and `[asset-gc]` are automatic cleanups of
unfinished uploads and unused files. They run on their own. A `failed` count above zero, or
`listFailed=true`, points to a storage permission or availability problem. The cleanup runs again
later.

Administrator actions are also written to this log. Artiflow does not save the log to a file, so keep
it with your container logging if you need it. See
[Administrator log events](/docs/admin/log-events/).

## Common faults

| What you see                           | What to check                                                                                                |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Health answers `503`                   | The failing check is named. Check the database address and TLS, or the bucket, folder, endpoint and network. |
| A service exits right after starting   | The log names the invalid variable. Compare `.env.prod` with [Server settings](/docs/admin/settings/).       |
| `migrate` fails                        | The database is unreachable, or `DATABASE_URL` has no valid `sslmode`.                                       |
| No certificate                         | DNS, ports 80 and 443, or `ARTIFLOW_SITE_ADDRESS`.                                                           |
| Agents get `403` but the browser works | A proxy changes the `Host` header. Keep it, or add the name to `ARTIFLOW_ALLOWED_HOSTS`.                     |
| Agents get `401` on every request      | The agent never finished signing in, or lost its sign-in. Sign in again from the agent.                      |
| Agents fail after the address changed  | Connect each agent again under the new address.                                                              |
| The version is older than expected     | Check `ARTIFLOW_VERSION`, then run `pull` and `up -d` again.                                                 |

Artiflow has no built-in monitoring or alerts, and public links are not rate limited and do not
expire. Turn a public link off from the dashboard when it should stop working.
