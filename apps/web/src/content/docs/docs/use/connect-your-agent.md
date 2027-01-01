---
title: Connect your agent
description: Connect your AI agent to Artiflow with one prompt, or set up your app by hand.
quadrant: how-to
reader: user
next:
  link: /docs/use/create-with-your-agent/
  label: Create with your agent
---

Connect your AI agent to Artiflow once. After that, ask it to make Pages, Docs, Designs or Decks and they appear in your library.

You need your Artiflow address (the one you open in your browser), an account there, and an agent. `https://artifacts.example.com` on this page is a placeholder.

```text title="Prompt for your agent"
Connect yourself to Artiflow, where I keep and share what you make. My Artiflow address is <your-artiflow-address>. Set up the connection for the app you are running in, keeping my other settings. Tell me exactly when I need to sign in or restart, and do not ask me to paste any password or key into this chat. When it works, publish a short page called "Hello from my agent" and give me the link.
```

Replace `<your-artiflow-address>` with your own address. Restart the app if your agent asks. When your browser opens, sign in, check the app name and choose **Approve**. If you did not start this, choose **Deny**. It worked when **Hello from my agent** is in your library.

Claude and ChatGPT are set up by hand in their settings, and need an Artiflow address that works from the internet over HTTPS. Ask your administrator.

If it does not work, see [Fix a problem](/docs/use/fix-a-problem/).

## Client configuration

To do it by hand, find your app below. **Connect an agent** in Artiflow shows the same steps with your address filled in. Replace `https://artifacts.example.com` with your own address.

### OpenCode

**Plugin (recommended).** Install the Artiflow plugin. It adds native tools, skills and an Artifacts panel in OpenCode Desktop, with no MCP setup. It needs OpenCode 2.6.6 or later. On an older version, add `@0.6.0` to the package name.

**Terminal**

```sh
opencode plugin add artiflow-opencode-plugin
```

**Inside OpenCode**

```text
/artiflow-setup https://artifacts.example.com
```

Reload the server when OpenCode asks. Run /artiflow to open your library. The first Artiflow tool call opens your browser to approve access.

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

**Plugin (recommended).** OpenWork runs OpenCode plugins, so it uses the same Artiflow plugin. Install version 0.6.0: newer versions do not support OpenWork yet.

**Terminal**

```sh
opencode plugin add artiflow-opencode-plugin@0.6.0
```

**Inside OpenWork**

```text
/artiflow-setup https://artifacts.example.com
```

Restart OpenWork so it loads the plugin with your address. The first Artiflow tool call opens your browser to approve access.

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

To find the file, open **Library > Advanced settings** and choose **Show in Finder**. Use this file, not the **Add workspace MCP** dialog, which cannot finish the sign-in. Sign in promptly, because the approval page times out after a few minutes.

### Claude Code

One command in your terminal.

**Terminal**

```sh
claude mcp add --transport http artiflow https://artifacts.example.com/mcp
```

This connects only the folder you run it in. To use Artiflow everywhere, add `--scope user` after `add`.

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

**Settings > Agents > MCP servers**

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

Add a custom connector in Claude on the web or in Claude Desktop. Your Artiflow address must be reachable from the internet over HTTPS.

**Customize > Connectors > Add custom connector**

```text
Name         artiflow
Server URL   https://artifacts.example.com/mcp
```

Choose Connect on the connector and approve access in your browser.

### ChatGPT

Add a custom MCP server in ChatGPT. Your Artiflow address must be reachable from the internet over HTTPS.

**Plugins > Add custom MCP server**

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

"Compatible" means the app should work but has not been checked from start to finish.
