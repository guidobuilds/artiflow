---
routes: []
---

# OpenCode plugin

The OpenCode plugin ships Artiflow as native tools, a viewer link and generated skills inside a real
OpenCode session. Its verifiable surfaces from this repository are the built bundles, the generated
skill copies, the plugin's own tests, the HTTP client it shares with the REST API, and the panel inside
OpenCode Desktop 2.6.6 or later.

## Sub-features

- `plugin-build` compiles the server bundle into `plugins/opencode/dist` and the panel into
  `plugins/opencode/gui`.
- `plugin-skills` regenerates the harness copies of the canonical skills and refuses drift.
- `plugin-parity` proves the plugin's tool surface matches the MCP tools it mirrors.
- `plugin-rest` runs the plugin's own REST client against a live instance with an API token.
- `plugin-doc` exposes `document_read` and `document_apply` over the same REST routes,
  reads a synthetic format 2 draft, writes through the authorized room transport and replays the
  same key without duplicating the draft.
- `plugin-gui` is the Artifacts panel in OpenCode Desktop, driven by hand with the recipe below.

## How to get to it (user POV)

- Install the published plugin in OpenCode; the plugin contributes tools, the skills in
  `plugins/opencode/skills/` and the viewer link it opens itself.
- From a checkout: `npm run build:plugin`, `bun run skills:build --check` and
  `bun test --parallel --timeout 60000 ./test/opencode-plugin-*.test.ts`.
- With a running instance, a token and one artifact: `scripts/smoke-plugin-parity.mjs`.

## Driving it with verify-dashboard

Preconditions:

- `node scripts/verify-dashboard.mjs serve` started the instance and the fixtures are seeded.
- The plugin dependencies are installed (`bun install`).

- **Build the bundles.** Run `npm run build:plugin`. It writes the server bundle under
  `plugins/opencode/dist` and the panel bundle under `plugins/opencode/gui`.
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

## Driving the panel in OpenCode Desktop

Use a separate profile, so the run cannot touch the person's OpenCode data. Changing `HOME` is not
enough: a shell can export `OPENCODE_DB`, which points at the real database.

1. Create an empty folder for the run, with a `home` folder in it. In
   `home/.config/opencode/opencode.json`, add the checkout's `plugins/opencode` folder to `plugins`, with
   `options.url` set to the local instance.
2. Start every OpenCode program with `env -i` and only these variables: `HOME`, `PATH`, `TMPDIR`, the four
   `XDG_*_HOME` folders and `OPENCODE_DB`, all inside that folder.
3. Give the profile its own port with `opencode service set port <port>`.
4. Check the plugin: start Desktop with `--plugin-dir <checkout>/plugins/opencode/gui --plugin-index`. On
   stderr it lists the `artiflow.main` panel, the `artiflow.artiflow` command and the settings entry. Then
   stop it.
5. Start Desktop with only `--plugin-dir`. Before you go on, run `lsof -p <pid>` and check that the open
   database is the one in your folder.

Then check, in an unlocked and visible window:

- [ ] A session that wrote artifacts lists them, as a grid and as a list.
- [ ] An artifact opens in a tab, and after **Loading artifact…** the viewer shows it.
- [ ] Without a saved sign-in, the tab shows **Sign in to Artiflow**. After approval, the viewer opens.
- [ ] A new version written by the agent appears in the open tab.
- [ ] A new version saved over the HTTP API while the tab is hidden appears once you return to the tab.
- [ ] **Open in Artiflow** and a link inside a Doc open the browser, and the tab stays on the artifact.
- [ ] After the rows of `embedSessions` are deleted, **Reload** shows the artifact again with no question.
- [ ] `artiflow_generation_start` opens the new Doc in a tab, and the browser does not open.
- [ ] Switching tabs and sessions keeps the page. Closing a tab and restoring it opens the artifact again.

A locked screen draws no panels, so nothing renders there. To check only the layout, Desktop can render
without a window: `--scene session --snap <file>.png --realtime --at 20 --plugin-dir <folder>`. That mode
uses sample sessions and has no web engine, so the viewer stays empty.

## Gotchas

- `token` defaults to the `/api/v1` resource; an `/mcp` token is rejected by the REST client with
  `Unauthorized`. Do not reuse the MCP token here.
- `ARTIFLOW_SMOKE_WRITE=1` adds the comment steps and needs `ARTIFLOW_DOCUMENT` with a non-empty
  first line; leave it unset for a read-only proof.
- The panel only runs inside OpenCode Desktop: this driver cannot open it. Its logic is asserted by
  `test/opencode-plugin-gui*.test.ts`, `test/opencode-plugin-panel*.test.ts` and
  `test/opencode-plugin-viewer*.test.ts`; a change there needs the Desktop recipe to be called verified.
- The plugin tests build a bundle only when it is missing. Run `npm run build:plugin` after every source
  change, or they test the old bundle. If `npm` is an alias for another package manager, use
  `command npm`.
- `window.opencode` appears after the first scripts of a page have run. A page that needs it must wait.
- `Embeds.Changed` does not fire when a page only changes a DOM attribute, so a clicked link is found by
  the timer, not by the event.
- To ask whether one artifact tab shows, use `Layout.PanelState` with the plugin id in front:
  `artiflow:artifact:<artifactId>`.
- The skill copies are build output: fix the canonical skill in `skills/` and run
  `bun run skills:build`, never edit `plugins/opencode/skills/` directly.
