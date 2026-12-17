---
title: Quickstart
description: Connect one MCP agent to your Artiflow instance, publish a first HTML page, open it in the viewer, and share it with an invited person.
quadrant: tutorial
reader: newcomer
sidebar:
  order: 1
next:
  link: /docs/use/
  label: Use Artiflow
---

In about ten minutes you connect an agent to your own Artiflow instance, publish one HTML page, open
it in the viewer, and share it with another account. You work in the browser and in the agent, and
write no code.

:::note
`https://artifacts.example.com` stands for your instance. Replace it with the origin you open in a
browser. `artiflow.dev` is the documentation site, not an instance, and it has no `/mcp` endpoint.
:::

## Before you start

You need three things:

- The origin of your instance, for example `https://artifacts.example.com`, without a trailing path.
- An account on that instance. Sign in once at `https://artifacts.example.com/library` to confirm it
  works.
- An agent that supports MCP over HTTP, such as Claude Code or OpenCode.

## 1. Connect an agent

Every instance exposes one MCP endpoint: its origin plus `/mcp`.

```text
https://artifacts.example.com/mcp
```

For Claude Code, add the endpoint, then run `/mcp` inside it:

```sh
claude mcp add --transport http artiflow https://artifacts.example.com/mcp
```

For OpenCode, add the same URL to `opencode.json`:

```json
{
  "mcp": {
    "artiflow": { "type": "remote", "url": "https://artifacts.example.com/mcp" }
  }
}
```

The client opens your instance in a browser the first time a tool needs access. The consent page
names your client in a heading such as **Claude Code wants to use your artiflow account**, lists
**Read the artifacts you own** and **Create and update the artifacts you own**, and offers **Deny**
and **Approve**. Choose **Approve**, and the browser returns you to the agent.

You should see `artiflow` connected in the client: in Claude Code, `/mcp` lists it as connected. Other
clients take the same URL; [Connect an agent](/docs/connect/mcp/) has each configuration and what a
refused sign-in means.

![The consent page: Claude Code wants to use your artiflow account, with the signed-in email, the two permissions it asks for, and Deny and Approve.](../../../../assets/docs/consent.png)

## 2. Ask the agent to publish

Send a request that names the artifact and the kind:

> Create one HTML page comparing three pricing tiers, and publish it with artiflow.

The agent calls `artifact_write` with the page in `text`, `kind` set to `html`, and a `title`. Nothing
is stored until that call succeeds. The call looks like this, with the whole page inside the JSON
string:

```json title="artifact_write"
{
  "kind": "html",
  "title": "Pricing comparison",
  "text": "<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n<title>Pricing comparison</title>\n<style>\nbody{font:16px/1.5 system-ui,sans-serif;margin:24px;background:#fbf6ea;color:#16291f}\nh1{font-size:20px;margin:0 0 16px}\ntable{border-collapse:collapse;width:100%;max-width:42rem}\nth,td{border:1px solid #bfae86;padding:8px 10px;text-align:left}\nth{background:#efe3c8}\n</style>\n</head>\n<body>\n<h1>Pricing comparison</h1>\n<table>\n<thead><tr><th>Tier</th><th>Price</th><th>Seats</th></tr></thead>\n<tbody>\n<tr><td>Starter</td><td>$9 per seat</td><td>3</td></tr>\n<tr><td>Team</td><td>$29 per seat</td><td>10</td></tr>\n<tr><td>Scale</td><td>$99 per seat</td><td>50</td></tr>\n</tbody>\n</table>\n</body>\n</html>"
}
```

A successful call answers with `artifactId`, `revisionId`, `revisionNumber` (`1` on the first
publication), `sizeBytes`, `observedSizeBytes` and `sha256`, plus a viewer `url` when your instance
sets a public origin. The agent may show the result inline or only the JSON; either way the artifact
exists. A `title` is 1 to 200 characters, and one call carries at most 1 MiB of decoded text.
Larger pages go through the [staged upload tools](/docs/api/mcp-transfers/).

## 3. Open the page

Open `<origin>/artifact/<artifactId>` while signed in, or choose **Open** in the library. The server
sends you to the viewer at `/view/<artifactId>`. When you are signed out, that address shows the
**Sign in to open this** screen and returns you there after you sign in.

The bar above the page shows the back link, **Pricing comparison**, the status button and `v1` on the
left, with **Comments**, **Share** and **Play** on the right. Click the title to open the page title
menu with **Rename**, **Copy link to this artifact**, **Export**, **Reload**, **Shortcuts** and
**Delete**; **Export** is greyed as **Not available for this type yet** for a Page. **Play** (or `P`)
gives the page the whole window, `F` toggles full screen inside it, and `Esc` leaves full screen first
and then Play; the X **Exit** in the bar leaves Play at once. The arrow on the left returns to the
library; its label is **Back to library**.

The library is at `<origin>/library`. Its heading is **Library**, the sidebar lists **Library**,
**Owned by me** and **Shared with me**, and your page appears as **Pricing comparison** with kind
Page. The row menu (**⋯**) offers **Open**, **Share…** and **Delete…**.

![The Pricing comparison page in the viewer, with the title menu, v1 and the status button on the left, and Comments, Share and Play on the right.](../../../../assets/docs/page-viewer.png)

## 4. Share it with a person

Open the row menu (**⋯**) on the row and choose **Share…**. The dialog is titled **Share “Pricing
comparison”**.

1. Type the address of an existing account in the field labelled **Email**, choose **Can view**,
   **Can comment** or **Can edit** under **Role for the invitation**, and choose **Invite**.
2. The address appears in the people list with the chosen role. Change it with the select labelled
   **Role for their-email**, or choose **Remove** there to take the access away again.

Ask that person to open their library. The artifact is under **Shared with me**, with your email on
the row, and their row menu offers **Open** only. The agent cannot share: access is always set in the
dashboard.

Optionally, choose **Create public link**. The URL is copied and the toast reads **Link copied**, and
it opens without an account. The row reads **Anyone with the link can view**. **Turn off this link**
makes it stop resolving for everyone. The full URL is known only while the window stays open;
**Renew link** in **Link options** replaces it with a new one.

![The Share window for Untitled document with e2e owner as Owner, the invited accounts editor, commenter and reader with their role selects, and the public link row reading Anyone with the link can view.](../../../../assets/docs/share-dialog.png)

## Check your work

- [ ] `/mcp` lists `artiflow` as connected in your client.
- [ ] `artifact_write` answered with an `artifactId` and `revisionNumber` `1`.
- [ ] **Pricing comparison** opens in the viewer at `v1` and appears under **Owned by me**.
- [ ] The invited account finds it under **Shared with me**, or the public URL opens in a private
      window with no session.

## Next

Continue with [Use Artiflow](/docs/use/) for reading, organizing and editing what you publish. For
what an HTML page may run inside the viewer, read [HTML pages](/docs/artifacts/pages/); for every
share option and its effect, read [Share with a person](/docs/guides/invite-people/) and [Publish a public link](/docs/guides/public-link/).
