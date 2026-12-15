---
title: Create an artifact with your agent
description: Ask a connected agent to publish a page, document, design or deck and find the result in your library.
quadrant: how-to
reader: user
sidebar:
  order: 1
next:
  link: /docs/guides/edit-document/
  label: Edit a document in the browser
---

Your agent publishes into your Artiflow library. This guide covers the request that produces each
artifact type, how the first sign-in works and where the result appears.

## Prerequisites

- An account on an Artiflow instance, signed in in this browser.
- An agent you can connect to that instance. The connection itself is covered in
  [Connect an agent](/docs/connect/mcp/); this guide does not repeat those steps.
- Something for the agent to publish: text in the conversation, a file it can read, or a description.

## Steps

1. Make sure the agent is connected. If it is not, connect it now as
   [Connect an agent](/docs/connect/mcp/) describes. The library's **Copy agent setup prompt**, or
   **Copy prompt** in the empty state, copies a prompt that names your instance and asks for a first
   page.
2. When the agent asks for permission, approve the sign-in in the browser window it opens. The consent
   screen lists what the agent can do: read and create the artifacts you own. Choose **Approve**.
3. Ask for the artifact in plain words and name the type. Each type is chosen at creation and cannot be
   changed later.

   | Ask for                                                         | You get |
   | --------------------------------------------------------------- | ------- |
   | "Publish a page called Q3 report with a chart of the revenue"   | Page    |
   | "Publish a Markdown doc called Release notes from this outline" | Doc     |
   | "Publish a design called Checkout flow with three artboards"    | Design  |
   | "Publish a deck called Kickoff with five slides"                | Deck    |

4. For Docs and Designs the agent starts the required progressive flow as soon as the title and type
   are known, before drafting or researching: each planned section or screen shows as a placeholder
   and fills in as soon as it is ready, so you watch it arrive in pieces. The plugin opens the link for
   you itself, in the integrated viewer panel in OpenCode Desktop or in the system browser when
   headless, and never delegates opening to the agent; the agent never opens it in the plugin. For an
   MCP client, the agent opens the canonical link once immediately unless the client is known to have
   already opened it automatically; supporting links does not mean the client opens them
   automatically. If the agent has no way to open it or opening fails, it shows you the immediately
   clickable link and keeps working. The agent never waits for the page to load and never reopens the
   link on a retry. Links from updates, writes and other calls do not ask the agent to open them. Pages and decks are
   still written whole, unchanged. The agent
   keeps working while you watch, and when it finishes it answers with a link. The artifact also
   appears in the library within 15 seconds.
5. Open **Library** and find the row under **Owned by me**. The type buttons **Pages**, **Docs**,
   **Designs** and **Decks** narrow the list, and **Last updated** puts the newest first.

## Verify it worked

- [ ] The library shows a row with the title you asked for and the right type.
- [ ] The row reports a version number, a size, and **Today** as the date.
- [ ] **Open** in the row menu shows the artifact.
- [ ] If the connect dialog is open, it reads **It arrived. You'll find it in your library.**

## Troubleshooting

| Symptom                                                       | Likely cause                                                | Fix                                                                            |
| ------------------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Nothing appears after several minutes                         | The agent is not connected, or the sign-in was not approved | Connect the agent, approve the consent screen, then ask again                  |
| The agent reports `401`                                       | The agent lost its token, or the sign-in never finished     | Re-run the client's sign-in and approve the request                            |
| The agent reports `403` while the instance opens in a browser | The instance does not allow the client's host               | Ask the person who runs the instance to allow the host                         |
| The agent reports `too_large`                                 | One write carries more than 1 MiB of text                   | Ask the agent to publish the content with its upload tools instead of one call |
| The artifact is the wrong type                                | The type is fixed when the artifact is created              | Ask for a new artifact of the type you need, then delete the old one           |
| The title reads **Untitled page** or similar                  | The request did not name a title                            | Ask the agent to update the title, or use **Rename** in the viewer for a Page  |

## Related

- [Connect an agent](/docs/connect/mcp/) covers the MCP endpoint and client configuration.
- [Choose an artifact type](/docs/artifacts/) explains what each type is good for.
- [Share with a person](/docs/guides/invite-people/) is the next step after a first publish.
