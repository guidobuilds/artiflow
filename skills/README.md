# Artiflow agent skills

The canonical skill content lives in this directory and is the **single source of truth** for every
harness integration. Harness-specific adapters (OpenCode plugin, Claude Desktop MCPB, Cursor plugin)
package or copy this content; they never fork it. Those harness copies are generated output
(GUI-1073): do not edit a copy to fix a skill.

## What a skill carries, and what it does not

Two surfaces teach an agent, and each has one job:

- **`howto` on the MCP server is the contract.** Payload shapes, fields, caps, refusal codes, the
  staged upload, the viewer's sandbox and CSP, and the exact anchor kinds live in
  `packages/mcp-server/src/howto-topics.ts` (`HOWTO_TOPICS`, `HOWTO_INSTRUCTIONS`; reply rules in
  `REPLY_CONVENTIONS`). It ships with the server, so every host that serves the tools also serves the
  contract, and it stays correct when the tools change. A refusal names its own guide:
  `packages/mcp-server/src/refusal-guides.ts` holds one `refusal.<code>` guide per code, listed with
  the topics in `HOWTO_LISTING`.
- **A skill is flow and judgement.** Which kind to choose, the steps for each kind, which `howto`
  topic to read before the first write, what to tell the person and what never to say. A skill points
  at a topic — `replies` for what a reply or refusal carries, `refusal.<code>` for one code — instead
  of restating what that topic says, so the same fact is never written twice.

`skills/creating-artifacts/SKILL.md` and `skills/using-artiflow/SKILL.md` follow that split; keep it
when you edit them. The flow they teach is also served as `howto` topic `workflow`, for a host with no
skill installed.

| Skill                                                        | Purpose                                                                                                                                                                                                             |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`creating-artifacts/SKILL.md`](creating-artifacts/SKILL.md) | Working flow: which kind to open (Page, Design, deck, document), the numbered steps per kind, the `howto` topic to read before each first write, and what to tell the person. Load before writing artifact content. |
| [`using-artiflow/SKILL.md`](using-artiflow/SKILL.md)         | Platform capability map: what Artiflow can and cannot do (sharing, links, auth, scopes, library, deletion). Load when deciding how to fulfil a request that involves the platform.                                  |

### Repository-only skill

[`writing-product-docs/SKILL.md`](writing-product-docs/SKILL.md) teaches maintainers how to write
and review the product documentation on the website. It is not packaged into a harness: it edits
`apps/web/src/content/docs/docs/`, not an artifact through MCP.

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

1. Copy the folders verbatim; never edit skill content per harness. Harness
   differences belong in the installer or the plugin manifest.
2. Skills teach behavior only. They never embed an instance URL, credentials,
   or tool-call short-circuits — the MCP server owns the domain logic (L0).
   Instance configuration is harness config, not skill content.

## Keeping content canonical

- Fix skills here, then re-run the per-harness install (copy step) — treat any
  harness-local copy as build output.
- When a tool changes (`artifact_*` surface, limits, errors), fix the `howto` topic in
  `packages/mcp-server/src/howto-topics.ts`; the skill follows only if the flow changed.
- When the flow changes, update `skills/creating-artifacts/SKILL.md` and `howto` topic `workflow`
  together: the four flow rules are asserted to be identical in both.
