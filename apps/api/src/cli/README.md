# arti: the Artiflow operator CLI

`arti` is the one entry point for operating an Artiflow instance: accounts and roles, migrations,
deploys, backups and restores. This file is the design record and the contributor guide for the code
in this folder. The operator documentation lives on the docs site.

Agent tools stay in MCP, content operations stay in the API, and nothing here duplicates a route.

## Where it runs

Two places run the same source, `apps/api/src/cli/main.ts`:

| Where                      | How it starts                    | What it can do                                      |
| -------------------------- | -------------------------------- | --------------------------------------------------- |
| Inside the `api` container | `arti` on `PATH` (a shim to Bun) | `admin`, `user`, `db migrate`, `config`, `doctor`   |
| A repository checkout      | `bun run arti -- <args>`         | Everything, against `.env.local` or a compose stack |
| A host with only Docker    | The compiled `arti` binary       | Everything, against a compose stack                 |

The constraint that decides this: a production host has Docker and nothing else (no Bun, no Node, no
`pg_dump`), and the `api` image has Bun but no Docker CLI and no `pg_dump`. So:

- Account and database commands run in-process wherever the API configuration resolves. On a host
  they are forwarded into the `api` container with `docker compose exec -T api arti --target direct
...`, or `docker compose run --rm --no-deps -T api arti --target direct ...` when `api` is not
  running, so they see exactly the `DATABASE_URL`, network and mounted certificates the API sees.
- `deploy`, `backup` and `restore` run on the host, because they drive Docker.
- `bun build --compile` produces a single self-contained `arti` binary for hosts without Bun
  (`bun run build:cli`, written to `dist/arti`). Releases attach it as `arti-linux-x64`.
- The `api` image installs `/usr/local/bin/arti`, a two-line shim that runs
  `bun /app/apps/api/src/cli/main.ts "$@"`. The source sits under `apps/api`, which the image
  already copies.

Rejected: an npm package `@artiflow/cli` run with `bunx` (it needs Bun or Node on the host and a
publishing pipeline, and a version that can drift from the image), and a repository script only (a
production host has no checkout and no Bun).

The legacy `bun run admin:*` and `bun run user:*` scripts stay, as thin shims over the same
implementation, with their wording, streams and exit codes unchanged, so the console commands page
stays true.

## Targets and configuration discovery

A run has one target:

- `direct`: in-process, with a configuration loaded from an env file or from the process environment.
- `compose`: a Docker Compose stack, driven from the host.

The first rule that matches picks the target:

1. `--target direct|compose`, or `ARTI_TARGET`.
2. `compose` when a compose file is named (`--compose-file`, `ARTI_COMPOSE_FILE`), when `arti.json`
   exists in the working directory, or when both `docker-compose.prod.yml` and `.env.prod` exist in the working directory. A repository checkout has the compose file but not `.env.prod`, so it stays `direct`.
3. `direct` otherwise.

The env file, first match wins. For a `compose` target: `--env-file`, `ARTI_ENV_FILE`,
`ARTIFLOW_PROD_ENV_FILE`, `arti.json` `envFile`, then `.env.prod`. For a `direct` target:
`--env-file`, `ARTI_ENV_FILE`, `arti.json` `envFile`, then `.env.local` if it exists.
`ARTIFLOW_PROD_ENV_FILE` names the env file of a compose stack, so a direct run ignores it. A `direct`
run with no env file uses the process environment, which is the case inside the container.

`arti.json` holds the stack topology and never a secret:

```json
{
  "envFile": "/home/deploy/artifacto-stage/.env.prod",
  "composeFiles": ["/home/deploy/artiflow/docker-compose.prod.yml", "/home/deploy/artifacto-stage/compose.stage.yml"],
  "projectDirectory": "/home/deploy/artiflow",
  "checkout": true,
  "backupDirectory": "/home/deploy/artifacto-stage/backups"
}
```

`checkout: true` means `projectDirectory` is a git checkout of Artiflow and `deploy up` checks out
the release tag there before pulling, as the stage `deploy.sh` does.

`ARTI_COMPOSE_FILE` takes paths separated by `:`, like `COMPOSE_FILE`.

### Secrets

