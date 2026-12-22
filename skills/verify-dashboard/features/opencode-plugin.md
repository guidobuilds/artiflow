---
routes: []
---

# OpenCode plugin

The OpenCode plugin ships Artiflow as native tools, a viewer link and generated skills inside a real
OpenCode session. Its verifiable surfaces from this repository are the built bundles, the generated
skill copies, the plugin's own tests and the HTTP client it shares with the REST API; the in-OpenCode
GUI needs a real OpenCode session.

## Sub-features

- `plugin-build` compiles the server and GUI bundles into `plugins/opencode/dist`.
- `plugin-skills` regenerates the harness copies of the canonical skills and refuses drift.
- `plugin-parity` proves the plugin's tool surface matches the MCP tools it mirrors.
- `plugin-rest` runs the plugin's own REST client against a live instance with an API token.
- `plugin-doc` exposes `document_read` and `document_apply` over the same REST routes,
  reads a synthetic format 2 draft, writes through the authorized room transport and replays the
  same key without duplicating the draft.
- `plugin-gui` is the in-OpenCode panel; covered by unit tests, not by this driver.

## How to get to it (user POV)

- Install the published plugin in OpenCode; the plugin contributes tools, the skills in
  `plugins/opencode/skills/` and the viewer link it opens itself.
- From a checkout: `npm run build --prefix plugins/opencode`, `bun run skills:build --check` and
  `bun test --parallel --timeout 60000 ./test/opencode-plugin-*.test.ts`.
- With a running instance, a token and one artifact: `scripts/smoke-plugin-parity.mjs`.

## Driving it with verify-dashboard

Preconditions:

- `node scripts/verify-dashboard.mjs serve` started the instance and the fixtures are seeded.
- The plugin dependencies are installed (`bun install`).

- **Build the bundles.** Run `npm run build --prefix plugins/opencode`. It writes
  `plugins/opencode/dist/server.mjs` and `plugins/opencode/dist/gui.cjs`.
- **Skill copies.** Run `bun run skills:build --check`. It exits `0` while
  `plugins/opencode/skills/` matches `skills/`.
- **Unit and parity tests.** Run
  `bun test --parallel --timeout 60000 ./test/opencode-plugin-parity.test.ts ./test/opencode-plugin-skills.test.ts`. All tests
  pass; parity fails when a tool exists on only one surface.
- **Live REST client.** Run:

  ```sh
  source .runtime/verify/env.sh
  ARTIFLOW_URL=$ARTIFLOW_API_ORIGIN ARTIFLOW_TOKEN=$(node scripts/verify-dashboard.mjs token) \
    ARTIFLOW_ARTIFACT=$(node scripts/verify-dashboard.mjs id "Canvas boards") \
    node scripts/smoke-plugin-parity.mjs
  ```

  The three read steps (`artifact is readable`, `design system reads tokens, css and components`,
  `viewer link resolves to artifact, revision, page and artboard`) pass and the script prints
  `smoke-plugin-parity: all steps passed`.

- **Live Docs REST client.** Create the synthetic fixture with
  `node --env-file=.env.local scripts/seed-doc-fixture.mjs`, then run:

  ```sh
  source .runtime/verify/env.sh
  ARTIFLOW_URL=$ARTIFLOW_API_ORIGIN ARTIFLOW_TOKEN=$(node scripts/verify-dashboard.mjs token) \
    ARTIFLOW_ARTIFACT=$(node scripts/verify-dashboard.mjs id "Canvas boards") \
    ARTIFLOW_DOC=$(node scripts/verify-dashboard.mjs id "Synthetic Docs") \
    node scripts/smoke-plugin-parity.mjs
  ```

  The two extra steps (`docs read returns structured outline with version and digest`,
  `docs write persists through the authorized room transport and replays once`) pass and the
  script prints `smoke-plugin-parity: all steps passed`. The write mutates only the synthetic
  fixture; re-run `node --env-file=.env.local scripts/seed-doc-fixture.mjs` afterwards to restore
  it. The plugin tool surface and schemas are also checked by
  `bun test --parallel --timeout 60000 ./test/opencode-plugin-doc.test.ts ./test/opencode-plugin-parity.test.ts`; the
  fail-closed deployment without a transport is covered by the MCP and disposable Postgres suites.

- **Token for the plugin.** `node scripts/verify-dashboard.mjs token` prints an access token for the
  `/api/v1` resource the plugin uses. The same token is accepted by
  `bun run api:token -- --origin <origin> --scope "..."` flows.
- **Proof.** Paste the build tail, the `--check` line, the test summary and the smoke output into
  `.runtime/verify/evidence/plugin-check.txt`.

## Gotchas

- `token` defaults to the `/api/v1` resource; an `/mcp` token is rejected by the REST client with
  `Unauthorized`. Do not reuse the MCP token here.
- `ARTIFLOW_SMOKE_WRITE=1` adds the comment steps and needs `ARTIFLOW_DOCUMENT` with a non-empty
  first line; leave it unset for a read-only proof.
- The `gui.cjs` panel only runs inside OpenCode: this driver cannot open it. Its behavior is asserted
  by `test/opencode-plugin-gui*.test.ts`; a change there needs a real OpenCode session to be called
  verified.
- The skill copies are build output: fix the canonical skill in `skills/` and run
  `bun run skills:build`, never edit `plugins/opencode/skills/` directly.
