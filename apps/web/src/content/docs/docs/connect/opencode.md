---
title: Connect OpenCode
description: Install the Artiflow plugin for OpenCode and OpenWork in one step, configure your instance inside the product, and keep skills, tools and the artifact viewer native.
quadrant: how-to
reader: integrator
sidebar:
  order: 3
next:
  link: /docs/api/mcp-tools/
  label: MCP tool reference
---

The plugin gives OpenCode and OpenWork Desktop native Artiflow tools, skills and an artifact
viewer panel, with no MCP connection required. Everything runs through the plugin package on npm:

```sh
opencode plugin add artiflow-opencode-plugin
```

Then configure your instance once, inside OpenCode:

```text
/artiflow-setup https://artifacts.example.com
```

Replace the origin with your own instance. The command validates it and persists it per plugin;
after a server reload (OpenCode tells you the exact step in the command output) the native
`artiflow_*` tools, skills and the `/artiflow` panel activate. That is the whole installation,
with no environment variables. In OpenWork, restart the app so it loads the plugin with your
instance.

## What you get

| Capability        | How it works                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Native tools      | `artiflow_get`, `artiflow_get_markdown`, `artiflow_edit_lines`, `artiflow_write`, `artiflow_write_file`, `artiflow_list_comments`, `artiflow_add_comment`, `artiflow_reply_comment`, `artiflow_resolve_comment`, `artiflow_unresolve_comment`, `artiflow_resolve_link` and `artiflow_viewer_url` call your instance's API directly, alongside the canvas tools `artiflow_scene_outline`, `artiflow_scene_system`, `artiflow_scene_read` and `artiflow_scene_apply`, the progressive session tools `artiflow_generation_start`, `artiflow_generation_get` and `artiflow_generation_update`, and `artiflow_document_apply`. |
| Skills            | `creating-artifacts`, `designing-artifacts`, `using-artiflow` and `opencode-large-artifacts` register automatically, adapted to the native tools, with no manual skill installation.                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `/artiflow` panel | In OpenCode Desktop: an artifact library and a viewer panel with OAuth sign-in.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

## Progressive writing

The plugin serves the same progressive flow natively over the HTTP API, with no MCP connection in
between and no skill to install: the tools arrive with their descriptions, and `artiflow_howto` topic
`progressive` holds the single-use placeholder rules. `artiflow_generation_start` creates a Doc or
Design early from a title, a kind and an outline of labels, returns the stable `url`, and answers the
`artifactId`, `sessionId` and `draftSeq`. The plugin opens that `url` for the person automatically:
its integrated viewer panel in OpenCode Desktop, or the system browser when no Desktop GUI is
attached, with no duplicate open. Deliver each pending reservation
once with `artiflow_document_apply` (markdown, `replace_block` on the reservation's block) or
`artiflow_scene_apply` (canvas, `add_frame` naming the reservation as the frame id), alone or in a
batch, carrying `generation: { sessionId, nextIntent?, close? }` in the same call. The plugin talks to
the artifact-scoped v1 routes, so `artiflow_generation_get` and `artiflow_generation_update` take the
`artifactId` (`tabId` optional) instead of a `sessionId` alone; `artiflow_viewer_url` returns the same
link without a network call.

The call model is one start call plus one apply call per batch: four reservations take two calls
delivered together or four calls as 1+2+1, with `nextIntent` and `close` travelling in the same batch
and no control call per section. `artiflow_generation_update` is needed only when the plan changes or a
reservation is withdrawn, and `artiflow_generation_get` only recovers a lost reply. A withdrawn
placeholder is omitted and the batch is retried with the pending reservations only, never recreated;
delivered content and the person's edits are left alone. The flow is for a new Doc or Design, never to
rewrite an existing artifact.

## MCP server instead

If you would rather run an MCP server than the plugin, add it with one command:

```sh
opencode mcp add artiflow --url https://artifacts.example.com/mcp --global
```

Then sign in once:

```sh
opencode mcp auth artiflow
```

[Connect an agent](/docs/connect/mcp/) covers the MCP server alternative and every other supported client.

## Alternatives and precedence

If you would rather configure the URL in a file, the plural `plugins` form in your `opencode.json`
also works and takes precedence over `/artiflow-setup`:

```json
{
  "plugins": [
    {
      "package": "artiflow-opencode-plugin",
      "options": { "url": "https://artifacts.example.com" }
    }
  ]
}
```

The `ARTIFLOW_URL` environment variable keeps working as a compatibility fallback, in that same
order: `options.url` first, then the URL persisted by `/artiflow-setup`, then the environment.
OpenCode Desktop resolves the origin through the plugin itself, so you never need `launchctl
setenv`.

## OpenWork Desktop

OpenWork inherits OpenCode plugins. After installing the package and running `/artiflow-setup`,
restart OpenWork so the engine reloads the plugin with your instance URL.

## Updating

`opencode plugin update artiflow-opencode-plugin` keeps the installed package current; the URL
you configured persists across updates.

Comment-writing tools need the `comments:write` scope. A connection created before that scope
existed keeps working for reads and writes, and the first comment it tries to write opens one
browser consent instead of reusing the older token: approve it and the plugin stores the new
grant. Running `/artiflow-setup` again does the same thing if the consent window was closed.

## Next

[Connect an agent](/docs/connect/mcp/) covers the MCP server alternative and every other supported
client, and the [MCP tool reference](/docs/api/mcp-tools/) lists every tool the plugin and the server
expose.
