---
title: Back up, restore and test a restore
description: Copy your database, stored files and keys, bring them back, and prove that the copy works.
quadrant: how-to
reader: administrator
next:
  link: /docs/admin/move-storage/
  label: Move your files to other storage
---

Needs server access.

A complete backup has three parts, and you need all of them.

| Part              | Where it is                        | How to copy it                                                     |
| ----------------- | ---------------------------------- | ------------------------------------------------------------------ |
| Database          | Your PostgreSQL server             | `arti backup`, `pg_dump` or your provider's snapshots              |
| Stored files      | A bucket or a volume on the server | Bucket versioning or copy, or `arti backup --storage` for a volume |
| Settings and keys | `.env.prod`                        | A private, separate copy                                           |

Keep `ARTIFLOW_SECRET_ENCRYPTION_KEY` from `.env.prod` safe. Saved sign-in provider secrets cannot be read without it. Backups contain accounts and sessions, so keep every copy private and off the server.

```text title="Prompt for your agent"
Set up a backup of my Artiflow in /opt/artiflow. First find out, without printing secrets, where the database is and whether files are stored on this server or in a bucket. Propose what to back up, where to put it and how long to keep it, and ask before creating files, scheduling anything or stopping a service. Run one backup, show me the files with their sizes and checksums, and tell me plainly what is not covered. Do not restore anything.
```

You still choose where copies go, protect the keys and test a restore.

## Back up

```sh
arti backup --output /var/backups/artiflow --storage --retain-days 7
```

This writes a database dump and, for files stored on the server, an archive of them. It prints the size and checksum of each. `--retain-days 7` deletes older `artiflow-*` backups in that folder. To schedule it, add the command to cron from the folder that holds your Compose files.

With bucket storage, `arti backup` does not copy the bucket. Turn on versioning or replication at your provider, or copy it, for example with `rclone copy s3remote:artiflow-bucket backupremote:artiflow/$(date +%F)/`.

Take the database and file copies close together. If they are far apart, some artifacts may not open after a restore.

Without `arti` (releases before 0.9.0), dump the database with a `pg_dump` client:

```sh
pg_dump "postgresql://artiflow:<password>@<database-host>:5432/artiflow?sslmode=require" -Fc -f artiflow.dump
```

## Restore

:::caution
`--clean` replaces what is in the database. Everything created after the backup is lost. Restore into a new, empty database when you can.
:::

```sh
arti restore /var/backups/artiflow/<database-file>.dump --storage /var/backups/artiflow/<storage-file>.tar.gz
```

The command asks you to type the database name, stops the API, restores, updates the database and starts the API again. It refuses a database that already has tables unless you add `--clean`. With bucket storage, leave out `--storage` and restore the bucket with your provider's tools. If a step fails, the API stays stopped and the message says why.

## Test a restore

Do this on a spare server, never on the live one.

1. Create an empty database and an empty bucket or volume.
2. Point a copy of `.env.prod` at them, with the same keys.
3. Restore the database and the files.
4. Check `/api/health`, then sign in and open an older artifact, a Doc and a public link.

The test passed if all of them open. Repeat it from time to time.
