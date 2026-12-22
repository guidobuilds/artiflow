---
title: The arti command line
description: Install arti from a checkout, a release binary or the api image, resolve its target and configuration, and run every operator command with its options, output and exit code.
quadrant: reference
reader: operator
sidebar:
  order: 13
next:
  link: /docs/self-hosting/recovery/
  label: Recover access and remove a person
---

`arti` is the operator command line for an Artiflow instance. It covers accounts and roles,
migrations, deployments, backups and restores from one executable, with one set of exit codes and one
JSON envelope. The old `bun run admin:*`, `bun run user:*` and `bun run deploy:*` entry points remain
for compatibility, but new runbooks, cron jobs and release procedures use `arti`.

This page is the reference: what the command line replaces, how it is installed and updated, where it
runs and which configuration it reads, one section per command, the exit codes, and the exact
confirmation prompts. The procedures that use it are in
[Recover access and remove a person](/docs/self-hosting/recovery/), and the account surfaces are in
[Administer accounts and sign-in](/docs/self-hosting/administration/).

## What it replaces

The legacy commands keep working as thin entry points over the same implementation. The account shims
keep their wording and their `0` and `1` exit status, so an existing script that reads them keeps
working.

| Legacy entry point                  | Current command                  | What changed                                                   |
| ----------------------------------- | -------------------------------- | -------------------------------------------------------------- |
| `bun run admin:grant EMAIL`         | `arti admin grant EMAIL`         | Same refusal text, now prefixed `arti admin grant:`            |
| `bun run admin:revoke EMAIL`        | `arti admin revoke EMAIL`        | Same refusal text, now prefixed `arti admin revoke:`           |
| `bun run admin:list`                | `arti admin list`                | Same one address per line                                      |
| `bun run user:invite EMAIL`         | `arti user invite EMAIL`         | Same link and `invitation.created` line                        |
| `bun run user:reset-password EMAIL` | `arti user reset-password EMAIL` | Same link and `password.reset.issued` line                     |
| `bun run user:deactivate EMAIL`     | `arti user deactivate EMAIL`     | Same transaction and `user.deactivated` line                   |
| `bun run user:activate EMAIL`       | `arti user activate EMAIL`       | Same transaction and `user.reactivated` line                   |
| `bun run user:purge EMAIL ...`      | `arti user purge EMAIL ...`      | Same deletion and confirmation, now with the shared exit codes |
| `bun run db:migrate`                | `arti db migrate`                | Same migrator and same migrate line                            |
| `bun run deploy:up`                 | `arti deploy up`                 | Same compose target and the same release steps                 |
| `bun run deploy:build`              | `arti deploy build`              | Same build file and health wait                                |
| `bun run deploy:logs`               | `arti deploy logs --follow`      | Same log stream                                                |
| `bun run deploy:down`               | `arti deploy down`               | Same non-destructive stop                                      |
| The stage `deploy.sh`               | `arti deploy up`                 | Version resolution, checkout, pull, start and health check     |
| The stage `backup.sh`               | `arti backup`                    | Database dump, optional storage archive and retention          |
| The documented restore procedure    | `arti restore`                   | Empty check, typed confirmation, restore, migrate and start    |

The `admin:*` and `user:*` shims keep `0` and `1`: every non-zero `arti` outcome is mapped to `1`
there. The `deploy:*` scripts invoke `arti`, so they pass the finer exit code through.
`bun run db:migrate` runs the same migrator directly and exits non-zero on failure. Use `arti` when a
script needs to tell a refusal, a usage error, a configuration error, an unavailable service, an
unconfirmed action and a failed step apart.

## Install and update

Three forms run the same source, `apps/api/src/cli/main.ts`. Pick the one that matches where the
command has to run.

| Where                   | Start it                                                 | Update it                                               |
| ----------------------- | -------------------------------------------------------- | ------------------------------------------------------- |
| A repository checkout   | `bun run arti -- <command>`                              | `git checkout` the release tag, then `bun install`      |
| A host with only Docker | The `arti-linux-x64` or `arti-linux-arm64` release asset | Replace the binary with the asset from the new tag      |
| The `api` container     | `docker compose ... exec api arti <command>`             | Raise `ARTIFLOW_VERSION`, then pull and start the stack |

