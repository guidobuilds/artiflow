---
routes: []
---

# MCP server

The MCP surface is what an agent talks to: the same artifact library over `POST /mcp` with an OAuth
access token bound to the `/mcp` resource. It is not a browser surface: the driver talks to it
directly instead of through Playwright.

## Sub-features

- `mcp-auth` issues an access token for the e2e owner with a requested scope, bound to one resource.
- `mcp-tools` lists the registered tools the token may call.
- `mcp-howto` answers the rule topics that ship with the server.
- `mcp-skills` lists the product skills and serves each one with a verified digest.
- `mcp-read` reads one artifact's metadata or bytes for its owner.
- `mcp-refusal` refuses an unknown artifact or an insufficient scope with a named guide.
- `mcp-rename` renames an artifact without creating a revision.
- `mcp-doc-read` reads a format 2 Docs draft by tab, section, node ids, range, pagination and
  guards, or requests the explicit Markdown projection with its declared losses.
- `mcp-doc-refusal` refuses an unknown Doc node with `not_found/node_not_found`.
- `mcp-doc-write` applies a partial `set_attrs` to the synthetic format 2 draft through the
  authorized room transport, advances `seq` once and replays the same key without writing again.
- `mcp-doc-write-guard` refuses `document_apply` with
  `unavailable/doc_write_transport_required` when no authorized room transport is configured and
  leaves the draft unchanged; the unit and disposable Postgres suites cover the fail-closed
  deployment without a transport.
- `mcp-doc-history` lists Docs automatic and named versions, published revisions and block
  protection changes with actor and channel, applies the kind, tab, surface, author, date and search
  filters, and returns one version's tabs and states when given `versionId`.
- `mcp-doc-version` saves a named Docs version of every format 2 tab without changing content or
  sequence.
- `mcp-doc-restore` restores a named, automatic or published Docs version at document, tab,
  section, block or cell scope as a new automatic version, preserves anchors, permissions and current
  protections (never restoring expired ones), keeps compatible later edits, replays the same
  idempotency key without writing twice and refuses protected agent edits with `block_protected`.

## How to get to it (user POV)

- Connect an MCP client to `<api origin>/mcp` with `Authorization: Bearer <token>`.
- Ask the server for `howto` with no topic for the topic list, or one topic id for its rules.
- Call a tool such as `artifact_get`, `artifact_update_metadata` or `scene_apply`.
- Request a token from `bun run api:token -- --origin <origin> --scope "..."` for the public REST
  API (`/api/v1`), which is what the OpenCode plugin uses.

## Driving it with verify-dashboard

Preconditions:

- `node scripts/verify-dashboard.mjs serve` started the instance and the fixtures are seeded; the
  driver browser is not needed for this surface.
- The seeded `Scratch doc` id is resolved with `node scripts/verify-dashboard.mjs id "Scratch doc"`.

- **Token.** Run `node scripts/verify-dashboard.mjs token` for the REST resource `/api/v1`, or
  `node scripts/verify-dashboard.mjs token --resource mcp --scope "artifacts:read"` for the MCP
  resource. The command prints one access token and stores the OAuth client per resource and origin in
  `.runtime/verify/oauth.json`.
- **Tool list.** Run `node scripts/verify-dashboard.mjs mcp list`. The names include `artifact_get`,
  `artifact_update_metadata`, `document_read`, `document_apply`, `howto` and `scene_apply`.
- **Rules.** Run `node scripts/verify-dashboard.mjs mcp call howto --args '{}'` for the topic list,
  and `node scripts/verify-dashboard.mjs mcp call howto --args '{"topic":"workflow"}'` for the flow
  rules.
- **Skills.** Run `node scripts/verify-dashboard.mjs mcp skills` and expect
  `skill://creating-artifacts/SKILL.md`, `skill://designing-artifacts/SKILL.md` and
  `skill://using-artiflow/SKILL.md`. Then run
  `node scripts/verify-dashboard.mjs mcp skills creating-artifacts` for its text. The command fails when
  the digest or the size does not match.
- **Read metadata.** Run
  `node scripts/verify-dashboard.mjs mcp call artifact_get --args '{"artifactId":"<Scratch doc id>","metadataOnly":true}'`.
  The reply carries `kind: "doc"` and `title: "Scratch doc"`.
- **Rename and restore.** Run
  `node scripts/verify-dashboard.mjs mcp call artifact_update_metadata --args '{"artifactId":"<Scratch doc id>","title":"Scratch doc (mcp proof)"}'`,
  read it back with `artifact_get`, then rename it back to `Scratch doc`. Both calls answer with the
  new title and an unchanged `revisionCount`.
- **Refusal for an unknown artifact.** Run
  `node scripts/verify-dashboard.mjs mcp call artifact_get --args '{"artifactId":"00000000-0000-4000-8000-000000000000","metadataOnly":true}'`.
  The reply is the `not_found` refusal with `guide: "refusal.not_found"` and the driver exits `1`.
- **Refusal for scope.** Run
  `node scripts/verify-dashboard.mjs token --resource mcp --scope "artifacts:read"` into a variable,
  then `mcp call artifact_update_metadata --token "<token>" --args '{"artifactId":"<Scratch doc id>","title":"nope"}'`.
  The reply is `insufficient_scope` naming `artifacts:write`.
