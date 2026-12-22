---
title: Server settings
description: Look up every environment variable an Artiflow server reads, its default and its rules.
quadrant: reference
reader: administrator
next:
  link: /docs/admin/commands/
  label: Server commands
---

Needs server access.

Set these variables in `.env.prod` on your server, keep that file at mode `0600`, then restart the
services. Artiflow reads them once, at startup. A missing or invalid value stops the server with a
message that names the variable and never shows its value. Release v0.10.0 does not have
`ARTIFLOW_DOC_HISTORY_AUTOMATIC_LIMIT` or the print service variables; they arrive in a later release.

## API process variables

The API service reads these.

| Variable                                                                | Required   | Default                   | Rule                                                                                                                                                                                                                                                                                                                                       |
| ----------------------------------------------------------------------- | ---------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `NODE_ENV`                                                              | no         | `development`             | `development`, `production` or `test`                                                                                                                                                                                                                                                                                                      |
| `DATABASE_URL`                                                          | **yes**    | none                      | `postgres://` or `postgresql://` connection string; production requires `sslmode=require`, `verify-ca` or `verify-full`                                                                                                                                                                                                                    |
| `ARTIFLOW_STORAGE_DRIVER`                                               | no         | inferred                  | `s3` or `local`; unset derives the driver from the storage variables below                                                                                                                                                                                                                                                                 |
| `ARTIFLOW_STORAGE_LOCAL_ROOT`                                           | with local | none                      | Absolute path the local driver writes under; a relative path is rejected                                                                                                                                                                                                                                                                   |
| `ARTIFLOW_AUTH_SECRET`                                                  | **yes**    | none                      | At least 32 characters, and a placeholder-looking value is rejected at startup; keep it stable across restarts or every session is invalidated                                                                                                                                                                                             |
| `ARTIFLOW_SECRET_ENCRYPTION_KEY`                                        | no         | none                      | 32 bytes as base64 (`openssl rand -base64 32`). Protects the credentials the administration surface stores; without it, saving a credential is refused instead of stored unprotected, and keep it stable because a stored credential encrypted under another key cannot be decrypted                                                       |
| `ARTIFLOW_S3_ENDPOINT`                                                  | with s3    | none                      | Absolute `http(s)` URL of the S3-compatible endpoint; it must be `https` in production                                                                                                                                                                                                                                                     |
| `ARTIFLOW_S3_BUCKET`                                                    | with s3    | none                      | Lowercase `[a-z0-9.-]`, 3-63 characters, starting and ending alphanumeric; must already exist and stay private                                                                                                                                                                                                                             |
| `ARTIFLOW_S3_ACCESS_KEY_ID`                                             | with s3    | none                      | Access key for the private bucket                                                                                                                                                                                                                                                                                                          |
| `ARTIFLOW_S3_SECRET_ACCESS_KEY`                                         | with s3    | none                      | Secret for the same key                                                                                                                                                                                                                                                                                                                    |
| `ARTIFLOW_S3_REGION`                                                    | no         | `us-east-1`               | Any region string your provider expects (`auto` on R2)                                                                                                                                                                                                                                                                                     |
| `ARTIFLOW_S3_FORCE_PATH_STYLE`                                          | no         | derived                   | `1` (path style), `0` (virtual-host) or unset: path style when the endpoint host is loopback, virtual-host otherwise                                                                                                                                                                                                                       |
| `ARTIFLOW_PUBLIC_ORIGIN`                                                | no         | `http://127.0.0.1:5173`   | Absolute `http(s)` origin with no path, query or fragment                                                                                                                                                                                                                                                                                  |
| `ARTIFLOW_API_HOST`                                                     | no         | `127.0.0.1`               | `127.0.0.1` or `0.0.0.0` only                                                                                                                                                                                                                                                                                                              |
| `ARTIFLOW_API_PORT`                                                     | no         | `8787`                    | Integer 1-65535                                                                                                                                                                                                                                                                                                                            |
| `ARTIFLOW_INTERNAL_ORIGIN`                                              | no         | `http://127.0.0.1:<port>` | Bare `http(s)` origin the process uses to fetch its own JWKS; derived on loopback even when the API binds `0.0.0.0`, so set it behind a sidecar or remapped port                                                                                                                                                                           |
| `ARTIFLOW_ALLOWED_HOSTS`                                                | no         | empty                     | Comma-separated `host[:port]` authorities, no scheme, path or wildcard                                                                                                                                                                                                                                                                     |
| `ARTIFLOW_DEMO_AUTH`                                                    | no         | off                       | `1` enables the local demo login; startup fails unless `NODE_ENV=development` **and** the public origin is loopback                                                                                                                                                                                                                        |
| `ARTIFLOW_DOC_HISTORY_AUTOMATIC_LIMIT`                                  | no         | `100`                     | Maximum automatic Docs versions kept per document, between `1` and `5000`. Named versions are never pruned; automatic versions referenced by `restoredFromVersionId` of a kept version are also kept. Pruning runs atomically with each write or named version and never touches content, permissions, protections or published revisions. |
| `ARTIFLOW_AUTH_GITHUB_CLIENT_ID` / `ARTIFLOW_AUTH_GITHUB_CLIENT_SECRET` | no         | not configured            | Both or neither: a half-set pair fails startup. Read once, on the first boot of an instance with no stored access configuration                                                                                                                                                                                                            |
| `ARTIFLOW_AUTH_GOOGLE_CLIENT_ID` / `ARTIFLOW_AUTH_GOOGLE_CLIENT_SECRET` | no         | not configured            | Both or neither: a half-set pair fails startup. Read once, on the first boot of an instance with no stored access configuration                                                                                                                                                                                                            |