### From a checkout

A checkout is the development and staging path. It needs Bun and the repository dependencies:

```sh
git clone https://github.com/guidobuilds/artiflow.git
cd artiflow
bun install --frozen-lockfile
bun run arti -- version
```

From a checkout the version is the commit, so the command reports `arti dev` unless the build embeds a
version:

```text
arti dev
```

To run a release, check out its tag and reinstall:

```sh
git fetch --tags
git checkout vX.Y.Z
bun install --frozen-lockfile
bun run arti -- doctor
```

`vX.Y.Z` stands for the release tag, with the leading `v`. The checkout is the version: there is no
second copy of arti to update.

### From a release binary

A release that ships arti attaches two self-contained binaries next to the Compose file and the env
template. Use `arti-linux-x64` on an amd64 host and `arti-linux-arm64` on arm64:

```sh
TAG=vX.Y.Z
curl -fsSLO "https://github.com/guidobuilds/artiflow/releases/download/$TAG/arti-linux-x64"
chmod +x arti-linux-x64
sudo install -m 0755 arti-linux-x64 /usr/local/bin/arti
arti version
```

The binary embeds its release version, so this prints `arti X.Y.Z`. Update it by downloading the same
asset from the new tag and running `sudo install` again. Every later run uses the new version.

The binary needs no Bun or Node on the host. `admin`, `user`, `db migrate`, `config` and `doctor` still
need a reachable PostgreSQL database and a complete API configuration. `deploy`, `backup` and `restore`
drive Docker, so they need the Docker CLI and the Compose files on the host.

### From the api image

Each `api` image installs a small `/usr/local/bin/arti` shim over the same source. In the production
stack it runs against the container's own environment:

```sh
docker compose --env-file .env.prod -f docker-compose.prod.yml exec api arti version
docker compose --env-file .env.prod -f docker-compose.prod.yml exec api arti admin list
```

When the `api` service is not running, use a one-shot container. The explicit `--target direct` keeps
the command inside the container instead of trying to forward it again:

```sh
docker compose --env-file .env.prod -f docker-compose.prod.yml run --rm --no-deps -T api \
  arti --target direct admin list
```

The image version is the arti version: raising `ARTIFLOW_VERSION` and pulling the stack updates the
binary and the API together. There is no separate install step inside the container.

## Where it runs and what it reads

A run has one target:

- `direct` runs in the current process with a configuration loaded from an env file or from the process
  environment. This is what the `api` container and a checkout with `.env.local` use.
- `compose` drives a Docker Compose stack from the host. `deploy`, `backup`, `restore` and the host-side
  status and log commands use it.

The first rule that matches picks the target:

1. `--target direct|compose`, or `ARTI_TARGET`.
2. `compose` when a compose file is named with `--compose-file` or `ARTI_COMPOSE_FILE`, when `arti.json`
   exists, or when both `docker-compose.prod.yml` and `.env.prod` exist in the working directory. A
   checkout has the compose file but usually not `.env.prod`, so it stays `direct`.
3. `direct` otherwise.

The env file follows the same idea. For a `compose` target the first match is `--env-file`,
`ARTI_ENV_FILE`, `ARTIFLOW_PROD_ENV_FILE`, `arti.json` `envFile`, then `.env.prod`. For a `direct`
target it is `--env-file`, `ARTI_ENV_FILE`, `arti.json` `envFile`, then `.env.local` when it exists. A
`direct` run with no env file uses the process environment, which is the case inside the container.

A host with only Docker and the binary usually keeps an `arti.json` next to the stack file. It holds
topology, never a secret:

```json
{
  "envFile": "/home/deploy/artiflow/.env.prod",
  "composeFiles": ["/home/deploy/artiflow/docker-compose.prod.yml"],
  "projectDirectory": "/home/deploy/artiflow",
  "backupDirectory": "/home/deploy/artiflow/backups"
}
```

With that file in the working directory, `arti admin list` runs on the host, sees the compose target
and forwards the account command into the `api` container. The container gets the same
`DATABASE_URL`, network and mounted certificates the API process uses. `deploy`, `backup` and
`restore` stay on the host because they drive Docker.

### DATABASE_URL and secrets

