---
title: Install Artiflow
description: Install a pinned Artiflow release with Docker Compose, check that it works and create the first administrator.
quadrant: how-to
reader: administrator
next:
  link: /docs/admin/server-health/
  label: Check server health
---

Needs server access.

At the end you have Artiflow running over HTTPS, with one administrator account. First meet the
[requirements](/docs/admin/requirements/). `artifacts.example.com` is a placeholder for your hostname.

:::caution
Installing opens ports 80 and 443 to the internet and changes the database. This path has not been
rehearsed from start to end on a fresh machine. Try it first with a disposable database and storage.
:::

## Install with your agent

```text title="Prompt for your agent"
Install Artiflow release v0.11.0 on this server in /opt/artiflow for <artifacts.example.com>, using
the release files from https://github.com/guidobuilds/artiflow. First inspect: if an installation,
containers or volumes already exist, stop and tell me. Download docker-compose.prod.yml,
env.prod.example and print-seccomp.json from that release (save the second as .env.prod, mode 600,
and the third as docker/print-seccomp.json), then check whether the compose file needs other local
files and get them from the same release. Generate
ARTIFLOW_AUTH_SECRET (openssl rand -hex 32) and ARTIFLOW_SECRET_ENCRYPTION_KEY
(openssl rand -base64 32) straight into the file without showing them. Let me type the database
address and storage keys into the file myself. Never print .env.prod, run "docker compose config"
without --quiet, or show container environment variables. Show me the plan and wait for my OK before
starting the services. Afterwards check that the migration finished, the services are up,
/api/health is ok, /api/version matches and the certificate is valid. Do not create accounts.
```

Replace `<artifacts.example.com>` with your hostname. You still create the database and bucket, set
the DNS record, type the secrets, store a safe copy of the two generated keys and approve the plan.
It worked when the health check reports `ok` and the sign-in page opens over HTTPS. Then
[create the first administrator](#create-the-first-administrator).

## Install by hand

### 1. Download the release files

The tag keeps the leading `v`. The image version, `0.11.0`, does not.

```sh
sudo mkdir -p /opt/artiflow
sudo chown "$USER" /opt/artiflow
cd /opt/artiflow
TAG=v0.11.0
curl -fsSLO "https://github.com/guidobuilds/artiflow/releases/download/$TAG/docker-compose.prod.yml"
curl -fsSL "https://github.com/guidobuilds/artiflow/releases/download/$TAG/env.prod.example" -o .env.prod
mkdir -p docker
curl -fsSL "https://github.com/guidobuilds/artiflow/releases/download/$TAG/print-seccomp.json" -o docker/print-seccomp.json
curl -fsSL "https://github.com/guidobuilds/artiflow/releases/download/$TAG/print-seccomp.LICENSE" -o docker/print-seccomp.LICENSE
curl -fsSL "https://github.com/guidobuilds/artiflow/releases/download/$TAG/print-seccomp.NOTICE" -o docker/print-seccomp.NOTICE
chmod 600 .env.prod
```

Run every later command from `/opt/artiflow`.

### 2. Generate the two secrets

```sh
openssl rand -hex 32
openssl rand -base64 32
```

The first is `ARTIFLOW_AUTH_SECRET`, which signs sessions. The second is
`ARTIFLOW_SECRET_ENCRYPTION_KEY`, which protects the sign-in provider secrets you save in the
dashboard. Without it, saving such a secret is refused. Keep a copy of both somewhere safe.

### 3. Fill in `.env.prod`

With a bucket, the file reads like this:

```text
ARTIFLOW_VERSION=0.11.0
ARTIFLOW_SITE_ADDRESS=artifacts.example.com
ARTIFLOW_PUBLIC_ORIGIN=https://artifacts.example.com
ARTIFLOW_AUTH_SECRET=<first secret>
ARTIFLOW_SECRET_ENCRYPTION_KEY=<second secret>
DATABASE_URL=postgres://artiflow:<password>@db.example.com:5432/artiflow?sslmode=verify-full
ARTIFLOW_S3_REGION=auto
ARTIFLOW_S3_ENDPOINT=https://<account id>.r2.cloudflarestorage.com
ARTIFLOW_S3_BUCKET=artiflow
ARTIFLOW_S3_ACCESS_KEY_ID=<access key>
ARTIFLOW_S3_SECRET_ACCESS_KEY=<secret key>
ARTIFLOW_S3_FORCE_PATH_STYLE=1
```

To store files on the server instead, set `ARTIFLOW_STORAGE_DRIVER=local` and
`ARTIFLOW_STORAGE_LOCAL_ROOT=/var/lib/artiflow/storage`, and comment out the `ARTIFLOW_S3_*` lines.
`ARTIFLOW_VERSION` and `ARTIFLOW_SITE_ADDRESS` have no default. Every variable is described in
[Server settings](/docs/admin/settings/).

### 4. Start the services

```sh
docker compose --env-file .env.prod -f docker-compose.prod.yml pull
docker compose --env-file .env.prod -f docker-compose.prod.yml up -d
docker compose --env-file .env.prod -f docker-compose.prod.yml ps -a
docker compose --env-file .env.prod -f docker-compose.prod.yml logs migrate
```

`migrate` updates the database and exits with status `0`. Then `api` shows as healthy and `web` as up.
The migration log says `migrations applied to the configured database`. If a setting is invalid, the
API stops and its log names the variable.

With a hostname in `ARTIFLOW_SITE_ADDRESS`, the `web` service requests and renews the certificate
itself. It needs the DNS record and ports 80 and 443. It keeps the certificate in the `caddy-data`
volume, so keep that volume. For a test before DNS is ready, set `ARTIFLOW_SITE_ADDRESS=:80` and an
`http://` public origin, then change both to `https`.

If you put another proxy in front, it must keep the original `Host` header, or agents get `403`.

### 5. Check that it works

```sh
curl -sS https://artifacts.example.com/api/health
# {"status":"ok","checks":{"database":"ok","storage":"ok"}}
curl -sS https://artifacts.example.com/api/version
# {"version":"0.11.0","revision":"<git sha>"}
```

Also open your address in a browser. You should see the sign-in page with no certificate warning.

## Create the first administrator

A new server has no accounts, and nobody can register from the browser. You create the first account
with an invitation and then make it an administrator.

:::caution
The invitation link lets whoever holds it create the account. Run this command yourself, not through
an agent, and send the link only to that person. It works once and expires after 24 hours.
:::

```sh
docker compose --env-file .env.prod -f docker-compose.prod.yml exec api arti user invite person@example.com
```

The command prints a registration link. A new server sends no email until [email delivery](/docs/admin/email/) is set up, so the command only prints the link. Open the link, enter a name and a password, and submit. Loading the page alone does not use up the link.

![The invitation page with a fixed email address, a name field and a password field.](../../../../assets/docs/register.png)

Then make the account an administrator and confirm it:

```sh
docker compose --env-file .env.prod -f docker-compose.prod.yml exec api arti admin grant person@example.com
docker compose --env-file .env.prod -f docker-compose.prod.yml exec api arti admin list
```

The list shows one administrator address per line. Sign in at `https://artifacts.example.com/login`.
The account menu now offers **Administration**, where you can
[invite everyone else](/docs/admin/invite-people/). If nobody can get in later, see
[Recover access](/docs/admin/recover-access/).