- **Docs fixture.** With the local database reachable and the seed done, run
  `node --env-file=.env.local scripts/seed-doc-fixture.mjs` to create the synthetic
  `Synthetic Docs` format 2 draft and record its id in `.runtime/e2e-seed.json`. Resolve it with
  `node scripts/verify-dashboard.mjs id "Synthetic Docs"`. Only synthetic local data is used.
- **Docs selective read.** Run
  `node scripts/verify-dashboard.mjs mcp call document_read --args '{"artifactId":"<Synthetic Docs id>","mode":"outline","includeGuards":true}'`.
  The reply carries `formatVersion: 2`, `blockCount: 5`, `seq: 0`, a `digest` and per-block `guard`
  objects. Run it again with `{"artifactId":"<id>","mode":"nodes","section":"Details"}` and expect
  entries beginning at heading `Details`, and with `mode: "markdown"` and expect `markdown` plus a
  non-empty `losses` array because the fixture contains a math block.
- **Docs refusal.** Run
  `node scripts/verify-dashboard.mjs mcp call document_read --args '{"artifactId":"<Scratch doc id>","mode":"nodes","nodeIds":["n_00000000000000000000000000000000"]}'`.
  The reply is `not_found` / `node_not_found` and never silently converts or degrades the draft.
- **Docs write and replay.** Run
  `node scripts/verify-dashboard.mjs mcp call document_apply --args '{"artifactId":"<Synthetic Docs id>","baseSeq":0,"idempotencyKey":"verify-doc-1","ops":[{"op":"set_attrs","node":{"nodeId":"n_00000000000000000000000000000001"},"attrs":{"level":2}}]}'`.
  On the default instance the reply carries `formatVersion: 2`, `replayed: false`, `appliedOps: 1`,
  `tabs` with `main` at `seq: 1` and a `documentDigest`. Run the identical command again: the reply
  carries `replayed: true` and the same `seq: 1`, and `document_read` keeps the same digest, so no
  node ids or sequences duplicated. The write runs only through the shared room authority, which
  broadcasts the new state to open authenticated web clients; the MCP and plugin suites and the
  disposable Postgres room test cover authorization, revocation, conflicts and disconnect/replay.
- **Docs versions and history.** With the synthetic fixture seeded, run
  `node scripts/verify-dashboard.mjs mcp call document_version_create --args '{"artifactId":"<Synthetic Docs id>","name":"Verify D7"}'`.
  The reply carries `versionId`, `name` and the tabs. Run
  `node scripts/verify-dashboard.mjs mcp call document_history --args '{"artifactId":"<Synthetic Docs id>","kind":"named","search":"Verify D7"}'`;
  the list carries one `Named version` entry. Then run
  `node scripts/verify-dashboard.mjs mcp call document_history --args '{"artifactId":"<Synthetic Docs id>","versionId":"<versionId>"}'`
  to read that version's tabs and states, and
  `node scripts/verify-dashboard.mjs mcp call document_restore --args '{"artifactId":"<Synthetic Docs id>","versionId":"<versionId>","scope":"block","tabId":"main","nodeId":"n_00000000000000000000000000000002","idempotencyKey":"verify-d7-restore-1"}'`.
  The first restore answers `replayed: false` and a new automatic `Restored version` entry appears in
  `document_history`; repeating the identical call answers `replayed: true` with the same sequence.
  A restore with an unknown version answers `not_found` / `version_not_found`, and a protected block
  edited by an agent answers `invalid_operation` / `block_protected`. Protection changes made through
  `POST /api/artifacts/<id>/doc/protection` appear in `document_history` with `kind: "protection"`
  and the actor and channel that made them. The history has no visual comparison.
- **Restore the Docs fixture.** Re-run `node --env-file=.env.local scripts/seed-doc-fixture.mjs`
  after write checks so `Synthetic Docs` returns to `seq: 0` and the stored baseline digest. This
  recipe never creates a format 2 document; activation of new Docs remains controlled and off by
  default, and only synthetic local fixtures are written.
- **Proof.** Capture the command output in `.runtime/verify/evidence/`; the rename/restore pair is the
  mutation proof and the Docs read, write, replay and restored read is the Docs proof.

## Gotchas

- A token is bound to one resource: `/api/v1` for the REST API the OpenCode plugin uses, `/mcp` for
  the MCP server. A `/api/v1` token is rejected by `/mcp` with `invalid access token`; pass
  `--resource mcp` for MCP calls.
- The e2e owner must exist before a token can be issued; run the seed first.
- Every write changes real seeded data: rename and restore in the same run so the baseline holds.
- The `--args` JSON is quoted for a shell; keep the inner quotes and pass the artifact id by
  substitution rather than retyping a UUID.
- A refusal is an assertion, not an error: the reply names the refusal code and its guide, and the
  driver exits `1` so a scripted run can tell it from success.
- The Docs write, named version, restore and protection recipes mutate the synthetic fixture:
  re-run the fixture seed afterwards (the seed recreates the artifact and clears its history rows), and
  do not point these recipes at real documents or set activation flags in production.
- Protection changes require a web session rather than an MCP token; verify the event appears in
  `document_history` filtered by `kind: "protection"` and `surface: "web"`.
