# Artiflow agent skills

The canonical skill content lives in this directory and is the **single source of truth** for every
harness integration. `bun run skills:build` generates the
copies the OpenCode plugin and the MCP server ship; they never fork it, and no adapter edits a copy to fix a skill.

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

`skills/creating-artifacts/SKILL.md`, `skills/designing-artifacts/SKILL.md` and
`skills/using-artiflow/SKILL.md` follow that split; keep it when you edit them. The flow they teach is
also served as `howto` topic `workflow`, for a host with no skill installed or no support for skills
over MCP.

| Skill                                                          | Purpose                                                                                                                                                                                                                                                                                  |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`creating-artifacts/SKILL.md`](creating-artifacts/SKILL.md)   | Working flow: which kind to open (Page, Design, deck, document), the numbered steps per kind, the `howto` topic to read before each first write, and what to tell the person. Load before writing artifact content.                                                                      |
| [`designing-artifacts/SKILL.md`](designing-artifacts/SKILL.md) | Design flow: Page versus Design, the numbered steps from the first scene to the delivered handoff (artboards, variants, element edits, design system, change requests, publishing, handoff), and the `howto` topic each step reads. Load before creating or changing a Design or a deck. |
| [`using-artiflow/SKILL.md`](using-artiflow/SKILL.md)           | Platform capability map: what Artiflow can and cannot do (sharing, links, auth, scopes, library, deletion). Load when deciding how to fulfil a request that involves the platform.                                                                                                       |

### Repository-only skills

[`developing-artiflow/SKILL.md`](developing-artiflow/SKILL.md) teaches maintainers and their agents
where a change goes: which layer owns a rule, where a write starts and which checks prove the result.
It links the map in `apps/web/src/content/docs/docs/developers/modules.md` instead of repeating it.
`AGENTS.md` asks for it before any code is planned, edited or reviewed.

[`writing-product-docs/SKILL.md`](writing-product-docs/SKILL.md) teaches maintainers how to write
and review the product documentation on the website. It is not packaged into a harness: it edits
`apps/web/src/content/docs/docs/`, not an artifact through MCP.

[`verify-dashboard/SKILL.md`](verify-dashboard/SKILL.md) teaches maintainers and their agents to prove
behavior against the real app: launch it, drive the dashboard through
`scripts/verify-dashboard.mjs`, call the MCP surface with the same CLI, and follow the feature map in
[`verify-dashboard/features/README.md`](verify-dashboard/features/README.md). None of the three is
packaged into a harness: they serve this repository's own code, surfaces and docs.

### Install the development skills in your harness

`bun run skills:dev` (`scripts/dev-skills.mjs`) links every repository-only skill into the harness
directories a checkout can carry: `.claude/skills/`, `.opencode/skills/`, `.pi/skills/` and
`.agents/skills/`. The links point at `skills/<name>` and live in git-ignored directories, so each dev
runs it once per clone, like `bun run hooks`.

```sh
bun run skills:dev                     # every harness
bun run skills:dev --agents claude     # one harness
bun run skills:dev --agents pi,opencode # a comma list
```

`--agents` takes `all`, `claude`, `opencode`, `pi` or `agents` (the shared `.agents/` directory), and
can be repeated. `node scripts/dev-skills.mjs --check` reports missing links and `--remove` deletes
them, both scoped by the same `--agents`. The packaged skills are not linked: a harness gets those
from the plugin's generated copies.

## Harness copies are generated

`bun run skills:build` writes the copy each surface needs from the canonical skill: the OpenCode plugin,
and the MCP server, which serves its copy to every client that supports skills over MCP:

| Harness         | Generated copy                                                                                                                                                            |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OpenCode plugin | `plugins/opencode/skills/creating-artifacts/SKILL.md`, `plugins/opencode/skills/designing-artifacts/SKILL.md`, `plugins/opencode/skills/using-artiflow/SKILL.md`          |
| MCP server      | `packages/mcp-server/skills/creating-artifacts/SKILL.md`, `packages/mcp-server/skills/designing-artifacts/SKILL.md`, `packages/mcp-server/skills/using-artiflow/SKILL.md` |

The MCP server copy keeps the whole text and every tool name. The generator only removes what is not
meant for a reader, the marker comments described below and the harness blocks of the frontmatter, and
turns a link to a sibling skill into its `skill://` address. It owns the whole folder: a file it did not
generate fails `--check` and the next build removes it.
`packages/mcp-server/src/skills.ts` loads the folder when the server starts, and the image ships it
because it lives inside the package.

For the OpenCode plugin, the generator renames the MCP tool surface to the harness's own tool names — `artifact_write` becomes
`artiflow_write` — and drops every passage that only the MCP surface may carry. Canonical text that
only MCP serves is wrapped in a marker block:

```markdown
<!-- harness:mcp-only -->

Text the harness copies never see.
<!-- /harness -->
```

Wrap a whole table row when the row is MCP-only, so the remaining table stays valid. The generator also
prepends a harness note to every copy that names its native tools and states that the plugin opens
created artifacts itself and never delegates opening to the agent, so a copy never tells the agent to
open one in the plugin.

A `howto` topic needs no marker: the plugin serves the same topics natively as `artiflow_howto` and
swaps `HOWTO_LINK_POLICY.mcp` for `HOWTO_LINK_POLICY.plugin` in topic `progressive`, so the plugin
opens the new-progressive start link itself and the agent never opens one there. The link rule is
scoped to a successful new-progressive start; other replies that carry a link do not ask the agent to open it.
`plugins/opencode/skills/opencode-large-artifacts/` is plugin-only and hand-written; the generator
never touches it.

`bun run skills:build --check` exits non-zero when a copy drifted from its canonical skill, or when
canonical text only the MCP surface may carry is left unmarked.

## Installing into a harness

A client that supports skills over MCP gets the three product skills from its Artiflow connection, with
nothing to install. The table is for the others.

Skills are plain `SKILL.md` folders; every harness below discovers them from a
conventional directory. Copy (or symlink) the canonical folders as a unit.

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
   differences belong in the installer or the plugin manifest. The OpenCode
   plugin is the one exception: its copies are generated, so run
   `bun run skills:build` instead of copying.
2. Skills teach behavior only. They never embed an instance URL, credentials,
   or tool-call short-circuits — the MCP server owns the domain logic (L0).
   Instance configuration is harness config, not skill content.

## Keeping content canonical

- Fix skills here, then run `bun run skills:build`. The OpenCode and MCP server copies are build output:
  `bun run skills:build --check` fails until they are regenerated.
- When a tool changes (`artifact_*` surface, limits, errors), fix the `howto` topic in
  `packages/mcp-server/src/howto-topics.ts`; the skill follows only if the flow changed, and the
  OpenCode plugin serves those topics natively as `artiflow_howto`.
- When the flow changes, update `skills/creating-artifacts/SKILL.md` and `howto` topic `workflow`
  together: the five flow rules are asserted to be identical in both.
- When a passage names a tool only the MCP server serves, wrap it in the marker block; leave a
  passage that a `howto` topic owns alone, because both surfaces serve the topics.
- A canonical `description` that names `MCP` or an `artifact_*` tool needs its own `opencode:`
  frontmatter block with a `description`, because the description ships on both surfaces and the
  generator refuses the copy without it.
- Name a tool the plugin also serves under the same name (`scene_outline`, `scene_read`,
  `scene_apply`, `scene_system`) plainly in the canonical skill; the generator renames it to its
  `artiflow_` form in the copy, like every `artifact_*` name.
