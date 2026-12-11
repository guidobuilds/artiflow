# Agent instructions

## Comments

`bun run check:comments` (`scripts/check-comments.mjs`) is the rule.

## Documentation

Do not create specs, PRDs, or similar planning documents inside the repository — not in `docs/`, `docs/specs/`, or any other folder. Planning and task context live in Linear; product documentation lives on the docs site (`apps/web/src/content/docs`), which `bun run check:docs` keeps consistent with the code.
