---
title: Install Artiflow
description: Deploy the released Artiflow images with Docker Compose, pin the version, obtain TLS from Caddy, and verify the instance before anyone signs in.
quadrant: how-to
reader: operator
sidebar:
  order: 2
next:
  link: /docs/self-hosting/first-administrator/
  label: The first administrator
---

This page takes a prepared host to a verified instance: the release files, the environment file, the
pinned version, TLS and the checks that prove the deployment works. [Prerequisites](/docs/self-hosting/prerequisites/)
covers the host, the database and the bucket or volume you need first.

:::note
The examples use release `v0.8.0`, whose images are tagged `0.8.0`. Replace the tag and the version with
the release you are installing: the tag keeps the leading `v`, and `ARTIFLOW_VERSION` does not.
:::

## 1. Create the deployment directory

```sh
sudo mkdir -p /opt/artiflow
sudo chown "$USER" /opt/artiflow
cd /opt/artiflow
```

Every later command on this page runs from `/opt/artiflow`.

## 2. Download the release files

Each release publishes `docker-compose.prod.yml` and `env.prod.example` as downloads. Fetch both from
the tag you are deploying, so the stack file matches the images it will run:

```sh
TAG=v0.8.0
curl -fsSLO "https://github.com/guidobuilds/artiflow/releases/download/$TAG/docker-compose.prod.yml"
curl -fsSL "https://github.com/guidobuilds/artiflow/releases/download/$TAG/env.prod.example" -o .env.prod
chmod 600 .env.prod
```

`ls -l` shows both files, and `.env.prod` is readable and writable by your user only.

## 3. Generate the secrets

```sh
openssl rand -hex 32
openssl rand -base64 32
```

The first value is `ARTIFLOW_AUTH_SECRET`: it signs sessions and tokens, needs at least 32 characters,
and a placeholder-looking value is refused at startup. The second is
`ARTIFLOW_SECRET_ENCRYPTION_KEY`: it encrypts the provider credentials stored from the administration
area. Without it, saving a credential on `/admin/access` or `/admin/sso` is refused.

## 4. Fill in `.env.prod`

The template leaves `ARTIFLOW_VERSION` empty on purpose. Set every value below. `ARTIFLOW_VERSION` and
`ARTIFLOW_SITE_ADDRESS` have no default, and Compose refuses to start while either is unset.

| Variable                         | Value                                                                                                                                                             |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ARTIFLOW_VERSION`               | The release tag without the leading `v`, here `0.8.0`. Selects both images on GHCR.                                                                               |
| `ARTIFLOW_SITE_ADDRESS`          | The public hostname Caddy serves, here `artifacts.example.com`. Use `:80` for a smoke test without DNS.                                                           |
| `ARTIFLOW_PUBLIC_ORIGIN`         | `https://` plus that hostname, as a bare origin with no trailing path.                                                                                            |
| `ARTIFLOW_AUTH_SECRET`           | The value from `openssl rand -hex 32`.                                                                                                                            |
| `ARTIFLOW_SECRET_ENCRYPTION_KEY` | The value from `openssl rand -base64 32`. Recommended: without it no provider credential can be stored.                                                           |
| `DATABASE_URL`                   | `postgres://` URL of the external database. Production requires TLS: append `?sslmode=require`, or `?sslmode=verify-full` to verify the certificate and hostname. |
| `ARTIFLOW_STORAGE_DRIVER`        | `s3` or `local`. Leave it empty to derive the driver from the values you fill in.                                                                                 |
| `ARTIFLOW_STORAGE_LOCAL_ROOT`    | Only with `local`: `/var/lib/artiflow/storage`, the path the stack mounts.                                                                                        |
| `ARTIFLOW_S3_ENDPOINT`           | Only with `s3`: the provider's `https` endpoint. Plain `http` is rejected in production.                                                                          |
| `ARTIFLOW_S3_BUCKET`             | Only with `s3`: the existing private bucket, lowercase, 3 to 63 characters.                                                                                       |
| `ARTIFLOW_S3_ACCESS_KEY_ID`      | Only with `s3`: a credential that can read and write that bucket.                                                                                                 |
| `ARTIFLOW_S3_SECRET_ACCESS_KEY`  | Only with `s3`: the matching secret.                                                                                                                              |
| `ARTIFLOW_S3_REGION`             | Only with `s3`: the provider region, `auto` for Cloudflare R2.                                                                                                    |
| `ARTIFLOW_S3_FORCE_PATH_STYLE`   | Only with `s3`: `1` for R2 and most non-AWS providers, `0` for virtual-host addressing.                                                                           |

With the `local` driver, set `ARTIFLOW_STORAGE_DRIVER=local` and keep the root below, or comment out the
whole `ARTIFLOW_S3_*` block. With the `s3` driver the file reads like this, with your own host and
credentials:

```text
ARTIFLOW_VERSION=0.8.0
ARTIFLOW_SITE_ADDRESS=artifacts.example.com
ARTIFLOW_PUBLIC_ORIGIN=https://artifacts.example.com
ARTIFLOW_AUTH_SECRET=<openssl rand -hex 32 output>
DATABASE_URL=postgres://artiflow:<password>@db.example.com:5432/artiflow?sslmode=verify-full
ARTIFLOW_S3_REGION=auto
ARTIFLOW_S3_ENDPOINT=https://<account id>.r2.cloudflarestorage.com
ARTIFLOW_S3_BUCKET=artiflow
ARTIFLOW_S3_ACCESS_KEY_ID=<access key>
ARTIFLOW_S3_SECRET_ACCESS_KEY=<secret key>
ARTIFLOW_S3_FORCE_PATH_STYLE=1
```

