# Artiflow for OpenCode

Native Artiflow tools, skills and an artifact viewer panel for [OpenCode](https://opencode.ai)
and OpenWork. No MCP connection needed.

## Requirements

`@opencode/plugin` `^2.2.7`. Versions 2.2.7, 2.3.0 and 2.4.2 are the ones this release was
built and tested against. The plugin declares the modules it loads from its host —
`@opencode/plugin`, `effect`, `solid-js` and `electron` — as peer dependencies, so your OpenCode
install provides them and this package keeps no copy of its own. `electron` is optional because
it only comes from OpenCode Desktop. Installing against a host outside those ranges reports a
peer warning.

```sh
opencode plugin add artiflow-opencode-plugin
```

Then configure your instance once, inside OpenCode:

```text
/artiflow-setup https://your-instance.example.com
```

Restart/reload the server (OpenCode tells you the exact step) and open `/artiflow`.
Full user guide: [`apps/web/src/content/docs/docs/developers/opencode-plugin.md`](../../apps/web/src/content/docs/docs/developers/opencode-plugin.md).

## Configuration

Two ways, `options.url` wins when both are set:

```json
{
  "plugins": [
    {
      "package": "artiflow-opencode-plugin",
      "options": { "url": "https://your-instance.example.com" }
    }
  ]
}
```

The URL must be an HTTP(S) origin: credentials, path prefixes, queries and fragments
are rejected.

## What you get

- **Tools** — `artiflow_howto`, `artiflow_get`, `artiflow_get_markdown`, `artiflow_edit_lines`,
  `artiflow_write`, `artiflow_write_file`, `artiflow_generation_start`, `artiflow_generation_get`,
  `artiflow_generation_update`, `artiflow_document_apply`, `artiflow_document_read`,
  `artiflow_document_apply`, `artiflow_list_comments`,
  `artiflow_add_comment`, `artiflow_reply_comment`, `artiflow_resolve_comment`,
  `artiflow_unresolve_comment`, `artiflow_resolve_link`,
  `artiflow_scene_outline`, `artiflow_scene_read`, `artiflow_scene_system`,
  `artiflow_scene_apply` and `artiflow_viewer_url`. They call the instance's
  `/api/v1` API with an OAuth token; comment tools ask for a `comments:write`
  consent when needed. `artiflow_howto` serves the same rule topics as the MCP
  server's `howto` tool, written for these tool names, with every tool this
  plugin does not serve listed as unavailable at the end of the topic body.
  `artiflow_document_read` and `artiflow_document_apply` address a Doc's
  format 2 draft (read howto topic `structured-docs`); there is no legacy draft
  format, and Markdown is only the exchange projection. Writing a `.md` file with
  `artiflow_write_file` is refused: new Docs start with `artiflow_generation_start`
  (`kind: "doc"` by default) and deliver content with `artiflow_document_apply`.
  New Docs and Designs start with `artiflow_generation_start` as their required first
  creation as soon as title and kind are known, before drafting, researching or waiting
  for a plan: `idempotencyKey` is required, `outline` is omitted while unknown and never
  sent as `[]`, and `artiflow_generation_update` appends reservations later. Ready
  sections or screens are delivered as they become ready with `artiflow_document_apply`
  or `artiflow_scene_apply` on the same artifact, carrying `generation` with `nextIntent`
  and `close`, and the last batch closes the session. Pages, decks, imports and existing
  revisions keep their existing paths. The plugin opens the link returned by a successful
  new-progressive start itself (integrated viewer panel in OpenCode Desktop, or the
  system browser when headless) and never delegates opening to the agent; the agent must
  never open it in the plugin. The flow, call model and link rule are in topic
  `progressive`, so a client discovers them from the tool descriptions with no skill
  installed; `opencode-large-artifacts` covers file writes for HTML, decks and imports
  versus the progressive path for new Docs and Designs.
- **Skills** — `creating-artifacts`, `designing-artifacts`, `using-artiflow` and
  `opencode-large-artifacts`, bundled and scoped to these tools. No manual install.
  `creating-artifacts`, `designing-artifacts` and `using-artiflow` are generated
  from the canonical `skills/` directory by `bun run skills:build`; edit the
  canonical skill, never the copy under `plugins/opencode/skills/`.
- **`/artiflow` panel** — in OpenCode Desktop: artifact library and viewer with
  OAuth sign-in. It is built on OpenCode's experimental GUI plugin SDK, which
  changes between OpenCode releases, so a Desktop upgrade can require a plugin
  update.

Authentication is per instance: the first write opens one browser consent, then
the token is stored and refreshed.

## Updating

```sh
opencode plugin update artiflow-opencode-plugin
```

The configured URL persists across updates.

## Publishing

`npm publish` of this package is automated through **npm trusted publishing** (no
npm token in the repository):

1. Bump `version` in this `package.json` and land it on `main`.
2. On npmjs.com → package → Settings → Trusted publishing: GitHub Actions, org
   `guidobuilds`, repository `artiflow`, workflow `publish-plugin.yml`, empty environment.
3. Run **Actions → publish-plugin → Run workflow** with that version.

The workflow builds both bundles, runs the plugin tests, verifies the packaged
skills, refuses a version that does not match this file or is already on npm, and
publishes with provenance.

## Development

From the repository root: `bun install --frozen-lockfile`, then
`npm run build:plugin`. `prepublishOnly` builds `dist/server.mjs` and the desktop
panel bundle `dist/gui.cjs`; `dist/` is not tracked. The public entries are
`./server` (with `./server-standalone` as an alias) to the server bundle and `./gui`
(with `./gui-experimental` as a deprecated alias that is removed in a future
release) to the desktop panel; `src/` is not published. `prepack` runs
`scripts/pack-plugin.mjs verify`, which checks the packaged skills, requires every
export to be an existing built bundle under `dist/`, and reads the built bundles
to prove the manifest declares every module they leave to the host as a peer with
a version range, so a bare `npm pack` needs those bundles built first. Plugin tests live under
`test/opencode-plugin*` and rebuild the bundles they need, so they pass from a
clean checkout.
