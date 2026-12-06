---
title: Operate and upgrade
description: Health checks, upgrades, backups and restore for a self-hosted Artiflow instance whose PostgreSQL, bucket or storage volume are managed outside the API.
quadrant: how-to
reader: operator
sidebar:
  order: 2
next:
  link: /docs/self-hosting/administration/
  label: Administer accounts and sign-in
---

Operating Artiflow is mostly operating two services. PostgreSQL holds every record, and artifact bytes
live in a private bucket or on a mounted volume. With the `s3` driver the containers are stateless. This
page covers the routine work: checking health, applying a release, backing up and restoring, moving the
bytes to another driver, and rotating the signing secret.

## Health and logs

```sh
curl -sS https://artifacts.example.com/api/health
bun run deploy:logs
```

`/api/health` returns `200` with `{"status":"ok","checks":{"database":"ok","storage":"ok"}}` when the
database probe and the storage probe both pass, and `503` with `"status":"degraded"` when either fails.
It is uncached, reports statuses only, and is the right endpoint for an uptime check. The stack's API
container runs the same probe as its Docker healthcheck every 30 seconds.

The API log includes a staging sweep line every 15 minutes:

```text
[staging-gc] expiredUploads=N candidates=M deleted=K failed=F
```

`failed` above zero means staging objects could not be deleted; check storage permissions and
availability. The sweep only deletes `staging/<sha256>` objects no open or unexpired upload needs.

A second sweep runs once a day, about a minute after start, and logs:

```text
[revision-gc] examined=N candidates=M deleted=K failed=F listFailed=true|false
```

It removes an `artifacts/<revision id>` object only when no revision row names it and the storage
reports it older than 24 hours, so a commit that has written bytes but not yet its metadata row is
never raced. Each run examines at most 2,000 keys in pages of 200 and keeps no cursor, and it never
touches the database. `listFailed=true` means a listing page could not be read, so the run stopped
early and retried nothing: check storage permissions and availability.