`DATABASE_URL` comes from the resolved env file for a `direct` run and from the container environment
when a command is forwarded. It is never taken from an argument, because process arguments are visible
to other users and to the process list.

The rules for secrets are the same in every command:

- The env file is parsed and never echoed. No command prints a value from it.
- When a database address has to be shown, it is `host:port/database`, without the user or the
  password.
- A secret reaches a child process through its environment, never through its argv. The PostgreSQL
  client receives `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD`, `PGDATABASE` and the supported `sslmode`
  and certificate variables, and `docker run` receives the variable names, not the values.
- `docker compose config` interpolates secrets, so no command prints its output.
- A configuration error names the variable and never the value that was rejected.

`arti config validate` is the quick check. It prints only the database address and the storage
driver:

```text
configuration is valid
database db.example.com:5432/artiflow
storage s3
```

### JSON output

Without `--json`, a command writes what its legacy counterpart wrote: results on stdout, one refusal
line on stderr, and audit lines where the command documents them.

With `--json`, stdout carries exactly one JSON envelope, whatever happens:

```json
{"ok":true,"command":"config validate","result":{"valid":true,"database":"db.example.com:5432/artiflow","storage":"s3"}}
{"ok":false,"command":"admin grant","exitCode":1,"error":{"code":"account_not_found","message":"arti admin grant: no account exists for that address; invite it with arti user invite first."}}
```

In JSON mode every audit line goes to stderr, so stdout stays parseable and the record is still
written. Prompts and progress lines always go to stderr. A link command puts its link in `result.link`,
and the result of the email, when one was attempted, goes to stderr.

## Command reference

Global options are accepted anywhere before `--`:

| Option                | Meaning                                                                 |
| --------------------- | ----------------------------------------------------------------------- |
| `--json`              | Write one JSON envelope on stdout; audit lines and prompts go to stderr |
| `--target direct`     | Run in process with the resolved env file or the process environment    |
| `--target compose`    | Drive the named or discovered Compose stack                             |
| `--env-file PATH`     | Use this env file instead of the discovered one                         |
| `--compose-file PATH` | Add a Compose file; repeat it for an overlay                            |
| `--project-directory` | Run Docker Compose from this directory                                  |
| `-h`, `--help`        | Print the usage of the command on stdout and exit `0`                   |

`arti help COMMAND` and `arti COMMAND --help` print one command's usage on stdout and exit `0`.
`arti --help` with no command prints the command list.

### version, configuration and diagnosis

#### `arti version`

```sh
arti version
```

**Syntax.** `arti version`: no arguments, no options.

**What it writes.** With a `direct` target, one line: `arti <version>`. With a `compose` target, three
lines: the CLI version, the release in the env file and the version label of the running `api`
container:

```text
arti 0.9.0
release 0.9.0
api 0.9.0
```

When the API is not running the last line is `api not running`.

**Exit codes.** `0` on success and `3` when the target or env file cannot be resolved.

#### `arti config validate`

```sh
arti config validate
```

**Syntax.** `arti config validate`: no arguments, no options.

**What it writes.** `configuration is valid`, the database address and the storage driver. With a
`compose` target the command is forwarded into the `api` container, so it validates the environment
the API actually receives.

**Exit codes.** `0` on success, `3` for a missing or invalid configuration and `4` when the `api`
container cannot be reached.

#### `arti doctor`

```sh
arti doctor
```

**Syntax.** `arti doctor`: no arguments, no options.

**What it writes.** One line per check. With a `direct` target it checks the configuration, the
database, the pending migrations and the storage driver:

```text
ok   configuration  valid
ok   database  db.example.com:5432/artiflow
ok   migrations  31 of 31 applied
ok   storage  s3
```

With a `compose` target it checks Docker, the env and Compose files, the `api` container health, and
then runs the same in-container checks through `docker compose exec`. A pending migration or an
unreachable database or storage driver appears as a `fail` line and makes the command exit non-zero.

**Exit codes.** `0` when every check passes, `3` when the configuration cannot be loaded and `4` when a
check fails or Docker is unavailable.

#### `arti db migrate`

```sh
arti db migrate
```

**Syntax.** `arti db migrate`: no arguments, no options.

