---
title: MCP quickstart
description: Connect an MCP client, publish a Page and update it.
quadrant: tutorial
reader: developer
next:
  link: /docs/developers/authentication/
  label: Authentication
---

At the end your client has published a Page to your instance. You need an account on the instance and a
client that supports MCP over Streamable HTTP. `https://artifacts.example.com` is a placeholder.

```text title="Prompt for your agent"
Using the Artiflow connection, call howto with the topic "workflow". Then publish a small HTML page
titled "Pricing comparison" and give me the link it returns.
```

## 1. Connect

The endpoint is your instance origin plus `/mcp`. For Claude Code:

```sh
claude mcp add --transport http artiflow https://artifacts.example.com/mcp
```

Run `/mcp` inside Claude Code and follow the sign-in. Approve the consent screen in the browser. For
other clients, see [Connect your agent](/docs/use/connect-your-agent/).

## 2. Publish

Call `artifact_write` with the page in `text`, `kind` set to `html` and a `title`:

```json title="artifact_write"
{
  "kind": "html",
  "title": "Pricing comparison",
  "text": "<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n<title>Pricing comparison</title>\n<style>\nbody{font:16px/1.5 system-ui,sans-serif;margin:24px;background:#fbf6ea;color:#16291f}\nh1{font-size:20px;margin:0 0 16px}\ntable{border-collapse:collapse;width:100%;max-width:42rem}\nth,td{border:1px solid #bfae86;padding:8px 10px;text-align:left}\nth{background:#efe3c8}\n</style>\n</head>\n<body>\n<h1>Pricing comparison</h1>\n<table>\n<thead><tr><th>Tier</th><th>Price</th><th>Seats</th></tr></thead>\n<tbody>\n<tr><td>Starter</td><td>$9 per seat</td><td>3</td></tr>\n<tr><td>Team</td><td>$29 per seat</td><td>10</td></tr>\n<tr><td>Scale</td><td>$99 per seat</td><td>50</td></tr>\n</tbody>\n</table>\n</body>\n</html>"
}
```

A successful call answers with `artifactId`, `revisionId`, `revisionNumber` (`1` on the first
publication), `sizeBytes`, `observedSizeBytes` and `sha256`, plus a viewer `url` when your instance sets
a public origin. A `title` is 1 to 200 characters, and one call carries at most 1 MiB of decoded text.
Larger pages use [Upload large files](/docs/developers/large-files/).

## 3. Open and update

Open `<origin>/artifact/<artifactId>` while signed in. To change the Page, call `artifact_write` again
with the same `artifactId` and `expectedRevisionId` set to the last `revisionId`. A `concurrent_commit`
refusal means the Page changed: read it with `artifact_get`, then send your change against the new
revision.

This is for Pages. Start a new Doc or Design with `artifact_generation_start`; see
[Create step by step](/docs/developers/step-by-step/).
