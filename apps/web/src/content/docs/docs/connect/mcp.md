---
title: Connect an agent
description: Connect OpenCode, OpenWork, Claude Code, Codex, Cursor, VS Code, Gemini CLI, Windsurf, Zed, Kiro, Amp, Warp, Cline, Claude, ChatGPT or any other Streamable HTTP client to an Artiflow instance, with OAuth 2.1 sign-in.
quadrant: how-to
reader: integrator
sidebar:
  order: 2
next:
  link: /docs/connect/opencode/
  label: Connect OpenCode
---

Artiflow exposes one MCP endpoint per instance:

```text
https://artifacts.example.com/mcp
```

It speaks **Streamable HTTP** and authenticates with **OAuth 2.1**: the client registers itself, opens
your instance in a browser for consent, and then presents bearer tokens it stores itself. There is no
static API key to copy, and the endpoint never accepts a dashboard cookie.

## Client configuration

The dashboard lists these products on **Connect an agent** in the same order. Each entry uses a
placeholder origin: replace `https://artifacts.example.com` with your own instance origin.

### OpenCode

**Plugin (recommended).** Install the Artiflow plugin. It adds native tools, skills and the /artiflow panel, with no MCP setup.

**Terminal**

```sh
opencode plugin add artiflow-opencode-plugin
```

**Inside OpenCode**

```text
/artiflow-setup https://artifacts.example.com
```

Reload the server when OpenCode asks, then open /artiflow. The first Artiflow tool call opens your browser to approve access.

[Connect OpenCode](/docs/connect/opencode/) covers the plugin in detail.

**MCP server (alternative).** Add a remote MCP server with one command instead of the plugin.

**Terminal**

```sh
opencode mcp add artiflow --url https://artifacts.example.com/mcp --global
```

Then sign in once:

```sh
opencode mcp auth artiflow
```

The auth command opens your browser to approve access.

### OpenWork

**Plugin (recommended).** OpenWork runs OpenCode plugins, so it uses the same Artiflow plugin.

**Terminal**

```sh
opencode plugin add artiflow-opencode-plugin
```

**Inside OpenWork**

```text
/artiflow-setup https://artifacts.example.com
```

Restart OpenWork so it loads the plugin with your instance. The first Artiflow tool call opens your browser to approve access.

[Connect OpenCode](/docs/connect/opencode/) covers the plugin in detail.

**MCP server (alternative).** Add a remote server to the OpenWork engine config, then restart OpenWork.

**opencode.jsonc**

```json
{
  "mcp": {
    "servers": {
      "artiflow": { "type": "remote", "url": "https://artifacts.example.com/mcp" }
    }
  }
}
```

To find the file, open **Library › Advanced settings** and choose **Show in Finder**. No OAuth block is needed: the engine's default remote-MCP behavior registers itself (dynamic registration, loopback callback, PKCE) and opens your instance's consent page in a browser on the first tool call. Sign in with your own account. The consent page times out after three minutes, so complete it promptly.

Prefer this config path over OpenWork's **Library › Add workspace MCP** dialog: that dialog's "OAuth on this device" panel expects a pasted, pre-registered client id (and secret) and cannot perform dynamic registration, so against this instance it saves the connection but never reports the tools as ready.

Version note: this format is confirmed working on OpenWork Desktop 0.18.58. Upstream 0.18.67 differences are unknown. When reporting issues, record the app version (Settings, About).

### Claude Code

One command in your terminal.

**Terminal**

```sh
claude mcp add --transport http artiflow https://artifacts.example.com/mcp
```

Run /mcp inside Claude Code and follow the sign-in prompt.

### Codex

Add the server to your Codex config, then sign in once.

**~/.codex/config.toml**

```toml
[mcp_servers.artiflow]
url = "https://artifacts.example.com/mcp"
```

Then sign in once from your terminal:

```sh
codex mcp login artiflow
```

The login command opens your browser to approve access.

### Cursor

Add the server to your Cursor config.

**~/.cursor/mcp.json**

```json
{
  "mcpServers": {
    "artiflow": { "url": "https://artifacts.example.com/mcp" }
  }
}
```

Cursor opens your browser the first time a tool needs access.

### VS Code

Add the server to your MCP configuration for GitHub Copilot.

**MCP: Open User Configuration**

```json
{
  "servers": {
    "artiflow": { "type": "http", "url": "https://artifacts.example.com/mcp" }
  }
}
```

VS Code opens your browser the first time it connects.

### Gemini CLI

One command in your terminal.

**Terminal**

```sh
gemini mcp add --transport http artiflow https://artifacts.example.com/mcp
```

Then sign in once inside Gemini CLI:

```text
/mcp auth artiflow
```

The auth command opens your browser to approve access.

### Windsurf

Add the server to your Windsurf MCP config, then refresh the server list in Cascade.

**~/.codeium/windsurf/mcp_config.json**

```json
{
  "mcpServers": {
    "artiflow": { "serverUrl": "https://artifacts.example.com/mcp" }
  }
}
```

Windsurf opens your browser the first time a tool needs access.

### Zed

Add a context server to your Zed settings.

**settings.json**

