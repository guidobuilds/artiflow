---
name: opencode-large-artifacts
description: Choose inline, local-file and progressive writes for Artiflow in OpenCode. Load before sending a large HTML or markdown payload, when a write call would carry very large text, or when updating an existing artifact — it covers progressive creation for new Docs and Designs, artiflow_write versus artiflow_write_file for Pages and decks, path resolution, kind inference, revision updates and viewer links.
---

# Artiflow in OpenCode

Choose the path by kind first, then by payload size.

- A NEW Doc (`kind: "doc"`) or Design (`kind: "canvas"`) never starts
  with `artiflow_write` or `artiflow_write_file`, whatever its size: call
  `artiflow_generation_start` first as soon as the title and kind are known, before
  drafting, researching or waiting for a plan. Read howto topic `progressive`:
  `idempotencyKey` is required, `outline` is omitted while unknown and never sent as `[]`,
  and `artiflow_generation_update` appends reservations later. Deliver ready sections or
  screens with `artiflow_document_apply` or `artiflow_scene_apply` on the same artifact as
  they become ready, and close the last batch.
- A Page (HTML) or a deck is written whole. Inline `artiflow_write` is for small payloads
  that already exist as text.
- For a large Page or deck, use normal file tools to write a local file first, then call
  `artiflow_write_file` with its path, not its contents; tool arguments cannot carry very
  large payloads (model output-token limit). A file write is for HTML and decks, never the
  creation path for a new Doc or Design.
- `.md` and `.markdown` files map to Docs and `artiflow_write_file` refuses them:
  Markdown is only the exchange projection. A new Doc starts with
  `artiflow_generation_start` (`kind: "doc"` by default) and delivers content with
  `artiflow_document_apply` `replace_markdown` or `insert_markdown`. `.html` and `.htm` files
  default to HTML, `.canvas` and `.scene.json` to a Design and `.deck` to a deck; any other
  extension, including `.txt` and `.csv`, defaults to HTML.
- Relative paths resolve against the OpenCode server's working directory; the file must
  exist there and contain valid UTF-8.
- Override `kind` when needed, and supply `title` for a display name.
- Use `artifactId` and `expectedRevisionId` to update an existing artifact; a stale
  pointer refuses instead of overwriting.
- Both write paths use the same instance validation and automatic panel display.
- The plugin opens the link from a successful new-progressive start itself (integrated
  viewer panel in OpenCode Desktop, or the system browser when headless) and never
  delegates opening to the agent; never open an Artiflow link yourself in the plugin.
  Other returned links do not ask you to open them.
- The viewer reuses server-tool OAuth automatically; no extra clicks are needed.
- `artiflow_viewer_url` returns a shareable link to an artifact with no network call.
- If credentials are unavailable or the instance rejects viewer bearer auth, click
  Sign in to Artiflow in the panel.
