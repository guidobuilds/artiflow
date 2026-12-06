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

| Capability        | How it works                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Native tools      | `artiflow_get`, `artiflow_get_markdown`, `artiflow_edit_lines`, `artiflow_write`, `artiflow_write_file`, `artiflow_list_comments`, `artiflow_add_comment`, `artiflow_reply_comment`, `artiflow_resolve_comment`, `artiflow_unresolve_comment`, `artiflow_resolve_link` and `artiflow_viewer_url` call your instance's API directly, alongside the canvas tools `artiflow_scene_outline`, `artiflow_scene_system`, `artiflow_scene_read` and `artiflow_scene_apply`. |
| Skills            | `creating-artifacts`, `designing-artifacts`, `using-artiflow` and `opencode-large-artifacts` register automatically, adapted to the native tools, with no manual skill installation.                                                                                                                                                                                                                                                                                |
| `/artiflow` panel | In OpenCode Desktop: an artifact library and a viewer panel with OAuth sign-in.                                                                                                                                                                                                                                                                                                                                                                                     |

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