**What it changes.** It applies the pending Drizzle migrations. With a `direct` target it runs the
migrator in process, with the same loopback guard as the migrate service: a remote database needs
`ARTIFLOW_ALLOW_REMOTE_MIGRATE=1`. With a `compose` target it runs the one-shot `migrate` service.

**What it writes.**

```text
[migrate] migrations applied to the configured loopback database; already-applied migrations are tracked and skipped.
```

**Exit codes.** `0` on success, `2` for a usage error, `3` for a missing `DATABASE_URL` or a refused
migration target, `4` when the database or Docker is unavailable and `6` when the migration itself
fails.

### Accounts and roles

The account commands accept `direct` and `compose` targets. An unknown option, a missing argument, an
extra argument or a malformed address exits `2` and changes nothing. A refusal exits `1` and writes one
line on stderr. A missing or invalid configuration exits `3`. An unreachable database exits `4`.

#### `arti admin list`

```sh
arti admin list
```

**Syntax.** `arti admin list`: no arguments, no options.

**What it writes.** One email address per administrator, sorted by address. An instance with no
administrator prints nothing and exits `0`; the empty output is the answer.

```text
person@example.com
```

#### `arti admin grant`

```sh
arti admin grant person@example.com
```

**Syntax.** `arti admin grant EMAIL`: one address, no options.

**What it changes.** The stored role of an existing account becomes `administrator`, in one
transaction that writes the `role.granted` audit line. It never creates an account. Granting an
existing administrator is a no-op that exits `0` and records nothing.

**What it writes.** The audit line on stdout:

```text
{"ts":"2026-12-06T22:16:54.186Z","level":"info","event":"role.granted","actorId":"console","actorRole":"console","subjectId":"<account id>","outcome":"applied"}
```

An unknown address is refused with
`arti admin grant: no account exists for that address; invite it with arti user invite first.`

#### `arti admin revoke`

```sh
arti admin revoke person@example.com
```

**Syntax.** `arti admin revoke EMAIL`: one address, no options.

**What it changes.** The stored role returns to `member`, in one transaction with the `role.revoked`
audit line. An unknown address and an account that is not an administrator are refused. The member
keeps content, sessions and the ability to sign in.

#### `arti user invite`

```sh
arti user invite person@example.com
```

**Syntax.** `arti user invite EMAIL`: one address, no options.

