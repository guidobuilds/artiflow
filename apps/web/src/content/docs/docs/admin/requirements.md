---
title: Requirements and planning
description: Know what to arrange before you install Artiflow, including the host, hostname, database and file storage.
quadrant: how-to
reader: administrator
next:
  link: /docs/admin/install/
  label: Install Artiflow
---

Needs server access.

Artiflow runs on one host at one public address. The database and the stored files are yours to
provide and to back up. Arrange everything on this page before you install.
`https://artifacts.example.com` is a placeholder for your own address.

## Check a server with your agent

```text title="Prompt for your agent"
Check whether this server is ready for Artiflow at <artifacts.example.com>. Only look; change and
install nothing. Check that it runs Linux with Docker and Compose v2, that the name resolves to this
server, that ports 80 and 443 are free and as far as you can tell reachable, that I have a
PostgreSQL 16 database reachable over TLS, and that I have either a private S3-compatible bucket or
a disk volume. Ask me for what you cannot see. Never ask me to paste a password or key, and never
print one. End with a table: item, ready or not, what I must do.
```

Replace `<artifacts.example.com>` with your hostname. Your agent only reads. You still provide the
database, the storage, the DNS record and the firewall rules. Reachability from the internet cannot
be proven from inside the server.

## What you provide

| Requirement                       | Detail                                                                                                                  |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| A Linux host with Docker          | Docker Engine with the Compose v2 plugin. Images are published for `linux/amd64` and `linux/arm64`.                     |
| A dedicated hostname              | Artiflow uses the whole address. A path such as `example.com/artiflow/` is not supported.                               |
| DNS and open ports                | An `A` or `AAAA` record pointing at the server, and inbound TCP 80 and 443 open, so a certificate can be issued.        |
| PostgreSQL 16                     | Holds accounts, sessions, artifact details, versions, access, links and comments.                                       |
| A private bucket or a disk volume | Holds the stored files. A bucket must already exist and stay private. A local folder must be an absolute, mounted path. |

You do not need Bun, Node.js or a copy of the source code on the server. Artiflow never creates the
database, the database role or the bucket.

## The database

The database connection must use TLS in production. The connection address must end with
`sslmode=require`, `sslmode=verify-ca` or `sslmode=verify-full`; anything else stops the server at
startup. `verify-full` also checks the server certificate and hostname. The rule applies to a
database on the same host too, so enable TLS in PostgreSQL first.

To create the role and database on a PostgreSQL you manage, replace the values in angle brackets and
run:

```sh
psql "postgresql://<admin>@<database host>:5432/postgres?sslmode=require" \
  -c "create role artiflow login password '<password>'" \
  -c "create database artiflow owner artiflow"
```

Artiflow creates and updates its own tables on each deployment.

## Where files are stored

| Choice  | Files live in                  | Prepare                                                                     |
| ------- | ------------------------------ | --------------------------------------------------------------------------- |
| `s3`    | A private S3-compatible bucket | The `https` endpoint, bucket name, region, access key and secret key.       |
| `local` | A volume on the server         | Room for every version. The stack mounts it at `/var/lib/artiflow/storage`. |

Every version is stored in full, even when two are identical, so size the storage for the total
number of versions, not the number of artifacts. A bucket keeps your files if the server is lost. A
local volume is simpler for one server, and you must back it up like the database. See
[Back up, restore and test a restore](/docs/admin/backup-restore/).

## Before you continue

- `docker compose version` reports a v2 version.
- The hostname resolves to the host, and ports 80 and 443 are reachable.
- A connection to PostgreSQL 16 succeeds with TLS.
- A private bucket exists, or a disk has room for the local volume.

To try Artiflow on your own computer first, follow [Set up your environment](/docs/developers/set-up/).
Do not carry that development setup to a server.
