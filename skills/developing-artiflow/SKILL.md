---
name: developing-artiflow
description: Decide where a change to Artiflow's own code goes, which layer owns the rule, which contracts it must keep and how to prove it. Use before planning, editing or reviewing code in this repository - an HTTP route, an MCP tool, a use case, a domain rule, a table, a scene or Doc write, generation, a dashboard screen, the viewer, the plugin or the docs.
---

# Developing Artiflow

This is a repository-only skill about judgement: where a change starts, who owns the rule, what must
not break and how to show that it works. It does not repeat the map. Two pages hold that:

- [Modules and boundaries](../../apps/web/src/content/docs/docs/developers/modules.md): every folder, the
  words the code uses and what each package may import.
- [Architecture](../../apps/web/src/content/docs/docs/developers/architecture.md): one write followed
  from the request to the database and back.

Read the row that matches your task, then the file it names, before you search the tree.

## What are you about to touch?

| Task               | Read first                                                         | Start in                                                                                                                                  | Prove it with                                                                                                 |
| ------------------ | ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| HTTP route         | Architecture, "The request path"                                   | `apps/api/src/routes/`, mounted in `apps/api/src/app.ts`                                                                                  | The surface's `test/*-http.test.ts`; `bun run openapi:generate` for v1                                        |
| MCP tool           | Modules, "packages/mcp-server", then `apps/api/src/mcp/backend.ts` | `packages/mcp-server/src/tools/`, one file per surface, composed in `server.ts`; its wording in `packages/mcp-server/src/howto-topics.ts` | `test/mcp-howto.test.ts`, `test/scene-tools.test.ts` or `test/doc-tools.test.ts`; `verify-dashboard`          |
| Use case           | Modules, "apps/api"                                                | `apps/api/src/application/`                                                                                                               | A unit test with fake ports, like `test/scene-use-case.test.ts`                                               |
| Pure rule          | Modules, "packages/domain"                                         | `packages/domain/src/`                                                                                                                    | A unit test with no I/O                                                                                       |
| Table or migration | `apps/api/src/adapters/postgres/db/`                               | The schema there, then `bun run db:generate`                                                                                              | The matching `test/*.integration.ts` against PostgreSQL                                                       |
| Scene write        | "How a write travels", below                                       | `applyOperations` in `apps/api/src/application/documents/service.ts`, shared by people and agents                                         | `test/scene-http.test.ts` for people, `test/scene-use-case.test.ts` and `test/scene-tools.test.ts` for agents |
| Doc write          | `apps/web/src/content/docs/docs/developers/docs-engine.md`         | `apps/api/src/application/doc/`, `apps/api/src/application/documents/`, `apps/api/src/collab/`                                            | `test/doc-tools.test.ts`, `test/docs-sync.test.ts`                                                            |
| Generation         | `apps/web/src/content/docs/docs/developers/docs-engine.md`         | `apps/api/src/application/generation/`                                                                                                    | `test/generation-protocol.test.ts`, `test/generation-sessions.test.ts`                                        |
| Dashboard screen   | `skills/verify-dashboard/features/README.md`                       | The surface folder in `apps/dashboard/src/`, next to the component that mounts it                                                         | `verify-dashboard`, plus a recipe in the feature map for new behavior; `bun run check:effects`                |
| Viewer or share    | `apps/web/src/content/docs/docs/developers/sandbox-engine.md`      | `apps/api/src/viewer/`                                                                                                                    | `test/viewer-*.test.ts`; open a share without a session                                                       |
| Plugin             | `skills/verify-dashboard/features/opencode-plugin.md`              | `packages/plugin-core/src/`, then `plugins/opencode/src/`                                                                                 | `test/opencode-plugin*.test.ts`                                                                               |
| Documentation      | `skills/writing-product-docs/SKILL.md`                             | `apps/web/src/content/docs/docs/`                                                                                                         | `bun run check:docs`, `bun run web:verify`                                                                    |

## Who owns the rule?

Ask these in order and stop at the first yes.

1. Is it only the shape of a request or a reply? `packages/contracts`. It imports nothing but `zod`.
2. Can it be decided from values already in memory? `packages/domain`. It does no I/O.
3. Does it decide using stored rows, a transaction or several steps? `apps/api/src/application/`. It does not
   import a route or know about HTTP status codes.