Administration writes one JSON object per line to standard output, and the console commands that print
a link write theirs to standard error so standard output stays the link alone. The event set is closed
in code, every line carries no credential, token, link or request body, and the events are described
for operators in
[Administer accounts and sign-in](/docs/self-hosting/administration/#the-administration-log). Every
command's output, exit status and refusals are in
[Console commands](/docs/self-hosting/console-commands/). Nothing
writes these lines to a file: retention is whatever your container logging keeps.

## Invitation-only registration

Public self-service sign-up is closed, so an account is created only from an invitation the operator
issues. The command runs wherever the API configuration is available; in the production stack that is
the `api` service:

```sh
bun run user:invite person@example.com
docker compose --env-file .env.prod -f docker-compose.prod.yml exec api bun run user:invite person@example.com
```

It prints exactly one URL and nothing else. Hand that URL to the person directly; do not post it in a
shared channel. The link is single use, expires 24 hours after it is issued, and opens a registration
form whose email address is fixed. Only a SHA-256 digest of the token is stored, so a database read
never yields a usable link. The command's syntax, exit status and every refusal are in
[Console commands](/docs/self-hosting/console-commands/).

The URL looks like `https://artifacts.example.com/register#token=…`, and the token travels in the
fragment: the page reads it there and sends it to the API in the request body, so it never appears in a
query string or a server access log. Opening the page only previews the invitation — a load consumes
nothing — and the form shows the fixed email as read-only, asking for a name and a password and
nothing else. Completing it creates the account and the page then signs in through the normal password
login and lands on the library. If the account is created but that automatic sign-in fails, the page
shows the created confirmation with a link to the sign-in form instead of retrying the consumed
invitation; every later attempt with the same link is refused.

Possession of the link is not proof of the mailbox, so the created account keeps
`emailVerified: false`, no email is sent, and there is no SMTP setup or admin panel anywhere in the
flow. Accounts created this way sign in exactly like any other password account.

The command refuses an address that already belongs to an account, exits with status `1` and writes one
line to stderr. It never resets a password and changes no other account. A malformed address, a missing
or extra argument, and any `--force`-style flag are refused the same way. No email is sent: delivering
the link is the operator's job.

It reads the same environment as the API, including `ARTIFLOW_STORAGE_DRIVER` and the values of the
selected driver (`ARTIFLOW_S3_*` or `ARTIFLOW_STORAGE_LOCAL_ROOT`), so run it where that environment
exists rather than exporting a partial set by hand.

## Password reset

There is no automatic recovery and no public "forgot password" page: an existing account holder gets a
new password only from a link the operator issues. The command runs wherever the API configuration is
available; in the production stack that is the `api` service:

```sh
bun run user:reset-password person@example.com
docker compose --env-file .env.prod -f docker-compose.prod.yml exec api bun run user:reset-password person@example.com
```

It prints exactly one URL and nothing else. Hand that URL to the person out-of-band, exactly as an
invitation is delivered; no email is sent. The link is single use, expires 1 hour after it is issued,
and issuing a new link invalidates the earlier links still pending for that account. Only a SHA-256
digest of the token is stored, so a database read never yields a usable link.

The URL looks like `https://artifacts.example.com/reset-password#token=…`, and the token travels in the
fragment: the page reads it there and sends it to the API in the request body, so it never appears in a
query string or a server access log. Opening the page only previews the link — a load consumes
nothing — and the form shows the account's email as read-only, asking for a new password and its
confirmation under the same password policy as the rest of the application. Completing it changes the
password, invalidates every session that account had open, and shows a confirmation with a link to the
sign-in form. The person is not signed in automatically.

An expired, already used, replaced, tampered or incomplete link all show one generic refusal that asks
for a new link, so the page never reveals which of those happened. The command never creates an account
and never changes a password by itself; an address no account uses is refused with status `1` and one
line on stderr, and a malformed address, a missing or extra argument, and any flag are refused the same
way. Without a valid link there is no way to start the change from the web.

## Upgrades

A release is a pair of immutable images built by CI from a semver tag and published to GHCR, plus the
Compose file that belongs to that tag. `ARTIFLOW_VERSION` in `.env.prod` selects the release: the tag
without the leading `v`. The stack never builds on the host, so an upgrade refreshes the stack file,
changes one value and pulls. `latest` is published for convenience and must not be used in production;
pin the exact release.

Migrations are additive and idempotent, and there are no down migrations. The `migrate` container
applies whatever is pending and exits; the API starts only after it succeeds. Because that step is
forward only, **back up the database and the bucket first** (see [Backups](#backups-you-own-them)).

```sh
# 0. refresh the stack file from the release tag; keep the previous copy for a rollback
cp docker-compose.prod.yml docker-compose.prod.yml.previous
curl -fsSL "https://raw.githubusercontent.com/guidobuilds/artiflow/v0.5.0/docker-compose.prod.yml" \
  -o docker-compose.prod.yml
# 1. set ARTIFLOW_VERSION=0.5.0 in .env.prod
# 2. pull the release and restart
docker compose --env-file .env.prod -f docker-compose.prod.yml pull
docker compose --env-file .env.prod -f docker-compose.prod.yml up -d
# 3. confirm what is running
curl -sS https://artifacts.example.com/api/version
```

Step 0 matters on the first upgrade of an older install and whenever a release changes the stack
definition: a Compose file that still declares `build:` cannot pull the pinned images. Refreshing it on
every release is safe, because the file is the same one the release was verified with.

`/api/version` answers `{"version":"0.5.0","revision":"<git sha>"}`, so the pin, the image and the
running process can be compared without opening a container. Re-running a release against an unchanged
database is a no-op. From a repository checkout, `bun run deploy:up` performs the same pull and start.

A rollback is the same steps with the previous version, and the shell overrides `--env-file`, so it is
one pair of commands:

```sh
cp docker-compose.prod.yml.previous docker-compose.prod.yml
ARTIFLOW_VERSION=0.4.1 docker compose --env-file .env.prod -f docker-compose.prod.yml pull
ARTIFLOW_VERSION=0.4.1 docker compose --env-file .env.prod -f docker-compose.prod.yml up -d
```

Restore the previous stack file only if the release that is being rolled back changed it; keeping the
copy costs nothing and makes the rollback independent of what changed.

An image rollback does not revert the schema. Migrations have to stay expand/contract so release N-1
keeps running on the schema release N migrated: a column or a table the previous version reads is
dropped only once no supported version reads it. When a release is not backward compatible, the only
way back is restoring the backup taken before the upgrade.

For a local instance the same step is `bun run db:migrate`. Run an upgrade against a staging instance,
or at least against a disposable copy of the database and bucket, before applying it to the instance
people depend on.

## Backups: you own them

Artiflow has no backup command, no retention policy and no scheduled export. Both backing services are
external and their backup tools are the supported path:

| Data           | Where                                 | What to back up                                                              |
| -------------- | ------------------------------------- | ---------------------------------------------------------------------------- |
| Metadata       | External PostgreSQL 16                | Provider snapshots or `pg_dump` of the instance database.                    |
| Artifact bytes | Private bucket, or the storage volume | Every object, versioning or provider replication; a volume snapshot locally. |

Bytes are stored per revision: each revision has one object under `artifacts/<revision id>`, and
identical bytes stored twice occupy two objects. Staging objects under `staging/<sha256>` are
transient and are garbage collected, so they are not a backup source.

Take the database snapshot and the storage snapshot close together. A database restored to a point
before the bucket or volume contents (or the reverse) references revisions whose bytes are missing, and
those artifacts stop opening even though their metadata exists. Keep bucket backups private; a public
copy defeats the access model.

## Storage driver, backup and switch

Two drivers hold the bytes, and which one is in use lives in the environment, not in the database:

| Driver  | Bytes live in                                                    | Back up with                                       |
| ------- | ---------------------------------------------------------------- | -------------------------------------------------- |
| `s3`    | The private bucket, under `artifacts/`, `assets/`, `staging/`    | Provider versioning, snapshots or `rclone sync`    |
| `local` | A directory under `ARTIFLOW_STORAGE_LOCAL_ROOT`, same key layout | A snapshot of the mounted volume, or `rsync` of it |

A local root holds one file per key and nothing else, so it is both the whole byte store and the thing
to back up:

- `artifacts/<revision id>`: one file per revision.
- `assets/<sha256>`: uploaded raster assets, content addressed.
- `staging/<sha256>`: incomplete uploads, garbage collected, never a backup source.

Treat the directory like the database: same schedule, same retention, same off-host copy. A volume
snapshot is the cleanest option; for a small instance a stopped copy is enough:

```sh
cd /path/to/deployment
docker compose --env-file .env.prod -f docker-compose.prod.yml stop api
docker run --rm -v artiflow_storage-data:/data -v "$PWD":/backup alpine \
  tar czf /backup/storage.tar.gz -C /data .
docker compose --env-file .env.prod -f docker-compose.prod.yml start api
```

### Move the bytes to another driver

Nothing in the database names the driver, and the rows store logical keys only, so a switch is a copy:
no schema change, no migration and no re-index.

1. Stop the API so no revision is written while bytes move:
   `docker compose --env-file .env.prod -f docker-compose.prod.yml stop api`.
2. Copy the keys under `artifacts/` and `assets/` into the new location. `staging/` holds incomplete
   uploads the staging sweep already handles, so it can be skipped. Any client that preserves paths
   works; `rclone` does it in both directions:

   ```sh
   rclone copy s3remote:artiflow-bucket /var/lib/artiflow/storage
   rclone copy /var/lib/artiflow/storage s3remote:artiflow-bucket
   ```

   The equivalent with the AWS CLI is `aws s3 cp <dir> s3://<bucket> --recursive`, plus
   `--endpoint-url` for a non-AWS provider.

3. Compare counts and sizes on both sides before changing anything: `rclone size <remote>` against
   `find /var/lib/artiflow/storage -type f | wc -l` and `du -sb /var/lib/artiflow/storage`. A missing
   object is invisible until someone opens the artifact it belongs to.
4. Change the driver in `.env.prod`: set `ARTIFLOW_STORAGE_DRIVER`, and for `local` an absolute
   `ARTIFLOW_STORAGE_LOCAL_ROOT` on the mounted volume. Keep the old location until the instance has
   served artifacts from the new one.
5. Start the API and check `/api/health`, then open an old artifact and a recent one with the viewer.
   The readiness probe only proves the location is reachable, not that every object arrived.
6. Remove the old copy only after those reads succeed.

## Restore

Restore into a new, empty database and an empty bucket or storage directory instead of overwriting the
live pair, then verify before switching traffic:

1. Provision the replacement database and bucket or volume, and restore both snapshots into them.
2. Keep the bucket private, or the volume writable only by the API user, and give the API credentials
   that only reach it.
3. Point `.env.prod` at the restored pair and run `pull` and `up -d`, so pending migrations apply.
4. Check `/api/health`, open one HTML artifact, one Markdown document and one public share link.
5. Switch DNS or the proxy only when those checks pass.

`bun run deploy:down` stops and removes the containers and the stack network; the database and the
bucket are untouched because they live outside the stack, and the `storage-data` volume survives
because `down` runs without `-v`. Never point the integration suites at restored or
production data: `test:integration`, `test:auth` and `test:oauth` write to the services they are given.

## Secrets

- `ARTIFLOW_AUTH_SECRET` is at least 32 characters and signs sessions and tokens. Rotating it means
  sessions and refresh tokens issued under the old value stop verifying, so plan for everyone to sign
  in again. `bun run setup:local` and `bun run setup:auth` manage the local file; production keeps the
  value in `.env.prod` (mode `0600`).
- `ARTIFLOW_SECRET_ENCRYPTION_KEY` protects the client secrets stored from the interface. Without it a
  credential cannot be saved; with a different one, a stored credential cannot be decrypted, the
  provider or connection it belongs to stops being offered and the credential has to be re-entered.
  Keep it stable and in the same backup as the database.
- Social providers are optional and the environment is only a seed: the pairs are adopted on the first
  boot of an instance with no stored access configuration, and are ignored afterwards. A half-configured
  pair still fails startup naming the variables. Manage providers on `/admin/access`.
- `.env.prod` is never committed. `bun run setup:local` refuses to read or modify an env file it does
  not own, and the API's configuration errors name variables, never values.

## Known limits

- There is no rate limiting on `/share`, and public links never expire. Rotate or revoke a link from
  the dashboard when it should stop working.
- Access tokens are 900-second JWTs. One cannot be revoked in isolation, but deactivating an account
  revokes every token issued to it and both bearer surfaces refuse it from the next request.
- There is no built-in monitoring, alerting or metrics endpoint. The structured administration lines
  are the audit record, and they are as durable as your process logging.
- The production stack does not publish the documentation site, and a fresh-machine production
  bootstrap has not been verified end to end.

## Troubleshooting

| Symptom                                            | Check                                                                                                                           |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `/api/health` is `503`                             | Database and storage probes; credentials, TLS, bucket name or root path, endpoint reachability.                                 |
| `403` from `/mcp` while the URL works in a browser | The proxy sends a `Host` the origin does not cover. Preserve `Host` or add it to `ARTIFLOW_ALLOWED_HOSTS`.                      |
| `401` on every MCP call                            | Sign-in never completed, or the client discarded its token; re-run the client's login.                                          |
| MCP client fails after the origin changed          | `ARTIFLOW_PUBLIC_ORIGIN` moved the issuer; re-register the client and authenticate it again.                                    |
| Certificate never issues                           | Ports 80/443 reachable, DNS already pointing at the server, `ARTIFLOW_SITE_ADDRESS` correct.                                    |
| Containers exit after a config change              | Startup names the invalid variable; compare `.env.prod` with the table in [Install Artiflow](/docs/self-hosting/installation/). |

## Next

If the instance is healthy but an agent cannot publish, continue with
[Connect an agent](/docs/connect/mcp/) and [Share with a person](/docs/guides/invite-people/). For people
rather than agents, continue with [Administer accounts and sign-in](/docs/self-hosting/administration/),
[Identity providers](/docs/self-hosting/identity-providers/) and
[Recover access and remove a person](/docs/self-hosting/recovery/).