Required is `DATABASE_URL` plus the values of the selected driver. Missing values are reported
together, so one run lists every gap. Errors mention names only: no password, bucket key or credential
ever reaches a log or a response body.

## Storage driver

Artifact bytes, assets and upload staging chunks are stored outside PostgreSQL. Two drivers exist and
`ARTIFLOW_STORAGE_DRIVER` selects one. When it is unset the driver is derived, in this order:

1. all four of `ARTIFLOW_S3_ENDPOINT`, `ARTIFLOW_S3_BUCKET`, `ARTIFLOW_S3_ACCESS_KEY_ID` and
   `ARTIFLOW_S3_SECRET_ACCESS_KEY` set: `s3`;
2. otherwise `ARTIFLOW_STORAGE_LOCAL_ROOT` set: `local`;
3. otherwise `s3`, whose missing values then fail startup with the four names.

An explicit value that is neither `s3` nor `local` fails startup instead of being ignored. The
`ARTIFLOW_S3_*` values only apply to `s3` and `ARTIFLOW_STORAGE_LOCAL_ROOT` only applies to `local`: a
value for the other driver is ignored, never a second location.

| Driver  | Where bytes live                          | Readiness probe                                                    |
| ------- | ----------------------------------------- | ------------------------------------------------------------------ |
| `s3`    | The private bucket                        | `HeadBucket` against the configured endpoint                       |
| `local` | Files under `ARTIFLOW_STORAGE_LOCAL_ROOT` | The root is created if missing and must be writable by the process |

Both drivers use the same logical keys (`artifacts/<uuid>`, `assets/<sha256>` and `staging/<sha256>`),
so the driver is invisible to the database, the API responses and the viewer, and switching drivers
needs no migration.

A single server can use `local` on a mounted volume. See
[Requirements and planning](/docs/admin/requirements/) and
[Back up, restore and test a restore](/docs/admin/backup-restore/).

## What the public origin decides

`ARTIFLOW_PUBLIC_ORIGIN` is the single source for every absolute URL the instance publishes:

| Derived value         | Form                                                   |
| --------------------- | ------------------------------------------------------ |
| OAuth issuer          | `<origin>/api/auth`                                    |
| MCP resource          | `<origin>/mcp`                                         |
| API v1 resource       | `<origin>/api/v1`                                      |
| Public link URL       | `<origin>/share/<token>`                               |
| Well-known documents  | `<origin>/.well-known/*`                               |
| Cookie-mutation guard | The exact `Origin` every dashboard mutation must carry |

Changing it re-points discovery, the JWT issuer and every resource identifier at once. Clients
registered and tokens issued under the previous origin stop matching, so treat a change of origin as a
deployment step: re-register clients and re-authenticate them afterwards. Use a bare origin: a value
with a path or query is rejected at startup rather than half-working later.

`ARTIFLOW_ALLOWED_HOSTS` exists for the one case the derived set cannot cover: a proxy that sends a
`Host` header the public origin does not match. The MCP transport compares the raw `Host` header by
string equality, and the trusted set is:

