---
title: Health, logs and diagnosis
description: Read the health and version endpoints, follow the process log and the storage sweeps, and diagnose the faults a running instance reports.
quadrant: how-to
reader: operator
sidebar:
  order: 6
next:
  link: /docs/self-hosting/recovery/
  label: Recover access and remove a person
---

Two endpoints and one log stream tell you whether an instance is working and why it is not. This page
covers what each one reports, which routines write to the log on their own, and how to read the faults
an instance reports.

## Health and version

```sh
curl -sS https://artifacts.example.com/api/health
# {"status":"ok","checks":{"database":"ok","storage":"ok"}}
curl -sS https://artifacts.example.com/api/version
# {"version":"0.8.0","revision":"<git sha>"}
```

`/api/health` answers `200` only when both probes pass: `SELECT 1` on the database, and the storage
readiness probe (`HeadBucket` with the `s3` driver, a writable root with `local`). When one fails it
answers `503` with `"status":"degraded"` and names the failing check as `"error"`. The answer is
uncached, carries statuses only, and never includes a connection string. It is the right target for an
uptime check.

The `api` container runs the same probe as its Docker healthcheck every 30 seconds, with a 5-second
timeout, 3 retries and a 15-second start period, so `docker compose ps` shows the container's health
too.

`/api/version` is uncached and reports the release and the git revision the image was built from. A
version that differs from the `ARTIFLOW_VERSION` in `.env.prod` means the old image is still running.

## Follow the log

```sh
bun run deploy:logs
docker compose --env-file .env.prod -f docker-compose.prod.yml logs -f api
docker compose --env-file .env.prod -f docker-compose.prod.yml logs migrate
```

The first form works from a repository checkout. The API prints its configuration at startup without
printing any value:

```text
[api] listening on http://0.0.0.0:8787
[api] public origin https://artifacts.example.com
```

Two more lines state whether password sign-in is enabled and which social providers the stored
configuration offers. An invalid value stops the process before it listens:

```text
[api] configuration error: <reason naming the variable>
```

The process then exits with status `1`, and Compose restarts the container, so the error repeats until
`.env.prod` is fixed. Compare the file with
[Configuration](/docs/self-hosting/configuration/).

## The storage sweeps

The API runs three maintenance sweeps and writes one line for each run. Nothing schedules them from
outside the process.

Every 15 minutes, starting 15 seconds after boot, the staging sweep removes incomplete uploads:

```text
[staging-gc] expiredUploads=N candidates=M deleted=K failed=F
```

It deletes only `staging/<sha256>` objects that no open or unexpired upload needs. `failed` above zero
means an object could not be deleted: check storage permissions and availability.

Once a day, about a minute after boot, the revision sweep removes orphaned revision objects:

```text
[revision-gc] examined=N candidates=M deleted=K failed=F listFailed=true|false
```

It removes an `artifacts/<revision id>` object only when no revision row names it and storage reports it
older than 24 hours, so a commit that has written bytes but not yet its metadata row is never raced. A
run examines at most 2,000 keys in pages of 200 and keeps no cursor. `listFailed=true` means a listing
page could not be read and the run stopped early: check storage permissions and availability.

Once a day, about 90 seconds after boot, the asset sweep removes orphaned raster assets:

```text
[asset-gc] examined=N candidates=M deleted=K failed=F kept=K listFailed=true|false
```

It deletes an `assets/<sha256>` object only when no artifact asset row references it and storage reports
it older than 24 hours. `kept` counts objects a row started referencing between the read and the delete,
which the sweep then leaves in place.

## The administration log

Every administrative operation writes one JSON object per line to standard output; the two commands that
print a link write theirs to standard error. Nothing writes these lines to a file, so retention is
whatever your container logging keeps.
[Administer accounts and sign-in](/docs/self-hosting/administration/#the-administration-log) lists the
closed event set and what the lines never contain.

## Diagnose

| Symptom                                                       | Likely cause and check                                                                                                                      |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `/api/health` answers `503`                                   | The failing check is named in the body. Check database credentials and TLS, the bucket name or root path, the endpoint, and reachability.   |
| A container exits right after `up -d`                         | The log starts with a configuration error naming the variable; compare `.env.prod` with [Configuration](/docs/self-hosting/configuration/). |
| `migrate` exits non-zero                                      | The database is unreachable, or `DATABASE_URL` lacks `sslmode=require` or `verify-full`.                                                    |
| The certificate never issues                                  | DNS does not point at the host yet, ports 80 and 443 are closed, or `ARTIFLOW_SITE_ADDRESS` is wrong.                                       |
| `403` from `/mcp` while the URL works in a browser            | The proxy sends a `Host` the origin does not cover. Preserve `Host`, or add the authority to `ARTIFLOW_ALLOWED_HOSTS`.                      |
| `401` on every MCP call                                       | The client never completed sign-in, or it discarded its token. Run the client's login again.                                                |
| An MCP client fails after the origin changed                  | `ARTIFLOW_PUBLIC_ORIGIN` moved the issuer and every resource identifier. Re-register the client and authenticate it again.                  |
| `/api/version` shows an older release                         | The old image is still running. Check the `ARTIFLOW_VERSION` Compose reads, then pull and `up -d` again.                                    |
| `[staging-gc]` or `[revision-gc]` reports `failed` above zero | Storage permissions or availability. Objects that could not be deleted are retried on the next run.                                         |

## Known limits

- There is no rate limiting on `/share`, and public links never expire. Renew or turn off a link from
  the Share window when it should stop working.
- Access tokens are 900-second JWTs. One cannot be revoked in isolation, but deactivating an account
  revokes every token issued to it and both bearer surfaces refuse it from the next request.
- There is no built-in monitoring, alerting or metrics endpoint. The administration lines are the audit
  record, and they are as durable as your process logging.
- There is no session-lifetime setting: sessions last seven days and are refreshed at most once a day.
- The sweeps keep no cursor and run on fixed intervals, so a storage outage delays a cleanup instead of
  pausing it.

## Next

[Recover access and remove a person](/docs/self-hosting/recovery/) is the procedure for an instance with
no administrator and for someone who has to lose access today.