Three optional entries sit in the same file. `ARTIFLOW_ALLOWED_HOSTS` adds `host[:port]` authorities the
MCP endpoint trusts, for a proxy that sends a `Host` the public origin does not match.
`ARTIFLOW_INTERNAL_ORIGIN` sets the origin the API uses for its own JWKS fetch.
`ARTIFLOW_AUTH_GITHUB_*` and `ARTIFLOW_AUTH_GOOGLE_*` are a first-boot seed: a complete pair is adopted
when the instance has no stored access configuration yet, and ignored after that, because providers are
managed on `/admin/access`. [Administer accounts and sign-in](/docs/self-hosting/administration/#existing-installations-and-the-environment)
covers that rule.

## 5. Start the stack

```sh
docker compose --env-file .env.prod -f docker-compose.prod.yml pull
docker compose --env-file .env.prod -f docker-compose.prod.yml up -d
docker compose --env-file .env.prod -f docker-compose.prod.yml ps -a
```

`pull` fetches the `api`, `print` and `web` images at the pinned `ARTIFLOW_VERSION`. `up -d` runs the
one-shot `migrate` container, then starts `api`, `print` and `web`. In `ps -a`, `api` reports `Up
(healthy)` once its start period ends, `print` and `web` report `Up`, and `migrate` has exited with
status `0`.

Read the migration result once:

```sh
docker compose --env-file .env.prod -f docker-compose.prod.yml logs migrate
```

```text
[migrate] migrations applied to the configured database; already-applied migrations are tracked and skipped.
```

Follow the running stack with `docker compose --env-file .env.prod -f docker-compose.prod.yml logs -f`.
The API exits at startup when its configuration is invalid, and the message names the variable, never
its value.

From a repository checkout the same sequence is `bun run deploy:up`, `bun run deploy:logs` and
`bun run deploy:down`. `bun run deploy:build` builds the three images from the checkout instead of pulling
them, for a change that has no release yet.

## 6. Obtain the certificate

When `ARTIFLOW_SITE_ADDRESS` is a hostname, Caddy requests a certificate over ACME and serves the site on
443, redirecting port 80. It needs the DNS record in place and both ports reachable. The certificate and
its account key live in the `caddy-data` volume, so a redeploy reuses them; keep that volume with the
stack.

With DNS not ready, `ARTIFLOW_SITE_ADDRESS=:80` serves plain HTTP for a smoke test. Set
`ARTIFLOW_PUBLIC_ORIGIN` to the matching `http://` address, and change both to `https` once DNS answers.

The `web` container proxies `/api`, `/mcp`, `/.well-known`, `/share` and `/artifact` to `api:8787` and
serves the dashboard for every other path. Caddy passes the original `Host` through. The MCP transport
trusts only the public origin host, the loopback API authority outside production, and any
`ARTIFLOW_ALLOWED_HOSTS` entry, so a second proxy that rewrites `Host` makes `/mcp` answer `403`.

## 7. Verify the instance

```sh
curl -sS https://artifacts.example.com/api/health
# {"status":"ok","checks":{"database":"ok","storage":"ok"}}
curl -sS https://artifacts.example.com/api/version
# {"version":"0.8.0","revision":"<git sha>"}
```

`/api/health` answers `200` only when both probes pass: `SELECT 1` on the database, and the storage
readiness probe (`HeadBucket` with the `s3` driver, a writable root with `local`). When one fails it
answers `503` with `"status":"degraded"`. The body carries statuses only, never a connection string.
`/api/version` reports the release and the git revision the image was built from, so it proves the
running containers match the `ARTIFLOW_VERSION` you pinned. In the answer, `<git sha>` stands for that
commit and is different on every release.

Discovery is public and needs no session:

```sh
curl -sS https://artifacts.example.com/.well-known/oauth-protected-resource
curl -sS https://artifacts.example.com/.well-known/oauth-authorization-server/api/auth
```

An unauthenticated MCP request answers `401` with a `WWW-Authenticate` bearer challenge pointing back at
that metadata:

```sh
curl -sS -o /dev/null -D - -X POST https://artifacts.example.com/mcp \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  --data '{"jsonrpc":"2.0","id":1,"method":"initialize"}'
```

## Check your work

- [ ] `ps -a` shows `api` healthy, `print` and `web` up, and `migrate` exited with `0`.
- [ ] `/api/health` answers `200` with both checks `ok`.
- [ ] `/api/version` reports the version you set in `ARTIFLOW_VERSION`.
- [ ] The origin opens the sign-in page in a browser, with a valid certificate and no warning.
- [ ] An unauthenticated `POST /mcp` answers `401` with a `WWW-Authenticate` header.

The instance has no accounts yet. Registration is closed in every profile and the API refuses
`POST /api/auth/sign-up/email`, so the dashboard offers no working **Create an account** entry. The next
page creates the first account with an invitation and grants it the administrator role.

:::caution
The production stack, its images and its reverse-proxy contract exist in the repository, but this guide
has not been rehearsed end to end on a fresh machine. Run the first deployment against a disposable
database and bucket, complete the checks above, and only then point the real hostname and data at it.
:::

## Next

[The first administrator](/docs/self-hosting/first-administrator/) creates the first account and the
role that can administer the instance.