1. the public origin's host and port,
2. every entry in `ARTIFLOW_ALLOWED_HOSTS`,
3. the loopback API authority (`127.0.0.1:8787` by default), **outside production only**.

## Login availability

Which methods the sign-in page offers is stored configuration, and one deployment gate sits above it:

| Question                                 | Answered by                                                                                             |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Does password authentication exist here? | `NODE_ENV`, never a stored setting: production, or development with the demo login on a loopback origin |
| Is password sign-in offered?             | The stored access document, and the gate above                                                          |
| Are Google and GitHub offered?           | The stored access document                                                                              |
| Is the enterprise connection offered?    | The stored connection document                                                                          |

In production password authentication exists, so an existing account can sign in with it unless an
administrator has switched the method off on `/admin/access`. The stored configuration cannot open a
profile that has no password authentication, so the switch only ever narrows.

The Google and GitHub pairs above are a first-boot seed, not a live switch. On an instance with no
stored access configuration the first start writes them to the database and records that provenance;
after that the variables are never read again, a variable that stays set changes nothing and produces
one warning naming it, and providers are managed on `/admin/access`. A half-set pair still fails
startup, because the configuration parser reads it before the seed decides anything. See
[Administer accounts and sign-in](/docs/admin/sign-in-methods/).

Public account creation stays closed in every profile: registration is `false` in
`GET /api/auth/capabilities`, and accounts come only from an operator-issued invitation
(`arti user invite EMAIL`) or from just-in-time provisioning through the enterprise connection. The
invitation link opens its own fixed-email form and does not change that flag.

The browser reads the live answer from `GET /api/auth/capabilities` instead of guessing: `emailPassword`
reports whether password sign-in is offered, `socialProviders` lists the enabled providers,
`registration` carries account-creation availability, and an `sso` object appears while the enterprise
connection is published, with the label that connection shows. The sign-in page, the enterprise
connection and the password policy are documented on [Identity providers](/docs/admin/single-sign-on/)
and [Administer accounts and sign-in](/docs/admin/sign-in-methods/).

## Tooling and deployment variables

These are read by repository scripts, the container definitions or the viewer itself, not by the API
configuration:

| Variable                           | Read by                                   | Default                          | Purpose                                                                                  |
| ---------------------------------- | ----------------------------------------- | -------------------------------- | ---------------------------------------------------------------------------------------- |
| `ARTIFLOW_DEV_RUNTIME`             | `scripts/dev.mjs`                         | `bun`                            | Runtime for the API in development; `node` is the declared fallback                      |
| `ARTIFLOW_API_PROXY_TARGET`        | `apps/dashboard/vite.config.ts`           | `http://127.0.0.1:8787`          | API upstream for the Vite dev server proxy                                               |
| `ARTIFLOW_ALLOW_REMOTE_MIGRATE`    | migration script                          | off                              | `1` is required to migrate a non-loopback database; a loopback target needs nothing      |
| `ARTIFLOW_VERSION`                 | `docker-compose.prod.yml` services        | none (**required**)              | Release tag without the leading `v`; pins all three GHCR images                          |
| `ARTIFLOW_PROD_ENV_FILE`           | `docker-compose.prod.yml`                 | `.env.prod`                      | Which env file the production stack loads                                                |
| `ARTIFLOW_SITE_ADDRESS`            | `docker-compose.prod.yml` web service     | none (**required**)              | Public DNS name Caddy serves with TLS; `:80` for a smoke test without DNS                |
| `ARTIFLOW_DASHBOARD_DIST`          | `apps/api/src/viewer/assets.ts`           | `apps/dashboard/dist`            | Directory the API reads `.vite/manifest.json` from, to find the viewer's browser bundles |
| `ARTIFLOW_VIEWER_COMMENTS_ASSET`   | `apps/api/src/viewer/assets.ts`           | unset                            | Serve this one script URL as the comments bundle; the manifest is not read               |
| `ARTIFLOW_VIEWER_ACTIONS_ASSET`    | `apps/api/src/viewer/assets.ts`           | unset                            | Serve this one script URL as the owner's management bundle; the manifest is not read     |
| `ARTIFLOW_BUILD_VERSION`           | `apps/api/src/routes/version.ts`          | `dev`                            | Release the API image was built from; `/api/version` reports it                          |
| `ARTIFLOW_BUILD_REVISION`          | `apps/api/src/routes/version.ts`          | `unknown`                        | Git commit the API image was built from; `/api/version` reports it                       |
| `ARTIFLOW_PRINT_SOCKET`            | API print client and print service        | `/run/artiflow-print/print.sock` | Private Unix socket shared by the API and print containers                               |
| `ARTIFLOW_PDF_CHROMIUM_EXECUTABLE` | `apps/api/src/adapters/print/chromium.ts` | unset                            | Absolute path to a Chromium binary for the print service                                 |
| `PLAYWRIGHT_BROWSERS_PATH`         | `playwright-core` in the print image      | `/ms-playwright` in the image    | Directory where the print image provisions the pinned Chromium build                     |
| `ARTIFLOW_PDF_MAX_HTML_BYTES`      | print service                             | `4194304` (4 MiB)                | Input HTML size limit; ceiling 16 MiB                                                    |
| `ARTIFLOW_PDF_MAX_PDF_BYTES`       | print service                             | `33554432` (32 MiB)              | Rendered PDF size limit; ceiling 64 MiB                                                  |
| `ARTIFLOW_PDF_TIMEOUT_MS`          | print service                             | `15000`                          | Per-print timeout, including queue wait; ceiling 120 s                                   |
| `ARTIFLOW_PDF_MAX_CONCURRENT`      | print service                             | `1`                              | Simultaneous Chromium renders; ceiling 4                                                 |
| `ARTIFLOW_PDF_MAX_QUEUE`           | print service                             | `4`                              | Waiting prints before `busy`; ceiling 16, `0` disables the queue                         |

