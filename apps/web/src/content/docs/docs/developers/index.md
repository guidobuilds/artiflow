---
title: Developer overview
description: Choose between the HTTP API and MCP, and find the contract you need.
quadrant: explanation
reader: developer
next:
  link: /docs/developers/http-quickstart/
  label: HTTP quickstart
---

Artiflow has two interfaces for software. Both are served by your own instance and both use OAuth 2.1.
`https://artifacts.example.com` on these pages is a placeholder for your instance origin.

| Interface | Address           | Use it for                                                 |
| --------- | ----------------- | ---------------------------------------------------------- |
| HTTP API  | `<origin>/api/v1` | Scripts, CI jobs and services that send their own requests |
| MCP       | `<origin>/mcp`    | AI agents that discover and call tools                     |

A token for one is not accepted by the other, because each token is bound to one address.

The HTTP API can list artifacts, delete the ones you own and, with the `shares:manage` scope, manage
invitations and public links. No MCP tool lists, searches, shares or deletes. MCP reaches only artifacts
that its user owns.

## Start here

- [HTTP quickstart](/docs/developers/http-quickstart/): get a token and create an artifact.
- [MCP quickstart](/docs/developers/mcp-quickstart/): connect a client and publish a Page.
- [Publish from a script](/docs/developers/publish-from-a-script/): create once, then update.

## Reference

- [Authentication](/docs/developers/authentication/) and [HTTP API reference](/docs/developers/http-api/)
- MCP tools for [artifacts and uploads](/docs/developers/mcp-tools-artifacts/), [Docs](/docs/developers/mcp-tools-docs/), [Designs and Decks](/docs/developers/mcp-tools-designs/) and [comments](/docs/developers/mcp-tools-comments/)
- [Responses, errors and version conflicts](/docs/developers/errors/) and [Limits](/docs/developers/limits/)

To change the code of Artiflow itself, start with [Set up your environment](/docs/developers/set-up/).
