---
title: Upgrade and roll back
description: Move a running instance to a new release and back to the previous one, with the database and the bytes backed up first.
quadrant: how-to
reader: operator
sidebar:
  order: 4
next:
  link: /docs/self-hosting/backups/
  label: Back up and restore
---

A release is a semver tag, two immutable images built by CI from that tag, and the Compose file the
release was verified with. An upgrade refreshes the stack file, changes one value and pulls. A rollback
repeats the upgrade with the previous version. Neither touches the host, and neither reverts the schema.

## Before you upgrade

- Back up the database and the artifact bytes. Migrations are forward only, so a backup is the only way
  back from a release that is not backward compatible. [Back up and restore](/docs/self-hosting/backups/)
  covers both snapshots.
- Read the release notes. `latest` is published for convenience and must not be used in production: pin
  the exact release.
- Rehearse on a staging instance, or at least on a disposable copy of the database and the bucket.

## Upgrade

```sh
cd /opt/artiflow
cp docker-compose.prod.yml docker-compose.prod.yml.previous
curl -fsSLO "https://github.com/guidobuilds/artiflow/releases/download/v0.8.0/docker-compose.prod.yml"
# set ARTIFLOW_VERSION=0.8.0 in .env.prod
docker compose --env-file .env.prod -f docker-compose.prod.yml pull
docker compose --env-file .env.prod -f docker-compose.prod.yml up -d
docker compose --env-file .env.prod -f docker-compose.prod.yml ps
curl -sS https://artifacts.example.com/api/version
```

`/api/version` answers `{"version":"0.8.0","revision":"<git sha>"}`, so the pin, the image and the
running process can be compared without opening a container.

Refreshing the stack file matters whenever a release changes it, and on the first upgrade of an install
that still declares `build:`: a Compose file with a build section cannot pull the pinned images.
Replacing it on every release is safe, because it is the file that release was tested with. The
`migrate` container applies whatever is pending and exits before the API starts, and re-running a
release against an unchanged database is a no-op.

## Roll back

```sh
cd /opt/artiflow
cp docker-compose.prod.yml.previous docker-compose.prod.yml
ARTIFLOW_VERSION=0.7.0 docker compose --env-file .env.prod -f docker-compose.prod.yml pull
ARTIFLOW_VERSION=0.7.0 docker compose --env-file .env.prod -f docker-compose.prod.yml up -d
curl -sS https://artifacts.example.com/api/version
```

A value set in the shell wins over the env file, so these two commands run the previous images without
editing `.env.prod`. Change the file afterwards if the rollback becomes permanent. Restore the previous
stack file only if the release changed it; keeping the copy costs nothing and makes the rollback
independent of what changed.

### What a rollback does not do

An image rollback does not revert the schema. Migrations are additive and idempotent, there are no down
migrations, and release N-1 only keeps running on the schema release N migrated while the schema stays
expand/contract: a column or a table the previous version reads is dropped only once no supported
version reads it. When a release is not backward compatible, the way back is restoring the backup taken
before the upgrade.

## From a repository checkout

`bun run deploy:up` performs the same pull and start with the same `.env.prod`, and `bun run deploy:logs`
follows the stack:

```sh
ARTIFLOW_VERSION=0.8.0 bun run deploy:up
bun run deploy:logs
```

`bun run deploy:build` builds the three images from the checkout instead, through
`docker-compose.build.yml`, which is how you test a change before it is released. A local development
instance applies the same migrations with `bun run db:migrate`.

## If an upgrade fails

| Symptom                                                   | Check                                                                                                                                                            |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `migrate` exits non-zero and the API never starts         | `docker compose --env-file .env.prod -f docker-compose.prod.yml logs migrate`. A production database needs `sslmode=require` or `verify-full` in `DATABASE_URL`. |
| `api` exits and the log starts with a configuration error | The message names the invalid variable; compare `.env.prod` with [Configuration](/docs/self-hosting/configuration/).                                             |
| The stack still serves the old version                    | `ARTIFLOW_VERSION` was not changed in the file Compose reads, or `pull` fetched nothing. `/api/version` reports what is running.                                 |
| The images cannot be pulled                               | The tag is misspelled, or it has no published images. Use the tag as released, with the leading `v`.                                                             |

## Next

[Back up and restore](/docs/self-hosting/backups/) takes the snapshots an upgrade depends on and puts
them back after a failure.