4. Is it a query, a driver or a file format on disk? `apps/api/src/adapters/`. It does not decide who may
   do what.
5. Does it turn a request into that call and the result into a status? `apps/api/src/routes/`. It
   checks who is asking with the gates in `apps/api/src/http/`, and the operation trusts that check unless it
   takes an owner. A route holds no other rule and no second copy of an operation.
6. Is it the name, the schema or the wording an agent sees? `packages/mcp-server`. It receives its
   operations through ports and never imports the API.
7. Is it what a person sees or does on screen? Its surface folder in `apps/dashboard/src/`. It never
   imports the API.

If two answers fit, the rule is probably two rules. Split it before you write it.

A pure rule can still need a stored value, such as the kind of the artifact. Keep the rule in
`packages/domain` and pass the value in from the operation that read the row. Before you tighten a
validator, check who calls it: `readScene` and `validateDocState` also run when stored content is read, so
a stricter limit there can make an existing artifact unreadable.

## How a write travels

```text
person, canvas   PUT scene or frame HTML -> scene/edit-*.ts             -> documents/service.ts
agent, canvas    scene_apply or v1       -> scene/deliver.ts            -> documents/service.ts
person, Doc      collaboration socket    -> collab/rooms.ts             -> documents/doc-persistence.ts
agent, Doc       document_apply or v1    -> generation/doc-delivery.ts  -> the same room
whole file       artifact_write, upload  -> commit-flow.ts              -> commits.ts
```

What each write publishes is different, and it matters in review:

- A person's save changes the draft. A revision follows only when a freeze is due.
- An agent's plain `scene_apply` publishes a revision in the same call.
- An agent's delivery inside a generation changes the draft and what readers may see, never a revision.
- A whole-file write always creates a revision. This is how a Page or a deck starts.

## Judgement

- **One owner per decision.** If you are about to copy a condition, find its owner and call it. When two
  surfaces must differ, give the owner a parameter and name the difference.
- **A route is not a library.** Move the shared part down a layer instead of importing the route.
  `scripts/boundary-exceptions.json` lists the imports left over; remove entries, never add one.
- **Saving is not publishing.** What a person saves during a generation does not become shareable because
  an agent delivers next to it.
- **A person can always save.** An active agent session never blocks an editor's own write.
- **The same key never applies twice.** Keep the recovery each medium has; canvas and Docs recover
  differently on purpose.
- **The server decides the session.** Never trust a client flag for it.
- **Stored names are contracts.** Do not rename a stored value, URL, tool, refusal code or package export
  to match a folder.
- **Move or change, not both.** A pull request that moves files keeps the behavior exactly as it was.
- **New files go to their concept.** A dashboard file goes in its surface folder, not in the root.

## Prove it

Run the narrow test while you work, then what the change can reach:

| Changed                          | Run                                                                                                                                        |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Any code                         | `bun run typecheck`, `bun run test`, `bun run build` (it also runs the boundary, docs, comment and effect checks), `bun run check:changed` |
| An import between folders        | `bun run check:boundaries`                                                                                                                 |
| A dashboard route                | `bun run check:feature-map`, and `node scripts/run-e2e.mjs`                                                                                        |
| A UI, MCP or plugin behavior     | The recipe in `skills/verify-dashboard/SKILL.md`; reading source is not proof                                                              |
| A query, migration or generation | `bun run test:integration` with the disposable PostgreSQL and object storage                                                               |
| A v1 schema                      | `bun run openapi:generate`, and commit the result                                                                                          |
| A page or a cited path           | `bun run check:docs`                                                                                                                       |

[Test and open a pull request](../../apps/web/src/content/docs/docs/developers/testing.md) explains each
suite. Say what you ran and what you could not run. A skipped suite is not a pass.

## Before you finish

If you created or moved a file that the map, this skill or `AGENTS.md` cites, update the citation in the
same pull request. `bun run check:docs` fails on a path or a `bun run` command that no longer exists; it
cannot tell when a sentence stopped being true, so read the paragraph too.
