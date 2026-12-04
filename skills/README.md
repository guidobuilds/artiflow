# Artiflow agent skills

The canonical skill content lives in this directory and is the **single source
of truth** for every harness integration. Harness-specific copies (the OpenCode
plugin today) are generated from it by `bun run skills:build`; they never fork it.

| Skill                                                        | Purpose                                                                                                                                                                                                                       |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`creating-artifacts/SKILL.md`](creating-artifacts/SKILL.md) | Creation procedure: artifact kinds, the viewer sandbox and CSP, the staged upload flow, markdown line editing, comments, revisions, limits, typed errors. Load before writing artifact content or calling `artifact_*` tools. |
| [`using-artiflow/SKILL.md`](using-artiflow/SKILL.md)         | Platform capability map: what Artiflow can and cannot do (sharing, links, auth, scopes). Load when deciding how to fulfil a request that involves the platform.                                                               |

### Repository-only skill

[`writing-product-docs/SKILL.md`](writing-product-docs/SKILL.md) teaches maintainers how to write
and review the product documentation on the website. It is not packaged into a harness: it edits
`apps/web/src/content/docs/docs/`, not an artifact through MCP.

## Harness copies are generated

`bun run skills:build` writes the copy a harness needs from the canonical skill.
Today that is the OpenCode plugin:

| Harness         | Generated copy                                                                                           |
| --------------- | -------------------------------------------------------------------------------------------------------- |
| OpenCode plugin | `plugins/opencode/skills/creating-artifacts/SKILL.md`, `plugins/opencode/skills/using-artiflow/SKILL.md` |

The generator renames the MCP tool surface to the harness's own tool names and
drops every passage that only the MCP surface may carry. Canonical text that
only MCP serves is wrapped in a marker block:

```markdown
<!-- harness:mcp-only -->

Text the harness copies never see.
<!-- /harness -->
```

Wrap a whole table row when the row is MCP-only, so the remaining table stays
valid. `plugins/opencode/skills/opencode-large-artifacts/` is plugin-only and
hand-written; the generator never touches it.

`bun run skills:build --check` exits non-zero when a copy drifted from its
canonical skill, or when canonical text only the MCP surface may carry is left
unmarked.

## Installing into a harness

Skills are plain `SKILL.md` folders; every harness below discovers them from a
conventional directory. Copy (or symlink) the two folders as a unit.

| Harness                     | Install location                                                                                                        | How                                                                                                        |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| **OpenCode**                | `.opencode/skills/` (project) or `~/.config/opencode/skills/` (global); also reads `.claude/` and `.agents/` skill dirs | Copy the folders; skills advertise via description and load on demand. Documented in opencode skills docs. |
| **Pi**                      | `~/.pi/agent/skills/` (user), `.pi/skills/` (project), or `.agents/skills/`                                             | `pi install` from a package/Git URL, or copy the folders. Documented in the pi packages/skills docs.       |
| **OpenWork**                | Inherits OpenCode                                                                                                       | Install as OpenCode (OpenWork manages OpenCode plugins/skills).                                            |
| **Codex CLI**               | Codex skill directories                                                                                                 | Install via `$skill-installer` or copy into the Codex skills folder.                                       |
| **Gemini CLI**              | Via an extension bundling instructions                                                                                  | Package the folders in a `gemini-extension.json` extension (extensions bundle instructions and commands).  |
| **Cursor**                  | Bundled inside an agent plugin (marketplace, 2.5+)                                                                      | Plugin packages carry skills; standalone skill paths are plugin-package territory.                         |
| **Claude Desktop / Cowork** | Cowork plugins bundle skills with connectors (research preview)                                                         | Distribution is plugin packaging. Claude Code uses `~/.claude/skills/`.                                    |

Two rules for every installer:

1. Copy the folders verbatim; never edit skill content per harness. The OpenCode
   plugin is the one exception: its copies are generated, so regenerate them with
   `bun run skills:build` instead of copying.
2. Skills teach behavior only. They never embed an instance URL, credentials,
   or tool-call short-circuits — the MCP server owns the domain logic (L0).
   Instance configuration is harness config, not skill content.

## Keeping content canonical

- Fix skills here, then run `bun run skills:build`. The OpenCode copies are build
  output: `bun run skills:build --check` fails until they are regenerated.
- When a tool changes (`artifact_*` surface, limits, errors), update
  `creating-artifacts` and the matching `howto` topic in the same change;
  `packages/mcp-server/src/server.ts` and
  `packages/mcp-server/src/howto-topics.ts` are the agent-facing contract the
  skills mirror, and the OpenCode plugin serves those topics natively as
  `artiflow_howto`.