```json
{
  "context_servers": {
    "artiflow": { "url": "https://artifacts.example.com/mcp" }
  }
}
```

Zed asks you to sign in and opens your browser to approve access.

### Kiro

Add the server to your Kiro MCP config.

**~/.kiro/settings/mcp.json**

```json
{
  "mcpServers": {
    "artiflow": { "url": "https://artifacts.example.com/mcp" }
  }
}
```

Kiro opens your browser the first time it connects.

### Amp

One command in your terminal.

**Terminal**

```sh
amp mcp add artiflow https://artifacts.example.com/mcp
```

Amp opens your browser to approve access the next time it starts.

### Warp

In Settings, open Agents, then MCP servers, choose Add and paste this.

**Settings › Agents › MCP servers**

```json
{
  "artiflow": { "url": "https://artifacts.example.com/mcp" }
}
```

Starting the server opens your browser to approve access.

### Cline

Add the server to your Cline MCP settings.

**cline_mcp_settings.json**

```json
{
  "mcpServers": {
    "artiflow": { "type": "streamableHttp", "url": "https://artifacts.example.com/mcp" }
  }
}
```

Choose Authorize OAuth for the server and approve access in your browser.

### Claude

Add a custom connector in Claude on the web or in Claude Desktop. Your instance must be reachable from the internet over HTTPS.

**Customize › Connectors › Add custom connector**

```text
Name         artiflow
Server URL   https://artifacts.example.com/mcp
```

Choose Connect on the connector and approve access in your browser.

### ChatGPT

Add a custom MCP server in ChatGPT. Your instance must be reachable from the internet over HTTPS.

**Plugins › Add custom MCP server**

```text
Name             artiflow
Server URL       https://artifacts.example.com/mcp
Authentication   OAuth
```

ChatGPT opens your browser to approve access when you create the connector.

### Other client

Any MCP client with Streamable HTTP and OAuth.

**Settings**

```text
Server URL   https://artifacts.example.com/mcp
Auth         OAuth 2.1, approved in your browser
```

The client opens your browser the first time it needs access.

#### Pi

Pi connects through the `pi-mcp-adapter` extension. After upgrading Artiflow, refresh the cached tool list once before the first `artifact_generation_start` call:

```text
/mcp-adapter reconnect artiflow
```

This updates the cached metadata for `artiflow` and drops the old MCP Apps binding for `artifact_generation_start`. Without it, a stale cache in a Pi configuration that exposes individual tools (`directTools`) can still open the MCP UI for that tool; restart Pi after the reconnect if the current session keeps the old tool definition.

## Validation status

| Client       | Status                                |
| ------------ | ------------------------------------- |
| OpenCode     | Validated                             |
| OpenWork     | Compatible, not yet validated         |
| Claude Code  | Validated                             |
| Codex        | Compatible, not yet validated         |
| Cursor       | Compatible, not yet validated         |
| VS Code      | Compatible, not yet validated         |
| Gemini CLI   | Compatible, not yet validated         |
| Windsurf     | Compatible, not yet validated         |
| Zed          | Compatible, not yet validated         |
| Kiro         | Compatible, not yet validated         |
| Amp          | Compatible, not yet validated         |
| Warp         | Compatible, not yet validated         |
| Cline        | Compatible, not yet validated         |
| Claude       | Compatible, not yet validated         |
| ChatGPT      | Compatible, not yet validated         |
| Other client | Any Streamable HTTP client with OAuth |

Roo Code, Continue and JetBrains AI Assistant (2026.3) are not listed. All three support Streamable HTTP, but none documents OAuth for remote servers: Roo Code documents only static headers for auth, and Continue and JetBrains AI Assistant document no sign-in for remote servers. They can still use **Other client** once they add OAuth.

## Compatible is not the same as validated

The endpoint, the OAuth flow and the tool behavior are implemented in this codebase and covered by its
server tests. What differs per product is the host: each client renders consent, tool results and inline previews its
own way, and end-to-end validation of every client's UI is still pending. Two
consequences worth planning around:

- **Inline preview is a host capability.** Clients that implement the MCP Apps extension render the
  viewer inline for committed writes (`artifact_write` and `artifact_commit`); when a committed write
  result carries `url`, the viewer asks the host to open that canonical Artiflow link through
  `ui/open-link` and keeps an **Open in Artiflow** fallback while the agent continues working; that
  is the viewer's own behavior, not an instruction to the agent. Hosts that refuse the automatic open
  still show the preview and the fallback. The inline viewer is read-only and keeps the 52px app top
  bar with the `artiflow` wordmark, the artifact title, **You can view**, the version and
  **Open in Artiflow** on the right; documents render formatted from the published bytes, designs
  and presentations show their artboards, and pages render as stored. `artifact_generation_start`
  carries no MCP Apps metadata:
  it returns its canonical `url` as plain JSON. For a successful new progressive start the agent
  opens that canonical url once immediately unless the client is known to have already opened it
  automatically; a client supporting links does not mean it opens them automatically. If the agent
  has no capability to open it, or opening fails, it shows the person the immediately clickable link
  and continues working. It never waits for the page to load and never opens it again on a retry;
  other calls that return a link do not ask the agent to open it. Clients without MCP Apps receive the full JSON
  result, including `url`, which the agent also includes in its report; the artifact is published
  either way.
