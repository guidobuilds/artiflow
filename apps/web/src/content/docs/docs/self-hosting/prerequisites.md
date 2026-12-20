---
title: Prerequisites
description: The host, domain, database and object storage an Artiflow instance needs before you download a release.
quadrant: how-to
reader: operator
sidebar:
  order: 1
next:
  link: /docs/self-hosting/installation/
  label: Install Artiflow
---

Artiflow runs on one host at one public origin, with PostgreSQL and artifact storage outside the
application containers. This page lists every piece you arrange before the first deployment, so the
install that follows has no hidden step.

`https://artifacts.example.com` stands for your instance throughout this section. Replace it with your
own origin.

## What the stack runs

`docker-compose.prod.yml` starts four services from published images:

| Service   | Role                                                                              |
| --------- | --------------------------------------------------------------------------------- |
| `web`     | Caddy 2 on ports 80 and 443: TLS, the static dashboard, and the reverse proxy     |
| `api`     | The Bun API and the `/mcp` endpoint, with no published port                       |
| `print`   | Minimal sandboxed Chromium service reached over a private Unix socket, no network |
| `migrate` | One-shot: applies the pending database migrations, then exits                     |

PostgreSQL and the artifact bytes are not part of the stack. With the `s3` driver the containers hold
no state of their own; with the `local` driver a named volume holds every stored byte.

## What you provide

| Requirement                           | Detail                                                                                                                                                           |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A Linux host with Docker              | Docker Engine with the Compose v2 plugin. The published images are multi-arch (`linux/amd64` and `linux/arm64`), so an x86 VPS and an ARM host both work.        |
| A dedicated hostname                  | Artiflow owns the whole origin: dashboard, `/api`, `/mcp`, discovery and viewer routes share it. A path prefix such as `example.com/artiflow/` is not supported. |
| DNS and open ports                    | An `A` or `AAAA` record for the hostname pointing at the server, and inbound TCP 80 and 443 open. Caddy uses them to obtain and renew the certificate.           |
| PostgreSQL 16                         | Metadata only: accounts, sessions, artifacts, revisions, grants, links and comments. Version 16 is what the repository tests against.                            |
| A private bucket, or a mounted volume | Artifact bytes. A bucket must already exist and stay private. A local root must be an absolute path on a mounted volume.                                         |
| Nothing else on the server            | The stack pulls and runs release images, so the host needs no Bun, no Node.js and no repository checkout.                                                        |

The server never creates the database, the role or the bucket. Everything is an external service with
credentials you supply.

## The database

Supply a database and a role the API can use, and put the connection URL in `DATABASE_URL`.

In production the connection must use TLS. `config.ts` accepts `sslmode=require`, `verify-ca` and
`verify-full`, and rejects `disable`, `allow`, `prefer` and a URL without an `sslmode` value at startup.
`verify-full` also checks the server certificate and hostname. The rule applies to a database on the
same host as to a managed one: enable TLS in PostgreSQL before you deploy.

Create the role and the database on a PostgreSQL you manage with:

```sh
psql "postgresql://<admin>@<database host>:5432/postgres?sslmode=require" \
  -c "create role artiflow login password '<password>'" \
  -c "create database artiflow owner artiflow"
```

Replace `<admin>`, `<database host>` and `<password>` with your own values.

You create no tables by hand. The `migrate` service applies every pending Drizzle migration on each
deployment, and the API starts only after it exits `0`.

## The storage driver

Two drivers hold the bytes, and `ARTIFLOW_STORAGE_DRIVER` selects one. When it is unset, the driver is
derived: the four `ARTIFLOW_S3_*` values select `s3`, `ARTIFLOW_STORAGE_LOCAL_ROOT` alone selects
`local`, and neither falls back to `s3`, whose missing values then fail startup.

| Driver  | Bytes live in                                                            | Prepare                                                                                                        |
| ------- | ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| `s3`    | An existing private bucket, under `artifacts/`, `assets/` and `staging/` | The endpoint, bucket name, region, access key and secret. The endpoint must be `https` in production.          |
| `local` | A directory under `ARTIFLOW_STORAGE_LOCAL_ROOT`, same key layout         | A mounted volume with room for every revision; the stack mounts `storage-data` at `/var/lib/artiflow/storage`. |

Each revision is one object under `artifacts/<revision id>`, and identical bytes stored twice are two
objects, so size the bucket or the volume for the sum of revisions, not the number of artifacts.
`staging/<sha256>` holds incomplete uploads that a sweep deletes, and is never a source of truth.

A local root must be absolute and must sit on a mounted volume. The container is recreated from the
image on every deploy, so bytes written to its own filesystem disappear. The API logs one warning naming
the root when the local driver is active.

A bucket keeps the containers stateless and outlives the host. A local volume is simpler for a single
server, and it has to be backed up like the database; [Back up and restore](/docs/self-hosting/backups/)
covers both.

## Rehearse on a laptop

To try the instance before you rent a host, run the repository locally. This path needs Bun `>=1.2`,
Node.js `>=24.0.0` and a PostgreSQL database. No bucket is required, because `setup:local` selects the
local driver under the git-ignored `.runtime/storage` directory.

```sh
bun install
bun run setup:local
# edit .env.local: DATABASE_URL
bun run check:local
bun run db:migrate
bun run dev
```

Open <http://127.0.0.1:5173/>. The development profile also enables demo sign-in and in-browser account
creation; it exists only while `NODE_ENV=development`, `ARTIFLOW_DEMO_AUTH=1` and a loopback
`ARTIFLOW_PUBLIC_ORIGIN` are all true, and startup refuses any other combination. Do not carry that
profile to a server. [Development setup](/docs/internals/development/) covers the rest.

`docker-compose.yml` in the repository is a disposable test stack: PostgreSQL and a Garage bucket on
loopback ports, with fixed credentials that are only valid there. It is not a deployment, and the
production stack has no PostgreSQL service of its own.

## What you should have

- [ ] `docker compose version` answers with a v2 version.
- [ ] The hostname resolves to the host, and ports 80 and 443 are reachable from the internet.
- [ ] A PostgreSQL 16 connection succeeds with `sslmode=require` or `verify-full`.
- [ ] A private bucket exists, or a volume is mounted for the local driver.
- [ ] `openssl rand -hex 32` has produced the value for `ARTIFLOW_AUTH_SECRET`.

## Next

[Install Artiflow](/docs/self-hosting/installation/) deploys the pinned release on this host.
