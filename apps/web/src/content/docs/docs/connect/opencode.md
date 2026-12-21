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

| Capability        | How it works                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Native tools      | `artiflow_get`, `artiflow_get_markdown`, `artiflow_edit_lines`, `artiflow_write`, `artiflow_write_file`, `artiflow_list_comments`, `artiflow_add_comment`, `artiflow_reply_comment`, `artiflow_resolve_comment`, `artiflow_unresolve_comment`, `artiflow_resolve_link`, `artiflow_howto` and `artiflow_viewer_url` call your instance's API directly, alongside the canvas tools `artiflow_scene_outline`, `artiflow_scene_system`, `artiflow_scene_read` and `artiflow_scene_apply`, the progressive session tools `artiflow_generation_start`, `artiflow_generation_get` and `artiflow_generation_update`, and the document tools `artiflow_document_apply`, `artiflow_document_v2_read` and `artiflow_document_v2_apply`. |
| Skills            | `creating-artifacts`, `designing-artifacts`, `using-artiflow` and `opencode-large-artifacts` register automatically, adapted to the native tools, with no manual skill installation.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `/artiflow` panel | In OpenCode Desktop: an artifact library and a viewer panel with OAuth sign-in.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

The panel opens the artifact read-only in the Artiflow frame: the 52px app top bar with the
`artiflow` wordmark, the artifact title, **You can view**, the version and **Open in Artiflow**,
with no Back to library, Share or editing tools. A Doc opens in its reading view; Designs, Decks and
Pages render as the viewer shows them.

## Docs v2 and legacy Markdown

The plugin serves both document draft formats. `artiflow_document_v2_read` and
`artiflow_document_v2_apply` drive a Docs v2 draft (format 2) by tab, selector, guard, granular
operation and Markdown snippet; `artiflow_document_apply`, `artiflow_get_markdown` and
`artiflow_edit_lines` keep working on a format 1 legacy Markdown draft. Each side refuses the other
format with `version_mismatch` instead of falling back to Markdown. Markdown remains the exchange
projection through `artiflow_document_v2_read` `mode: "markdown"`, Markdown operations and export.
Call `artiflow_howto` with the topic a tool description names (`structured-docs`, `documents`,
`comments` or `progressive`) before the first write of that kind; the plugin serves the same rule
topics as the MCP server, renamed to its native tools.

## Progressive writing

The plugin serves the same progressive flow natively over the HTTP API, with no MCP connection in
between and no skill to install: the tools arrive with their descriptions, and `artiflow_howto` topic
`progressive` holds the single-use placeholder rules. A NEW Doc or Design starts with the required
first creation call as soon as its title and kind are known, before drafting, researching or waiting
for a plan: `artiflow_generation_start` creates the artifact, its first revision, the draft at
sequence 0 and the plan, returns the stable canonical `url`, and answers `artifactId`, `sessionId` and
`draftSeq`. `idempotencyKey` is required. Include an `outline` of labels only when the sections or
screens are already known; omit it while unknown (never send `[]`), and append reservations later
with `artiflow_generation_update` as the plan grows. Pages, decks, imports and existing revisions are
not created this way and keep their whole-write or existing edit paths.

The plugin opens the returned `url` for the person itself: its integrated viewer panel in OpenCode
Desktop, or the system browser when no Desktop GUI is attached, with no duplicate open. The plugin
never delegates opening to the agent: the agent never opens that link in the plugin; it keeps
delivering and never waits for the page to load, and it never reopens the link on a retry. Other calls
that return a link do not ask the agent to open it. Deliver each pending section or screen as soon as it is ready, on
the same artifact, with `artiflow_document_apply` (markdown, `replace_block` on the reservation's
block) or `artiflow_scene_apply` (canvas, `add_frame` naming the reservation as the frame id),
carrying `generation: { sessionId, nextIntent?, close? }` in the same call, and close on the last
batch. A batch may carry one ready reservation or several that are ready together (for example
1+2+1); never hold ready content back for one giant final batch. The plugin talks to the
artifact-scoped v1 routes, so `artiflow_generation_get` and `artiflow_generation_update` take the
`artifactId` (`tabId` optional) instead of a `sessionId` alone; `artiflow_viewer_url` returns the same
link without a network call.

The call model is one start call as soon as title and kind are known, plus one apply call per batch as
content becomes ready: four reservations delivered incrementally take one start plus three batches as
1+2+1, not one start plus one giant final batch. `nextIntent` and `close` travel in the same batch
and no control call is needed per section. `artiflow_generation_update` is needed only when the plan
grows or changes or a reservation is withdrawn, and `artiflow_generation_get` only recovers a lost
reply or reconciles withdrawals. A withdrawn placeholder is omitted and the batch is retried with the
pending reservations only, never recreated; delivered content and the person's edits are left alone.
The flow is for a new Doc or Design, never to rewrite an existing artifact.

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