- The env file is parsed, never echoed. No command prints a value from it.
- `DATABASE_URL` is shown, when it has to be, as `host:port/database`, without user or password.
- A secret reaches a child process through its environment (`docker run -e DATABASE_URL`, with the
  value in the child's environment), never through argv.
- `docker compose config` interpolates secrets: arti only ever runs it with `--quiet`, and discards
  its output.
- Configuration errors repeat the `ConfigError` reason, which names variables and never values.

## Commands

| Command                                                                       | Target  | Confirmation           |
| ----------------------------------------------------------------------------- | ------- | ---------------------- |
| `arti version`                                                                | both    | none                   |
| `arti config validate`                                                        | both    | none                   |
| `arti doctor`                                                                 | both    | none                   |
| `arti admin list`                                                             | both    | none                   |
| `arti admin grant EMAIL`                                                      | both    | none                   |
| `arti admin revoke EMAIL`                                                     | both    | none                   |
| `arti user invite EMAIL`                                                      | both    | none                   |
| `arti user reset-password EMAIL`                                              | both    | none                   |
| `arti user deactivate EMAIL`                                                  | both    | none                   |
| `arti user activate EMAIL`                                                    | both    | none                   |
| `arti user purge EMAIL (--reassign-to EMAIL \| --delete-content) [--yes]`     | both    | type the address       |
| `arti db migrate`                                                             | both    | none                   |
| `arti deploy up [--version X] [--backup] [--no-pull] [--yes] [SERVICE...]`    | compose | type the version       |
| `arti deploy build [--yes]`                                                   | compose | type the version       |
| `arti deploy logs [SERVICE] [--follow]`                                       | compose | none                   |
| `arti deploy down [--yes]`                                                    | compose | type the project name  |
| `arti deploy status`                                                          | compose | none                   |
| `arti backup [--output DIR] [--storage] [--retain-days N] [--pg-image IMAGE]` | compose | none                   |
| `arti restore DUMP [--storage TAR] [--clean] [--yes]`                         | compose | type the database name |

Global options, accepted anywhere before `--`: `--json`, `--target`, `--env-file`, `--compose-file`
(repeatable), `--project-directory`, `-h` and `--help`. `arti help COMMAND` and `arti COMMAND --help`
print the usage of one command on stdout and exit `0`.

### Parity with the legacy commands

Each legacy command has one `arti` equivalent with the same refusal conditions, in the same order,
and the same audit line written to the same stream:

| Legacy                      | arti                       | Audit line, stream              |
| --------------------------- | -------------------------- | ------------------------------- |
| `admin:grant EMAIL`         | `arti admin grant EMAIL`   | `role.granted`, stdout          |
| `admin:revoke EMAIL`        | `arti admin revoke EMAIL`  | `role.revoked`, stdout          |
| `admin:list`                | `arti admin list`          | none                            |
| `user:invite EMAIL`         | `arti user invite EMAIL`   | `invitation.created`, stderr    |
| `user:reset-password EMAIL` | `arti user reset-password` | `password.reset.issued`, stderr |
| `user:deactivate EMAIL`     | `arti user deactivate`     | `user.deactivated`, stdout      |
| `user:activate EMAIL`       | `arti user activate`       | `user.reactivated`, stdout      |
| `user:purge EMAIL ...`      | `arti user purge ...`      | `user.purged`, stdout           |

When email delivery is on, the two link commands also write one `email.delivery.succeeded` or
`email.delivery.failed` line and one sentence with the result to stderr. A failed email does not change
the exit code.

Messages keep the legacy text after the prefix. The prefix is the command, `arti admin grant:`, where
the legacy scripts used `admin:grant:` or `invitation:`. A message that names another command names
its `arti` form, for example `invite it with arti user invite first`. Usage lines read
`usage: arti admin grant EMAIL`.

The implementation is shared, not copied: each legacy file becomes a shim that calls the shared
function with its legacy program name, prefix and exit code mapping.

## Output

Without `--json`, a command writes what its legacy counterpart writes: results on stdout, refusals as
one line on stderr, audit lines where the table above says.

With `--json`, stdout carries exactly one line, a JSON envelope, whatever happens:

```json
{"ok":true,"command":"admin grant","result":{"email":"person@example.com","changed":true}}
{"ok":false,"command":"admin grant","exitCode":1,"error":{"code":"account_not_found","message":"arti admin grant: no account exists for that address; invite it with arti user invite first."}}
```

In JSON mode every audit line goes to stderr, so stdout stays parseable and the record is still
written. Prompts and progress lines always go to stderr. A link command puts its link in `result.link`.

## Exit codes

| Code | Meaning                                                                                                         |
| ---- | --------------------------------------------------------------------------------------------------------------- |
| 0    | Success, including a no-op such as granting an existing administrator                                           |
| 1    | Refused: the request is valid and the state refuses it (no account, already active, a non-empty restore target) |
| 2    | Usage: unknown command or option, missing or extra argument, invalid email address                              |
| 3    | Configuration: missing or invalid configuration, no usable target, a command that needs the other target        |
| 4    | Unavailable: the database, Docker, the compose stack or the `api` container cannot be reached                   |
| 5    | Not confirmed: the confirmation was declined, or there was no answer and no `--yes`                             |
| 6    | Step failed: an external step (pull, up, migrate, `pg_dump`, `pg_restore`) exited non-zero                      |

The legacy scripts keep `0` and `1`: every non-zero `arti` outcome maps to `1` there. A forwarded
command exits with the code the container returned.

## Confirmations

A destructive command asks on stderr for one exact answer and reads one line from stdin:

```text
arti user purge: type person@example.com to confirm the purge:
arti restore: type artiflow to confirm the restore into artiflow on db.example.com:5432:
arti deploy up: type 0.9.0 to confirm the deploy of 0.9.0:
arti deploy down: type artiflow to confirm stopping the stack:
```

An empty or different answer, or end of input, refuses with exit `5` and changes nothing. `--yes`
skips the prompt for scripts. Everything that can be checked is checked before the prompt, so nobody
is asked to confirm something that cannot run.

## Operations

### deploy

`deploy up` replaces the stage `deploy.sh` and the `deploy:up` script:

1. Resolve the version: `--version X` (it must look like `1.2.3` or `1.2.3-rc.1`), else
   `ARTIFLOW_VERSION` from the env file. Refuse if there is none. With `checkout: true`, refuse if the
   checkout has local changes.
2. Confirm by typing the version.
3. With `--version X`, copy the env file to `<env file>.pre-X` (mode `0600`, never overwriting an
   existing copy) and write `ARTIFLOW_VERSION=X` into it.
4. With `--backup`, run `arti backup` and stop if it fails.
5. With `checkout: true`, fetch tags in `projectDirectory` and check out `vX` detached.
6. `docker compose pull`, then `docker compose up -d [SERVICE...]`. `--no-pull` skips the pull, for
   images built locally.
7. Wait for the `api` health check to report healthy, up to 120 seconds.
8. `docker image prune -f`.

`deploy build` is the `deploy:build` path, for a checkout: it adds `docker-compose.build.yml` and runs
`up -d --build`. `deploy down` never removes volumes.

### backup

`backup` replaces the stage `backup.sh`. It works without a `postgres` service, because production
uses an external database:

- It finds the `api` container, then runs `pg_dump -Fc` in a throwaway `postgres:<major>-alpine`
  container on the `api` container's network, with `--volumes-from` it so certificate paths in
  `DATABASE_URL` resolve. `<major>` is the server's major version, read first with `SHOW
server_version_num`; `--pg-image` overrides it.
- The dump is written to `artiflow-<UTC timestamp>.dump` in the output directory (default: `arti.json`
  `backupDirectory`, then `./backups`), directory mode `0700`, file mode `0600`.
- `--storage` adds `artiflow-<UTC timestamp>-storage.tar.gz` for the `local` driver, a tar of the
  storage volume made with the `api` image. With the `s3` driver the bucket is the provider's job and
  the result says so.
- `--retain-days N` deletes older `artiflow-*` backups in that directory, and nothing else.

The result lists each file with its size and SHA-256. The stage cron line becomes
`arti backup --retain-days 7`.

### restore

`restore` follows the documented procedure: restore into an empty database.

1. Refuse if the target database has tables outside the system schemas, unless `--clean` is passed.
2. Confirm by typing the database name.
3. Stop `api`, run `pg_restore --no-owner --no-privileges` (with `--clean --if-exists` under
   `--clean`), restore the storage archive for the `local` driver, run the `migrate` service, then
   start `api`.
4. If a step fails, `api` stays stopped and the message says so.

### db migrate

`direct` runs the Drizzle migrator in-process, with the loopback guard of `migrate.ts`
(`ARTIFLOW_ALLOW_REMOTE_MIGRATE=1` for a remote database). `compose` runs `docker compose run --rm migrate`.

## Code layout

```text
apps/api/src/cli/
  main.ts            entry: parse, dispatch, map the outcome to an exit code
  core/              parser, exit codes, io, confirmation, output, targets, env files, process runner
  commands/          one module per command group
```

Rules:

- No comments or JSDoc: `bun run check:comments` refuses them.
- The core is pure and importable under Node, so `node --test test/*.test.ts` covers it without
  services. stdin, stdout, stderr, the environment, the clock and the process runner are injected.
- No Bun-only API in code that tests import; use `node:` modules.
- External processes go through the injected runner, so tests assert the exact argv and that no
  secret appears in it.

## Tests

- `test/arti-*.test.ts`: parser, exit codes, confirmations, JSON envelopes, target discovery, the
  argv each operation builds. No services.
- `test/arti-*.integration.ts`: the admin and user commands against the integration database, run
  through both entry points, asserting the same refusals and the same audit lines.
- The compose operations are verified by hand on a local stack built with `arti deploy build` and an
  overlay that adds PostgreSQL, as stage does.
