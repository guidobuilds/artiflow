---
title: Back up and restore
description: Snapshot PostgreSQL and the artifact bytes together, restore them into a clean pair, and switch storage drivers without losing a revision.
quadrant: how-to
reader: operator
sidebar:
  order: 5
next:
  link: /docs/self-hosting/health-and-logs/
  label: Health, logs and diagnosis
---

Artiflow has no backup command, no retention policy and no scheduled export. The database and the bytes
are external services, and their backup tools are the supported path. This page covers what to copy, why
the two copies have to agree, and how to restore them.

## What to back up

| Data           | Where                                    | Copy with                                                        |
| -------------- | ---------------------------------------- | ---------------------------------------------------------------- |
| Metadata       | The external PostgreSQL database         | Provider snapshots, or `pg_dump` of the instance database        |
| Artifact bytes | The private bucket or the storage volume | Bucket versioning or replication, `rclone`, or a volume snapshot |

Every revision is one object under `artifacts/<revision id>`, and identical bytes published twice are two
objects. `assets/<sha256>` holds uploaded raster assets, content addressed. `staging/<sha256>` holds
incomplete uploads that the staging sweep deletes, so it is never a backup source.

Take the two snapshots close together. A database restored to a point before the bytes, or the reverse,
references revisions whose objects are missing, and those artifacts stop opening even though their
metadata exists. Keep every copy private: a public backup defeats the access model.

## Back up the database

```sh
pg_dump "postgresql://artiflow:<password>@<database host>:5432/artiflow?sslmode=require" \
  -Fc -f "artiflow-$(date +%F).dump"
```

`-Fc` writes the custom format that `pg_restore` reads. Move the file off the host: a dump carries every
account, session, grant and link hash. A provider snapshot is the same data at a point in time, and is
the simpler choice when the provider offers one.

## Back up the bucket

At the provider, versioning plus replication, or a scheduled copy. With `rclone`:

```sh
rclone copy s3remote:artiflow-bucket backupremote:artiflow/$(date +%F)/
```

`copy` adds and overwrites without deleting anything at the destination. Any client that preserves keys
works; the AWS CLI equivalent is `aws s3 sync`, plus `--endpoint-url` for a non-AWS provider.

## Back up the local volume

With the local driver every key is a file under `ARTIFLOW_STORAGE_LOCAL_ROOT`, which the production
stack mounts from the `artiflow_storage-data` volume. A stopped copy is enough for a small instance:

```sh
cd /opt/artiflow
docker compose --env-file .env.prod -f docker-compose.prod.yml stop api
docker run --rm -v artiflow_storage-data:/data -v "$PWD":/backup alpine \
  tar czf /backup/storage.tar.gz -C /data .
docker compose --env-file .env.prod -f docker-compose.prod.yml start api
```

A volume snapshot from the host or the provider is cleaner when one is available. `docker volume ls`
confirms the volume name if the stack directory or the project name differs.

## Restore

Restore into a new, empty database and an empty bucket or directory instead of overwriting the live
pair, then verify before switching traffic:

1. Provision the replacement database and bucket or volume.
2. Restore the database:

   ```sh
   pg_restore --no-owner -d "postgresql://artiflow:<password>@<database host>:5432/artiflow?sslmode=require" \
     artiflow-2026-12-06.dump
   ```

3. Copy the bytes back into the bucket or the mounted root, preserving every key.
4. Point `.env.prod` at the restored pair, then start the stack so pending migrations apply:

   ```sh
   docker compose --env-file .env.prod -f docker-compose.prod.yml pull
   docker compose --env-file .env.prod -f docker-compose.prod.yml up -d
   ```

5. Check `/api/health`, then open one HTML artifact, one Markdown document and one public share link.
6. Switch DNS or the proxy only when those checks pass.

`bun run deploy:down` stops and removes the containers and the stack network without `-v`, so the
database and the bucket are untouched and the `storage-data` volume survives. Never point
`test:integration`, `test:auth` or `test:oauth` at restored or production data: they write to the
services they are given.

## Switch the storage driver

The database stores logical keys only and nothing in it names the driver, so a switch is a copy and an
environment change: no schema change, no migration and no re-index.

1. Stop the API, so no revision is written while the bytes move:

   ```sh
   docker compose --env-file .env.prod -f docker-compose.prod.yml stop api
   ```

2. Copy the keys under `artifacts/` and `assets/` into the new location. `staging/` holds incomplete
   uploads the sweep already handles, so it can be skipped. `rclone` does it in both directions:

   ```sh
   rclone copy s3remote:artiflow-bucket /var/lib/artiflow/storage
   rclone copy /var/lib/artiflow/storage s3remote:artiflow-bucket
   ```

3. Compare counts and sizes on both sides before changing anything:
   `rclone size s3remote:artiflow-bucket` against
   `find /var/lib/artiflow/storage -type f | wc -l` and `du -sb /var/lib/artiflow/storage`. A missing
   object is invisible until someone opens the artifact it belongs to.
4. Change the driver in `.env.prod`: set `ARTIFLOW_STORAGE_DRIVER`, plus an absolute
   `ARTIFLOW_STORAGE_LOCAL_ROOT` on the mounted volume for `local`.
5. Start the API and check `/api/health`, then open an old artifact and a recent one. The readiness probe
   proves the location is reachable, not that every object arrived.
6. Remove the old copy only after those reads succeed.

## Next

[Health, logs and diagnosis](/docs/self-hosting/health-and-logs/) reads the endpoints and log lines that
tell you a restore or a driver switch went wrong.
