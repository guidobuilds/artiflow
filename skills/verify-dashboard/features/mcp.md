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
- `mcp-read` reads one artifact's metadata or bytes for its owner.
- `mcp-refusal` refuses an unknown artifact or an insufficient scope with a named guide.
- `mcp-rename` renames an artifact without creating a revision.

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
  `artifact_update_metadata`, `document_query`, `howto` and `scene_apply`.
- **Rules.** Run `node scripts/verify-dashboard.mjs mcp call howto --args '{}'` for the topic list,
  and `node scripts/verify-dashboard.mjs mcp call howto --args '{"topic":"workflow"}'` for the flow
  rules.
- **Read metadata.** Run
  `node scripts/verify-dashboard.mjs mcp call artifact_get --args '{"artifactId":"<Scratch doc id>","metadataOnly":true}'`.
  The reply carries `kind: "markdown"` and `title: "Scratch doc"`.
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
- **Proof.** Capture the command output in `.runtime/verify/evidence/`; the rename/restore pair is the
  mutation proof.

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