Nothing here fails a page. When the manifest names no comment bundle, the viewer logs `[viewer] no
comment bundle in <path>; production serves the viewer without comments` and serves the page anyway:
the comments column mounts with no script to fill it, so no thread appears. The same miss for the
management entry logs `... without management` and omits the owner's **Actions** menu entirely. In
development the miss falls back to the Vite dev entries (`/src/viewer-comments.tsx`,
`/src/viewer-actions.tsx`) instead, and `ARTIFLOW_REQUIRE_ASSETS=1` forces the production behaviour. An
explicit comments or actions asset is used as-is, with no stylesheet and no manifest read.

The production compose file also sets `SITE_ADDRESS` and `API_UPSTREAM` for its own web container, and
sets `NODE_ENV=production`, `ARTIFLOW_API_HOST=0.0.0.0`, `ARTIFLOW_PRINT_SOCKET`, `ARTIFLOW_STORAGE_DRIVER`
and `ARTIFLOW_STORAGE_LOCAL_ROOT` for the API container. The first five are compose-owned: do not
duplicate them in your env file. The two storage values are passed through from the env file, so setting
them there is the intended way to choose a driver.

## Secret handling

- The production env file is `.env.prod` by default: keep it mode `0600` and out of version control.
- Generate `ARTIFLOW_AUTH_SECRET` with `openssl rand -hex 32`.
  Rotating it invalidates every session and refresh token issued under the old value, so plan for
  everyone to sign in again.
- Keep `ARTIFLOW_SECRET_ENCRYPTION_KEY` stable and in the same backup as the database. A credential
  encrypted under a different key cannot be decrypted: the provider or connection it belongs to stops
  being offered until the credential is entered again.
- A public-link token is not configuration: it is generated per link, shown once, and stored only as a
  SHA-256 hash. See [Share with a public link](/docs/use/public-link/).

## Deliberately not configurable

No variable exists for the following, so do not expect to tune them from the environment:

- OAuth client registration: dynamic registration is on for public clients, and the API v1 resource is
  opt-in per client, never auto-linked.
- Public account creation: sign-up is closed in every profile, and no variable re-enables it. See
  [Install Artiflow](/docs/admin/install/) for the current sign-in behavior.
- The administrator role and the access configuration: no variable grants the role or enables a method.
  The console grants the role; `/admin/access` decides the methods.
- Email delivery: the transport and its credentials are set at `/admin/email`, never from the
  environment. See [Set up email delivery](/docs/admin/email/).
- Session lifetime: seven days with a one-day activity refresh, fixed in code. There is no variable and
  no administration setting for it.
- A purge, a password policy or a stored credential: none of them has a variable.
- Rate limits and request/body caps (see [Limits](/docs/developers/limits/)).
- CORS and browser origins: the single trusted origin is `ARTIFLOW_PUBLIC_ORIGIN`.
- The `/docs` and `/mcp` paths.
