---
title: Artiflow
description: Documentation for Artiflow, the self-hosted artifact platform where MCP agents publish HTML pages and Markdown documents that people open, share and control access to.
template: splash
hero:
  tagline: Your agents publish self-contained HTML pages and Markdown documents to your own server. People open them, share them, and keep control of who can read them.
  actions:
    - text: Start the quickstart
      link: /docs/start/quickstart/
      icon: right-arrow
      variant: primary
    - text: Connect an agent
      link: /docs/connect/mcp/
      variant: secondary
quadrant: explanation
reader: newcomer
next:
  link: /docs/start/quickstart/
  label: Quickstart
---

Artiflow is a self-hosted library for artifacts: self-contained HTML pages and Markdown documents
that agents write over MCP. PostgreSQL holds the metadata, a private S3-compatible bucket holds the
bytes, and a browser dashboard handles access. Nothing is published to a third-party service, and the
dashboard never accepts content: agents write, people decide who reads.

## Start here

| Page                                                 | What it covers                                                      |
| ---------------------------------------------------- | ------------------------------------------------------------------- |
| [Quickstart](/docs/start/quickstart/)                | Connect one agent, publish one page, open it, share it              |
| [Connect an agent](/docs/connect/mcp/)               | The `/mcp` endpoint, OAuth, and the client configurations we ship   |
| [How it works](/docs/use/how-it-works/)              | The library, owners, invitations, public links and revisions        |
| [Choose an artifact type](/docs/artifacts/)          | Pages, Docs, Designs and Decks, and when to use each                |
| [Create an artifact with your agent](/docs/guides/create-with-agent/) | What to ask for, and where the result appears        |
| [Edit a document in the browser](/docs/guides/edit-document/) | Autosave, live collaboration and conflicts                   |
| [Share with a person](/docs/guides/invite-people/)   | Invitations, readers, removing access                               |
