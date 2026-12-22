# Agent instructions

## Comments

`bun run check:comments` (`scripts/check-comments.mjs`) is the rule.

## Documentation

Do not create specs, PRDs, or similar planning documents inside the repository — not in `docs/`, `docs/specs/`, or any other folder. Product documentation lives on the docs site (`apps/web/src/content/docs`), which `bun run check:docs` keeps consistent with the code.

## Developing

Read `skills/developing-artiflow/SKILL.md` before planning, editing or reviewing code. It says where a
change starts, which layer owns each rule and which checks prove it.

## Verifying behavior

Read `skills/verify-dashboard/SKILL.md` before claiming a UI, MCP or plugin change works. It drives
the real dashboard with `scripts/verify-dashboard.mjs`, and its feature map
(`skills/verify-dashboard/features/README.md`) lists the user paths, the MCP surface and the
OpenCode plugin recipes with the accessible names each one uses. A feature the map lists is verified
by driving it, not by reading source.
