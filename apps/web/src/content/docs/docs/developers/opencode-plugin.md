---
title: OpenCode plugin
description: Install and configure the Artiflow plugin for OpenCode and OpenWork, and see the native tools it registers.
quadrant: reference
reader: developer
next:
  link: /docs/developers/set-up/
  label: Set up your environment
---

The plugin gives OpenCode and OpenWork Desktop native Artiflow tools, skills and an artifact
viewer panel, with no MCP connection required. Everything runs through the plugin package on npm:

```sh
opencode plugin add artiflow-opencode-plugin
```

Plugin 0.7.0 needs OpenCode 2.6.6 or later. See [Supported versions](#supported-versions) for OpenWork
and older OpenCode versions.

Then configure your instance once, inside OpenCode:

```text
/artiflow-setup https://artifacts.example.com
```

Replace the origin with your own instance. The command validates it and persists it per plugin;
after a server reload (OpenCode tells you the exact step in the command output) the native
`artiflow_*` tools, the skills and the Artifacts panel activate. That is the whole installation,
with no environment variables. In OpenWork, restart the app so it loads the plugin with your
instance.

## What you get

| Capability      | How it works                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Native tools    | `artiflow_get`, `artiflow_write`, `artiflow_write_file`, `artiflow_list_comments`, `artiflow_add_comment`, `artiflow_reply_comment`, `artiflow_resolve_comment`, `artiflow_unresolve_comment`, `artiflow_resolve_link`, `artiflow_howto` and `artiflow_viewer_url` call your instance's API directly, alongside the canvas tools `artiflow_scene_outline`, `artiflow_scene_system`, `artiflow_scene_read` and `artiflow_scene_apply`, the progressive session tools `artiflow_generation_start`, `artiflow_generation_get` and `artiflow_generation_update`, and the Doc tools `artiflow_document_read` and `artiflow_document_apply`. |
| Skills          | `creating-artifacts`, `designing-artifacts`, `using-artiflow` and `opencode-large-artifacts` register automatically, adapted to the native tools, with no manual skill installation.                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Artifacts panel | In OpenCode Desktop: the artifacts of the session, each in a tab with the viewer.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

## Supported versions

| App                     | Plugin version | Panel                                   |
| ----------------------- | -------------- | --------------------------------------- |
| OpenCode 2.6.6 or later | `0.7.0`        | Yes, in OpenCode Desktop                |
| OpenCode 2.5 or earlier | `0.6.0`        | The earlier panel, where it supports it |
| OpenWork 0.18.67        | `0.6.0`        | The earlier panel, where it supports it |

On the older apps, install that version and do not update it:

```sh
opencode plugin add artiflow-opencode-plugin@0.6.0
```

## The Artifacts panel

The panel lists the artifacts that the current session created or changed, as a grid or a list. Each
artifact opens in its own tab. When the agent starts a new Doc or Design, its tab opens by itself. If
the panel cannot show it, the plugin opens the browser instead.

`/artiflow` opens your library in the browser. **Settings > Artiflow** shows the address in use.

A tab opens the artifact read-only in the Artiflow frame: the 52 px app top bar with the
`artiflow` wordmark, the artifact title, **You can view**, the version and **Open in Artiflow**,
with no Back to library, Share or editing tools. A Doc opens in its reading view; Designs, Decks and
Pages render as the viewer shows them. The viewer reloads when a new version is saved. If that happens
while the tab is hidden, it reloads when you come back.

**Open in Artiflow** and the links in a Doc open in your browser. Links inside a Page, a Design or a Deck
do not: that content runs in a sandboxed frame that the panel does not listen to. Use **Open in
browser** to follow them.

### Sign-in

The panel uses the sign-in of the native tools. If there is none, the tab shows **Sign in to Artiflow**,
which opens the browser once.

- The OAuth token stays in the OpenCode server. The panel never receives it.
- For each viewer, the server calls `POST /api/viewer/bootstrap` and gets a code that works once and
  lasts 60 seconds.
- The viewer exchanges the code for the `artiflow_embed` cookie, which lasts 12 hours, belongs to one
  user on one instance and only reads artifacts. It is `HttpOnly`, `SameSite=Lax` and, on `https`, `Secure`.
- The instance checks your access on every read of the viewer and of its images. Image addresses inside
  the sandboxed frame work without the cookie, for up to five minutes, and only while that embed session
  and your access last.
- Signing out of Artiflow, a password change or an administrator's revocation ends the cookie. The panel
  then gets a new one with the plugin's own sign-in, if that is still valid.

### How the panel follows the viewer

The panel checks the viewer when OpenCode reports a change in it, and twice a second while the tab shows,
because a clicked link does not cause a report. It reads the state from attributes on the page. If
OpenCode cannot run that check, the panel uses the page title, which names the same state. With the title
alone it cannot tell which version is showing or which link was clicked.

If the viewer leaves the artifact, the panel opens the artifact again. OpenCode reports the change after
it happens, so the other page can load for a moment.

### When the viewer does not open

| What you see                               | What to do                                                                                     |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| Only an **Open in Artiflow** button        | The instance uses `http` on another machine. Use `https`, or open the artifact in the browser. |
| "does not support the embedded viewer"     | Update the Artiflow instance.                                                                  |
| "You do not have access to this artifact." | Ask the owner to share it with the account you signed in with.                                 |
| "The viewer did not answer in time."       | Choose **Reload artifact**. If it happens again, check that the instance is reachable.         |

## Docs

The plugin serves the structured Doc surface: `artiflow_document_read` and
`artiflow_document_apply` drive a format 2 Doc by tab, selector, guard, granular operation and
Markdown snippet. Markdown is the exchange projection through `artiflow_document_read`
`mode: "markdown"`, Markdown operations and export; there is no legacy draft format. Writing a
`.md` file with `artiflow_write_file` is refused because Docs use the progressive flow: start with
`artiflow_generation_start` (`kind: "doc"` by default) and deliver content with
`artiflow_document_apply`. Call `artiflow_howto` with the topic a tool description names
(`structured-docs`, `comments` or `progressive`) before the first write of that kind; the plugin
serves the same rule topics as the MCP server, renamed to its native tools.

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
the same artifact, with `artiflow_document_apply` (markdown, `replace_markdown` or `replace_node` on the reservation's
node) or `artiflow_scene_apply` (canvas, `add_frame` naming the reservation as the frame id),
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

[Connect your agent](/docs/use/connect-your-agent/) covers connecting other agents.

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

OpenWork inherits OpenCode plugins. OpenWork 0.18.67 includes OpenCode 2.2.6, so install plugin
`0.6.0`, run `/artiflow-setup` and restart OpenWork so the engine reloads the plugin with your instance
URL.

## Updating

`opencode plugin update artiflow-opencode-plugin` keeps the installed package current; the URL
you configured persists across updates. Do not run it on OpenCode 2.5 or earlier, or in OpenWork: it
installs 0.7.0, which those apps do not support.

Comment-writing tools need the `comments:write` scope. A connection created before that scope
existed keeps working for reads and writes, and the first comment it tries to write opens one
browser consent instead of reusing the older token: approve it and the plugin stores the new
grant. Running `/artiflow-setup` again does the same thing if the consent window was closed.