**What it changes.** A pending registration invitation for that address, valid 24 hours, stored as a
SHA-256 digest of the token. Registration is invitation-only, so this is the only command that creates
an account by hand. When [email delivery](/docs/self-hosting/administration/#email-delivery) is on, it
also emails the link to that address.

**What it writes.** Stdout carries the link alone. The `invitation.created` audit line goes to stderr,
so a caller that redirects stdout keeps the link untouched:

```text
http://artifacts.example.com/register#token=<token>
```

With email delivery on, stderr also says whether the email was sent. A failed email does not change
the exit code: the invitation is valid and its link is on stdout.

An address that already holds an account is refused; this command never resets a password.

#### `arti user reset-password`

```sh
arti user reset-password person@example.com
```

**Syntax.** `arti user reset-password EMAIL`: one address, no options.

**What it changes.** It deletes the pending unconsumed reset links of that account and stores one new
link, valid 1 hour, again as a digest only. It never creates an account and never sets a password.

**What it writes.** The link on stdout and one `password.reset.issued` line on stderr:

```text
http://artifacts.example.com/reset-password#token=<token>
```

With email delivery on, the link is also emailed and stderr reports the result, with the same rule: a
failed email does not change the exit code.

An unknown address is refused; a deactivated account is accepted, and the reset still grants no access
until the account is active.

#### `arti user deactivate`

```sh
arti user deactivate person@example.com
```

**Syntax.** `arti user deactivate EMAIL`: one address, no options.

**What it changes.** The same transaction the users directory applies: the account is marked
deactivated, its sessions are deleted, its agent tokens are revoked and the public links of its
artifacts are revoked. Nothing is deleted. An unknown address and an account that is already
deactivated are refused.

**What it writes.** One `user.deactivated` audit line on stdout:

```text
{"ts":"2026-12-06T22:16:55.921Z","level":"info","event":"user.deactivated","actorId":"console","actorRole":"console","subjectId":"<account id>","outcome":"applied"}
```

#### `arti user activate`

```sh
arti user activate person@example.com
```

**Syntax.** `arti user activate EMAIL`: one address, no options.

**What it changes.** It clears the deactivated state in one transaction with the `user.reactivated`
line. It restores neither the sessions that ended nor the public links that were revoked nor the
revoked agent tokens.

An unknown address and an account that is already active are refused.

#### `arti user purge`

```sh
arti user purge person@example.com --reassign-to owner@example.com
arti user purge person@example.com --delete-content --yes
```

**Syntax.** `arti user purge EMAIL (--reassign-to EMAIL | --delete-content) [--yes]`: one address,
exactly one content choice, and the optional flag that skips the prompt.

| Option                | Meaning                                                               |
| --------------------- | --------------------------------------------------------------------- |
| `--reassign-to EMAIL` | Delete the account and hand its artifacts to another existing account |
| `--delete-content`    | Delete the account together with its artifacts                        |
| `--yes`               | Skip the typed confirmation, for non-interactive use                  |

**What it changes.** It removes the account, its identities, its sessions, the tokens and consents
issued to it, its pending reset links, the invitations addressed to or bound to it, and the share
grants it held as a recipient. `--reassign-to` keeps the artifacts and their public links under
another account. `--delete-content` deletes them. The purge is never reachable from the interface and
cannot be undone.

**The confirmation.** Without `--yes`, the command writes this prompt to stderr and reads one line
from stdin:

```text
arti user purge: type person@example.com to confirm the purge of person@example.com:
```

An empty or different answer, or end of input, exits `5` and changes nothing. The account and the
reassignment target are resolved before the prompt, so nobody confirms a purge that cannot run.

**What it writes.** One `user.purged` audit line on stdout. With `--json`, the envelope is
`{"ok":true,"command":"user purge","result":{"email":"person@example.com","purged":true}}`.

### Deploy

The deploy commands need a `compose` target. They read `ARTIFLOW_VERSION` or `--version`, run Docker
Compose from the project directory and use the env file resolved for that target.

#### `arti deploy up`

```sh
arti deploy up --version 0.9.0 --backup --yes
```

**Syntax.** `arti deploy up [--version X] [--backup] [--no-pull] [--yes] [SERVICE...]`

| Option        | Meaning                                                                      |
| ------------- | ---------------------------------------------------------------------------- |
| `--version X` | Deploy this version instead of `ARTIFLOW_VERSION`; it must look like `1.2.3` |
| `--backup`    | Run `arti backup` first and stop if it fails                                 |
| `--no-pull`   | Skip `docker compose pull`, for images built locally                         |
| `--yes`       | Skip the typed version confirmation                                          |
| `SERVICE...`  | Start only these services                                                    |

**What it does.** It resolves the version, confirms it, copies the env file to
`<env file>.pre-<version>` when `--version` was passed, writes `ARTIFLOW_VERSION` into the env file,
optionally backs up, fetches tags and checks out `v<version>` when the stack declares a checkout,
pulls, starts the stack, waits up to 120 seconds for the `api` health check and prunes unused images.
It never removes volumes.

**The confirmation.** Without `--yes`, the prompt is
`arti deploy up: type 0.9.0 to confirm the deploy of 0.9.0:`. A different answer exits `5`.

**What it writes.**

```text
release 0.9.0
pulled images
started the stack
api is healthy
pruned unused images
```

**Exit codes.** `0` on success, `1` when the checkout has local changes, `2` for a usage error, `3`
when no valid version or target is configured, `4` when Docker or git is unavailable, `5` when the
deploy is not confirmed and `6` when pull, up, health or prune fails.

#### `arti deploy build`

```sh
arti deploy build --yes
```

**Syntax.** `arti deploy build [--yes]`: no positional arguments.

**What it does.** It reads `ARTIFLOW_VERSION` from the env file, confirms it, adds
`docker-compose.build.yml` and runs `up -d --build`. Use it to test a change that has no release yet.
The confirmation is the version; `--yes` skips it.

**What it writes.**

```text
release 0.9.0
built and started the stack
```

#### `arti deploy logs`

```sh
arti deploy logs --follow api
```

**Syntax.** `arti deploy logs [--follow] [SERVICE]`

**What it writes.** The logs stream to stdout, so `--json` is refused with exit `2`. Without a service
the whole stack is followed.

#### `arti deploy down`

```sh
arti deploy down
```

**Syntax.** `arti deploy down [--yes]`: no positional arguments.

**What it does.** It runs `docker compose down` without `-v`, so containers and the stack network are
removed but the database and volumes are untouched.

**The confirmation.** The prompt is
`arti deploy down: type artiflow to confirm stopping the stack:`, where `artiflow` is the Compose
project name. A different answer exits `5`.

#### `arti deploy status`

```sh
arti deploy status
```

**Syntax.** `arti deploy status`: no arguments, no options.

**What it writes.** The release in the env file and one line per container: service, state, health and
image.

```text
release 0.9.0
api running healthy ghcr.io/guidobuilds/artiflow-api:0.9.0
web running  ghcr.io/guidobuilds/artiflow-web:0.9.0
```

### Backup and restore

Both commands need a `compose` target and an `api` container. The database can live outside the
Compose stack, which is the production layout.

#### `arti backup`

```sh
arti backup --output /var/backups/artiflow --retain-days 7
```

**Syntax.** `arti backup [--output DIR] [--storage] [--retain-days N] [--pg-image IMAGE]`

| Option            | Meaning                                                                      |
| ----------------- | ---------------------------------------------------------------------------- |
| `--output DIR`    | Write the files here instead of `arti.json` `backupDirectory` or `./backups` |
| `--storage`       | Also archive the local storage driver's volume                               |
| `--retain-days N` | Delete older `artiflow-*` backups in the same directory                      |
| `--pg-image`      | Use this `postgres` client image instead of the server's major version       |

**What it does.** It finds the `api` container, reads the database server's major version, runs
`pg_dump -Fc --no-owner` in a throwaway `postgres:<major>-alpine` container on the `api` network, and
writes `artiflow-<UTC timestamp>.dump` into the output directory (mode `0600`, directory `0700`). If
the `api` container is stopped, pass `--pg-image postgres:<major>-alpine` so the client image does not
have to be discovered.
`--storage` adds `artiflow-<UTC timestamp>-storage.tar.gz` for the local driver. With the `s3` driver
the result says the bucket is the provider's job. `--retain-days` deletes only older `artiflow-*`
files in that directory.

**What it writes.** One line per file, with bytes and SHA-256:

```text
database /var/backups/artiflow/artiflow-20261206T221703Z.dump 1234567 bytes sha256 <64 hex characters>
storage /var/backups/artiflow/artiflow-20261206T221703Z-storage.tar.gz 2345678 bytes sha256 <64 hex characters>
removed /var/backups/artiflow/artiflow-20261128T030000Z.dump
```

**Exit codes.** `0` on success, `2` for a usage error, `3` for a missing or invalid configuration, `4`
when Docker or the `api` container is unavailable and `6` when `pg_dump`, the storage archive or the
prune step fails.

#### `arti restore`

```sh
arti restore /var/backups/artiflow/artiflow-20261206T221703Z.dump --storage /var/backups/artiflow/artiflow-20261206T221703Z-storage.tar.gz
```

**Syntax.** `arti restore DUMP [--storage TAR] [--clean] [--yes]`

| Option          | Meaning                                            |
| --------------- | -------------------------------------------------- |
| `--storage TAR` | Restore a local storage archive after the database |
| `--clean`       | Replace the contents of a non-empty database       |
| `--yes`         | Skip the typed database-name confirmation          |

**What it does.** It refuses a database that has tables outside the system schemas unless `--clean`
is passed, confirms by typing the database name, stops `api`, runs
`pg_restore --no-owner --no-privileges` (with `--clean --if-exists` under `--clean`), restores the
local storage archive, runs the `migrate` service and starts `api` again. With the `s3` driver
`--storage` is refused: restore the bucket with the provider's tools.

If a step fails, `api` stays stopped and the message says so.

**The confirmation.** The prompt is
`arti restore: type artiflow to confirm the restore into artiflow on db.example.com:5432:`. A
different answer exits `5` and changes nothing.

**What it writes.**

```text
stopped api
restored /var/backups/artiflow/artiflow-20261206T221703Z.dump
restored /var/backups/artiflow/artiflow-20261206T221703Z-storage.tar.gz
applied migrations
started api
```

**Exit codes.** `0` on success, `1` when the database is not empty or the storage driver is `s3`, `2`
for a usage error, `3` for a missing or invalid configuration or dump file, `4` when Docker or the
`api` container is unavailable, `5` when the restore is not confirmed and `6` when a step fails.

## Exit codes

| Code | Meaning                                                                                                         |
| ---- | --------------------------------------------------------------------------------------------------------------- |
| `0`  | Success, including a no-op such as granting an existing administrator or listing no administrators              |
| `1`  | Refused: the request is valid and the state refuses it (no account, already active, a non-empty restore target) |
| `2`  | Usage: unknown command or option, missing or extra argument, invalid email address, `--json` on `deploy logs`   |
| `3`  | Configuration: missing or invalid configuration, no usable target, a command that needs the other target        |
| `4`  | Unavailable: the database, Docker, the Compose stack or the `api` container cannot be reached                   |
| `5`  | Not confirmed: the confirmation was declined, or there was no answer and no `--yes`                             |
| `6`  | Step failed: an external step (pull, up, migrate, `pg_dump`, `pg_restore`) exited non-zero                      |

The legacy `admin:*` and `user:*` scripts keep `0` and `1`: every non-zero `arti` outcome maps to `1`
there. A forwarded command exits with the code the container returned.

## Confirmations

A destructive command asks on stderr for one exact answer and reads one line from stdin. `--yes` skips
the prompt for scripts.

| Command                     | Prompt                                                                                     | Type                |
| --------------------------- | ------------------------------------------------------------------------------------------ | ------------------- |
| `arti user purge EMAIL ...` | `arti user purge: type person@example.com to confirm the purge of person@example.com:`     | The address         |
| `arti deploy up`            | `arti deploy up: type 0.9.0 to confirm the deploy of 0.9.0:`                               | The version         |
| `arti deploy build`         | `arti deploy build: type 0.9.0 to confirm the build of 0.9.0:`                             | The version         |
| `arti deploy down`          | `arti deploy down: type artiflow to confirm stopping the stack:`                           | The Compose project |
| `arti restore DUMP`         | `arti restore: type artiflow to confirm the restore into artiflow on db.example.com:5432:` | The database name   |

An empty or different answer, or end of input, exits `5` and changes nothing. Everything that can be
checked is checked before the prompt, so nobody is asked to confirm something that cannot run.

## A short guide

These commands assume `arti` is on the path. From a checkout, replace `arti` with
`bun run arti --`; inside the image, use
`docker compose --env-file .env.prod -f docker-compose.prod.yml exec api arti`.

### Name an administrator

```sh
arti user invite person@example.com
# hand the link to the person, then after the account exists
arti admin grant person@example.com
arti admin list
```

The grant never creates the account. An instance with no administrator prints nothing from
`admin list` and exits `0`; grant an existing account to recover it.

### Invite a person

```sh
arti user invite person@example.com
```

Give the link out of band. It is single use and expires in 24 hours. With email delivery on, it
is emailed too.

### Reset a password

```sh
arti user reset-password person@example.com
```

Give the link out of band. It is single use and expires in 1 hour. Issuing a new link replaces any
pending link for that account.

### Migrate the database

```sh
arti db migrate
```

With a remote production database, set `ARTIFLOW_ALLOW_REMOTE_MIGRATE=1` for a direct run, or use the
`compose` target and let the `migrate` service do it.

### Deploy a release

```sh
arti deploy up --version 0.9.0 --backup --yes
arti deploy status
```

The command pulls the release images, starts the stack and waits for the API health check. Without
`--yes` it asks for the version before it changes anything.

### Back up the instance

```sh
arti backup --output /var/backups/artiflow --retain-days 7
```

Add `--storage` with the local driver to include the artifact bytes. With the `s3` driver, copy the
bucket with the provider's tools.

### Restore a dump

```sh
arti restore /var/backups/artiflow/artiflow-20261206T221703Z.dump --yes
```

Restore into an empty database, or pass `--clean` to replace an existing one. Without `--yes` the
command asks for the database name. Add `--storage` for a local storage archive.

## Next

[Recover access and remove a person](/docs/self-hosting/recovery/) uses these commands for an
instance without an administrator, a forgotten password and a person who has to lose access today.
