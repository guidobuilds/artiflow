---
title: Artiflow
description: Documentation for Artiflow, the self-hosted artifact platform where agents publish Pages, Docs, Designs and Decks that people open, edit, share and control access to.
template: splash
hero:
  tagline: Your agents publish Pages, Docs, Designs and Decks to your own server. People open them, edit them, share them, and keep control of who can read them.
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

Artiflow is a self-hosted library for artifacts that agents write over MCP: a **Page** is a
self-contained HTML file, a **Doc** is a document you can also edit in the browser (structured
Docs v2 or a legacy Markdown draft), and a
**Design** or a **Deck** is a canvas scene. PostgreSQL holds the metadata, private storage (an
S3-compatible bucket or a local directory) holds the bytes, and the dashboard decides who can read
each artifact. Nothing is published to a third-party service.

These docs are split by who is reading. Pick the row that describes you.

| You want to                                | Start with                                         | Then                                                                                                     |
| ------------------------------------------ | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Publish your first artifact                | [Quickstart](/docs/start/quickstart/)              | [Connect an agent](/docs/connect/mcp/)                                                                   |
| Read, edit, comment on and share artifacts | [Use Artiflow](/docs/use/)                         | [How it works](/docs/use/how-it-works/), [Choose an artifact type](/docs/artifacts/)                     |
| Call the HTTP API from a script or CI job  | [Get an API token](/docs/api/authentication/)      | [HTTP API reference](/docs/api/http-api/), [MCP tool reference](/docs/api/mcp-tools/)                    |
| Change Artiflow's code                     | [Development setup](/docs/internals/development/)  | The rest of **Developers, How it works** in the sidebar                                                  |
| Run an instance for your team              | [Prerequisites](/docs/self-hosting/prerequisites/) | [Install Artiflow](/docs/self-hosting/installation/), [Configuration](/docs/self-hosting/configuration/) |

Every page names its type (tutorial, how-to guide, reference or explanation) and its reader under the
title, and ends with the page to read next.
