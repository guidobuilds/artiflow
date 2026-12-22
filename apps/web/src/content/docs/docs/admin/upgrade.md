---
title: Upgrade and roll back
description: Move your server to a new release, check that it works and go back if it does not.
quadrant: how-to
reader: administrator
next:
  link: /docs/admin/backup-restore/
  label: Back up, restore and test a restore
---

Needs server access.

An upgrade changes the release your server runs. Expect a short interruption while the services restart. The database is migrated forward when the new release starts, and going back does not undo that change.

```text title="Prompt for your agent"
Upgrade my Artiflow in /opt/artiflow. First inspect only: the running version, the latest release, the release notes in between, changes to docker-compose.prod.yml and env.prod.example, and any new files the Compose file needs. Then give me a plan that includes a backup of both the database and the stored files, and how to go back. Do not print .env.prod or other secrets. Wait for my explicit OK before backing up, changing files or restarting. Afterwards confirm the version and health. If something fails, stop and report. Do not restore or delete anything without asking.
```

You still approve the plan and confirm that the stored files are backed up.

## Before you upgrade

- [Back up](/docs/admin/backup-restore/) the database and the stored files. A backup is the only way back from a release that changed the database in a way the old release cannot read.
- Read the release notes, and choose an exact version. Do not use `latest`.
- If you can, try the upgrade on a copy of your server first.

:::caution
Release 0.11.0 replaces Markdown documents with structured Docs. Existing Markdown documents are
not converted: the library shows them as unsupported and their public links stop serving content.
Export any Markdown document you want to keep before upgrading. Importing it afterwards creates a
new Doc with a new address and does not carry over history, comments, suggestions or share links.
:::

## Upgrade

The examples use `0.11.0` and `https://artifacts.example.com`. Replace them with your version and address. The download address has a `v` before the version. `ARTIFLOW_VERSION` does not.

```sh
cd /opt/artiflow
cp docker-compose.prod.yml docker-compose.prod.yml.previous
curl -fsSLO "https://github.com/guidobuilds/artiflow/releases/download/v0.11.0/docker-compose.prod.yml"
mkdir -p docker
curl -fsSL "https://github.com/guidobuilds/artiflow/releases/download/v0.11.0/print-seccomp.json" -o docker/print-seccomp.json
curl -fsSL "https://github.com/guidobuilds/artiflow/releases/download/v0.11.0/print-seccomp.LICENSE" -o docker/print-seccomp.LICENSE
curl -fsSL "https://github.com/guidobuilds/artiflow/releases/download/v0.11.0/print-seccomp.NOTICE" -o docker/print-seccomp.NOTICE
# set ARTIFLOW_VERSION=0.11.0 in .env.prod
docker compose --env-file .env.prod -f docker-compose.prod.yml pull
docker compose --env-file .env.prod -f docker-compose.prod.yml up -d
docker compose --env-file .env.prod -f docker-compose.prod.yml ps
curl -sS https://artifacts.example.com/api/version
```

The last command reports the running version. Then open an older artifact to check that it loads.

If you have the [`arti` command](/docs/admin/commands/) on the server, `arti deploy up --version 0.11.0 --backup` asks you to confirm, backs up, pulls, starts and waits for the health check. Its backup covers the database only, so copy the stored files yourself. It does not download a new Compose file unless your install is a Git checkout, so do that step first.

## Roll back

:::caution
Going back to an older release does not return the database to its earlier shape. If the old release cannot work with it, [restore the backup](/docs/admin/backup-restore/) you took before upgrading. Anything created since that backup is lost.
:::

Use the version you ran before.

```sh
cd /opt/artiflow
cp docker-compose.prod.yml.previous docker-compose.prod.yml
ARTIFLOW_VERSION=0.10.0 docker compose --env-file .env.prod -f docker-compose.prod.yml pull
ARTIFLOW_VERSION=0.10.0 docker compose --env-file .env.prod -f docker-compose.prod.yml up -d
curl -sS https://artifacts.example.com/api/version
```

A value set on the command line wins over `.env.prod`. If you stay on the old release, change the file too. Releases before 0.9.0 do not include `arti`.

## If an upgrade fails

| What you see                                         | What to check                                                                                                                                                    |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The `migrate` service fails and the API never starts | `docker compose --env-file .env.prod -f docker-compose.prod.yml logs migrate`. A production database needs `sslmode=require` or `verify-full` in `DATABASE_URL`. |
| The `api` service stops with a configuration error   | The message names the setting. Compare `.env.prod` with [Server settings](/docs/admin/settings/).                                                                |
| The old version is still running                     | Check `ARTIFLOW_VERSION` in the file Compose reads, then pull again.                                                                                             |
| The images cannot be pulled                          | Check the version number. Write it without the leading `v`.                                                                                                      |
