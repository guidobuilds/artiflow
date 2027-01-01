# Artiflow for OpenCode

Native Artiflow tools, skills and an artifact viewer panel for [OpenCode](https://opencode.ai)
and OpenWork. No MCP connection needed.

## Requirements

| Your app                                           | Plugin version |
| -------------------------------------------------- | -------------- |
| OpenCode 2.6.6 or later (panel: GUI contract 1.22) | `0.7.0`        |
| OpenCode 2.5 or earlier, and OpenWork 0.18.67      | `0.6.0`        |

Version 0.7.0 is built against OpenCode 2.6.6, and its panel was tested in OpenCode Desktop 2.6.7.
OpenCode provides `@opencode/plugin` and `effect`, which the plugin declares as peer dependencies:

- `@opencode/plugin` accepts `^2.6.6`, the OpenCode versions the plugin supports.
- `effect` is exactly `4.1.0`, the version that OpenCode 2.6.6 to 2.7.0 pins.

The repository builds against exactly `@opencode/plugin` 2.6.6, `@opencode/schema` 2.6.6 and `effect`
4.1.0. Dependabot does not propose updates for them, patches included. Raise them by hand, together, when
the oldest supported OpenCode changes.

```sh
opencode plugin add artiflow-opencode-plugin
```

On OpenCode 2.5 or earlier, and in OpenWork, install the older version and do not update it:

```sh
opencode plugin add artiflow-opencode-plugin@0.6.0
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
- **Artifacts panel** in OpenCode Desktop: the artifacts of the current session, each in its own
  tab with the Artiflow viewer inside. `/artiflow` opens your library in the browser. The panel uses
  OpenCode's experimental GUI plugin SDK, which changes between OpenCode releases, so a Desktop
  upgrade can require a plugin update.

Authentication is per instance: the first write opens one browser consent, then the OpenCode server
stores and refreshes the token. The panel never receives that token. For each viewer, the server asks
your instance for a single-use code that lasts 60 seconds, and the viewer exchanges it for a read-only
session cookie. That cookie works for every artifact you can read. The instance checks your access on
each read of the viewer and of its images. Signing out of Artiflow ends the cookie.

The viewer needs an `https` instance, or `http` on `localhost` or a loopback address. With any other
address, or an instance that is too old, open the artifact in the browser from the same tab.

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
`npm run build:plugin`. It writes two files that git does not track:

- `dist/server.mjs`, the server half, exported as `./server` and `./server-standalone`.
- `gui/init.js`, the panel, loaded through `gui/plugin.toml`, which is exported as
  `./gui-experimental`.

`src/` is not published. `prepack` runs `scripts/pack-plugin.mjs verify`, which checks the packaged
skills, the exports, the panel manifest (id, version, contract and capabilities) and the modules the
bundles leave to OpenCode, so build before `npm pack`. Plugin tests live under `test/opencode-plugin*`.
They build a bundle only when it is missing, so run `npm run build:plugin` after you change `src/`.

To load the panel from a checkout, start OpenCode Desktop with `--plugin-dir <checkout>/plugins/opencode/gui`.
Add `--plugin-index` to print what it registers to stderr; Desktop keeps running, so stop it yourself.