- **The endpoint trusts only the hosts your operator configured.** A connection error or `403` while
  the same URL opens in a browser usually means the client's host is not in that list.

## What the agent can do

The MCP server exposes artifact creation and reading, legacy Markdown line and block editing, the
structured Docs v2 read and edit tools (`document_v2_read`, `document_v2_apply`), Docs v2 history,
versions, restore and suggestions, and comments with generic anchors. It has **no** tool to list,
search, share or delete artifacts: those are dashboard actions, so an agent cannot widen access on its
own. `document_publish` and Docs v2 `Publish` freeze a revision of the draft but never share it or
change access; sharing stays in the dashboard. The [MCP tool reference](/docs/api/mcp-tools/) lists
every tool, its scope and its payload.

## Comments

`artifact_list_comments` accepts `{ artifactId, tabId? }` and returns the roots of a document with
their ordered replies; a Markdown root carries its `tabId` and a scene root an `orphaned` flag when
its node left the scene. Each comment reports its author as `{ id, name, image }` and never an email
address. `artifact_add_comment` accepts `{ artifactId, anchor, body, tabId? }`: the quote is the
anchor's `quotedText`, not a separate top-level field. Comments never create a document revision;
the owner, editors and commenters can write comments and a reader cannot.

`artifact_add_comment` adds a root at a discriminated anchor:

| Kind             | Anchor                                                                                         | Document        |
| ---------------- | ---------------------------------------------------------------------------------------------- | --------------- |
| `text-range`     | `{kind, startLine, startCol, endLine, endCol, quotedText}`, 1-indexed, end-exclusive           | Legacy Markdown |
| `block`          | `{kind, blockId, offset, quotedText}`, where `offset` is 0-indexed inside that block's content | Legacy Markdown |
| `doc-v2`         | `{kind, tabId, nodeId, targetKind, start?, end?, line?, region?, quotedText}`                  | Docs v2         |
| `element`        | `{kind, selector, point:{x,y} in 0–1, textHint (≤120 chars), viewportWidth}`                   | HTML            |
| `page-point`     | `{kind, x in 0–1, y in pixels, viewportWidth}`                                                 | HTML            |
| `interior-point` | `{kind, frameId, nodeId, tag, digest, point:{x,y} in 0–1}`, an element inside a live artboard  | Canvas          |

The `doc-v2` `targetKind` is `text` (UTF-16 offsets `start` and `end` into a text block), `line` (a
1-indexed line of a code, Mermaid or math source with optional offsets), `cell` (a table cell),
`image` (an image node with an optional normalized `region`) or `block` (any node). The dashboard and
HTTP comment routes validate that anchor against the live tab, keep it attached through edits and
relink it when the target disappears.

A `text-range` quote must match the current source exactly, or the call refuses with
`anchor_mismatch`; a `block` anchor is refused with `unknown_block` when the current draft does not
hold that block or its quote is not at `offset`; `element` and `page-point` anchors are validated for shape only and positioned by
the client. An anchor the document kind does not accept refuses with `unsupported_anchor_kind`. A
root without an anchor is refused, and replies carry no anchor at all.

An interior-point thread follows its element inside a live artboard through its tag and content
digest: a unique digest elsewhere is a move, the same tag on the path with another digest is a content
change that keeps the thread open, and a different tag on the path with the digest nowhere resolves the
thread automatically from a confirmed artboard reading, keeping it as resolved history.

`artifact_reply_comment` takes only a body and inherits its root's context; replying to a reply
refuses with `nested_reply`. `artifact_resolve_comment` and `artifact_unresolve_comment` act on roots
only and record who resolved the thread. Comments never create document revisions.

## Sign-in and tokens

- The first call that needs access opens your instance's consent page in a browser.
- Approving it grants the client the scopes it asked for: `artifacts:write` to publish and edit,
  `artifacts:read` to read artifacts and source back, and `comments:write` when the client asks to
  write comments.
- The token lives in the client's credential store; it is not your browser session and not a secret you
  paste into a configuration file. A missing, expired or refused token answers `401` with a
  `WWW-Authenticate` challenge, and the client repeats discovery and sign-in.

## Troubleshooting

| Symptom                                        | Likely cause                                                                                  |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `401` before any tool runs                     | Sign-in never completed, or the client discarded its stored token. Re-run the client's login. |
| `insufficient_scope` and nothing published     | Consent approved without `artifacts:write`; re-authenticate and approve the full request.     |
| `403` on connect while the URL works elsewhere | The host the client sends is not in the instance's allowed host list.                         |
| No tools listed at all                         | The entry is not a remote/HTTP MCP server, so the client never requests the tool list.        |
| `too_large` from `artifact_write`              | The document exceeds the single-call cap; see [Limits](/docs/api/limits/).                    |

## Next

[Connect OpenCode](/docs/connect/opencode/) installs the plugin, and [Quickstart](/docs/start/quickstart/)
publishes a first page over this connection.
