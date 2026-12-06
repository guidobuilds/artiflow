---
name: writing-product-docs
description: Write, edit or review Artiflow's product documentation on the website docs at artiflow.dev/docs. Use when a product change needs documentation, when adding or restructuring a docs page, when deciding which section or page type a topic belongs to, or when checking that a page is accurate, scannable and consistent with the rest of the site.
---

# Writing Artiflow product documentation

**Product documentation lives on the website, and only there.** Every product page is a Markdown
file under `apps/web/src/content/docs/docs/`, rendered by Astro + Starlight at `/docs`. Do not write
product documentation in `README.md` (install steps and pointers), in a new wiki, or in an unrelated
repository document. Those pages may summarize behavior for a different audience; the website page
is the one that must stay true.

This skill follows the Diátaxis split (tutorials, how-to guides, reference and explanation) and
the habits that keep docs accurate: classify the page, verify facts at their source, use a template,
write plainly, then run the checks.

## 1. Name the reader and the question

"Users" is not an audience. Every page declares one reader in its frontmatter, from the list in
`apps/web/src/page-meta.mjs`, and answers the single question that reader arrives with.

| `reader`      | Who it is                                                 | Arrives asking                                                 | Starts at                          |
| ------------- | --------------------------------------------------------- | -------------------------------------------------------------- | ---------------------------------- |
| `newcomer`    | Has an instance and an agent, first time with Artiflow    | How do I get from nothing to a shared artifact?                | `/docs/start/quickstart/`          |
| `user`        | Publishes, reads and shares artifacts; not technical      | Who can see this, which kind do I need, how do I do X?         | `/docs/use/`                       |
| `contributor` | Reads and changes the code                                | Which module owns this, and how does a write reach the viewer? | `/docs/internals/`                 |
| `integrator`  | Calls Artiflow over HTTP or MCP from a script or a client | Which route or tool, which scope, which payload?               | `/docs/api/`                       |
| `operator`    | Runs the instance                                         | How do I install, upgrade, back up, recover or administer it?  | `/docs/self-hosting/installation/` |

If a sentence serves none of these readers, it belongs on a different page or nowhere.

## 2. Classify the page before writing a word

Every page declares one Diátaxis quadrant in its `quadrant` frontmatter field.

| `quadrant`    | Reader is…                     | Page job                                              |
| ------------- | ------------------------------ | ----------------------------------------------------- |
| `tutorial`    | Learning, first contact        | One path to a working result, no branches             |
| `how-to`      | Competent, has a specific goal | Recipe that solves one task and stops                 |
| `reference`   | Consulting                     | Exact, complete facts: routes, tools, limits, options |
| `explanation` | Wants understanding            | Why it works this way, how the pieces relate          |

One page, one type. A page that teaches, instructs and specifies at once does all three badly; split
it and link the parts. This classification is also a maintenance decision: reference facts are
derived from code and checked in CI, while tutorials, guides and explanations need a human author.

## 3. Put the page in the right place

The sidebar in `apps/web/astro.config.mjs` follows the reader, not the format. Add no top-level group
that is not listed here.

| Sidebar                               | Directory             | Reader        | Holds                                                                                        |
| ------------------------------------- | --------------------- | ------------- | -------------------------------------------------------------------------------------------- |
| Quickstart                            | `start/`              | `newcomer`    | The one tutorial: connect, publish, open, share                                              |
| Use Artiflow › Overview, How it works | `use/`                | `user`        | The section entry and the mental model: library, owner, guest, link, revisions               |
| Use Artiflow › Artifact types         | `artifacts/`          | `user`        | What each kind is for and what its viewer can do                                             |
| Use Artiflow › Guides                 | `guides/`, `connect/` | `user`        | One task per page: create with an agent, edit, comment, share, revoke, restore               |
| Developers › How it works             | `internals/`          | `contributor` | Modules, boundaries, and the technical flow of each kind                                     |
| Developers › Public API               | `api/`                | `integrator`  | Authentication, the HTTP API, MCP tools, transfers, limits                                   |
| Self-hosting                          | `self-hosting/`       | `operator`    | Install, operate, upgrade, back up, recover, administer, configuration and console reference |

A new file inside an existing directory appears in the sidebar automatically. Give it a
`sidebar.order` that matches the reading order, and renumber neighbors only when the page genuinely
belongs between them. When a page moves or is renamed, add its old URL to `redirects` in
`apps/web/src/redirects.mjs`: published links must keep working.

## 4. Collect facts before prose

- Read the code that owns the behavior. For limits, errors, configuration and tool surfaces, name the
  source file in the page so the next editor knows where the truth lives.
- Open every page you plan to link. Do not link a page that does not exist.
- Copy literal UI labels, error messages, route paths, tool names and environment variables exactly,
  including capitalization and the ellipsis in menu items.
- Quantify with units and exact values (`16 MiB`, `900 seconds`, `1–200 characters`). Do not round a
  cap or a lifetime.
- Decide what the page will not cover. Link to the page that does.
- If behavior is planned or partial, do not present it as shipped. State what exists now, plainly.

The repository rule is absolute: never document functionality the code does not support, and never
describe a roadmap item as current behavior. Write the honest state of the product instead.

## 5. Shape the page

### Frontmatter

```yaml
---
title: Share and publish
description: Invite an existing account, publish a public link, and revoke either one from the Artiflow dashboard.
quadrant: how-to
reader: user
sidebar:
  order: 2
next:
  link: /docs/guides/public-link/
  label: Publish a public link
---
```

- `title`: sentence case, 2–6 words, names the task or the object. Unique across the site.
- `description`: one sentence that states the outcome, ends with a period, and reads well in search
  results. Do not start it with "This page…".
- `quadrant` and `reader`: required, values from `apps/web/src/page-meta.mjs`. The page title shows
  both, so the reader knows at once whether the page is for them.
- `next`: required. The one page the reader should open after this one, as `link` and `label`. It
  replaces the automatic "Next" link in the footer.
- `sidebar.order`: only when position matters. Keep the section's existing numbering meaningful.

### Templates

Use the template that matches the page type. Borrow headings, not filler: a short page with two
sections is better than a full skeleton with empty boxes.

**Tutorial:** the reader finishes with a working result.

```markdown
<One paragraph: what the reader will have at the end, and what they need before starting.>

:::note
<Placeholder origin, account, or version assumption.>
:::

## 1. <Verb-led step>

<What to do, then what the reader should see.>

## Check your work

- [ ] <Observable result>
- [ ] <Observable result>

## Next

- [<The guide that continues from here>](/docs/...)
```

**How-to guide:** the reader already knows the system and has one task.

```markdown
<One paragraph: the task and where it happens.>

## Prerequisites

- <Account, role, setting or prior state the task needs>

## Steps

1. <Action>. <Where it happens.>
2. <Action>. <The expected result.>

## Verify it worked

<The observable signal that confirms success.>

## Troubleshooting

| Symptom | Likely cause | Fix |
| ------- | ------------ | --- |

## Related

- [<Page that owns a fact used above>](/docs/...)
```

**Explanation:** the reader wants the model, not a procedure.

```markdown
<One paragraph: what this is and why it matters.>

## How it works

## What it guarantees

## What it does not do

## Tradeoffs

## Related
```

**Reference:** consulted, not read.

```markdown
<One paragraph: which surface this page covers and the file that owns it.>

## <Surface or group>

| Name | Type | Default | Notes |
| ---- | ---- | ------- | ----- |

## Errors

| Error | When it appears | What to do |
| ----- | --------------- | ---------- |

## Source of truth

- `<path/to/source.ts>`: <what this file owns>
```

## 6. Write sentences that survive skimming

- **Lead with the outcome.** The first sentence says what the reader gets, not what the page is about.
- **Second person, present tense, active voice.** "Artiflow stores the bytes in S3", not "the bytes
  will be stored".
- **Imperative for steps.** "Choose **Share…**", not "the user can choose Share".
- **One instruction per numbered step.** Put the expected result in the same step or the next line.
- **Short paragraphs.** One to four sentences; one idea each.
- **Define a term once, then reuse it.** Do not rotate between "workspace", "organization" and
  "tenant" for the same object.
- **Name the concrete thing.** "The `expectedRevisionId` field", not "the appropriate parameter".
- **State constraints where they apply.** Put a cap on the route, tool or field that enforces it, and
  link the limits page rather than repeating the number everywhere.
- **Say what success looks like.** A step is incomplete until the reader can tell it worked.
- **Name the refusal.** Quote the literal error or response and explain what triggers it.
- **Cut intensifiers.** Delete "simply", "just", "easy", "obviously", "powerful", "seamless".
- **No exclamation marks, jokes or marketing.** The product docs are quiet and factual.
- **Avoid "we" and "our".** Describe the product, not the team.
- **Do not hedge.** "The link stops resolving" is better than "the link should stop working".
- **Avoid "currently"** unless the page also states what changed or what is planned.
- **Spell out an acronym on first use** unless the audience uses it as the primary name (`MCP`,
  `OAuth`).

Wrap prose at about 100 characters, matching the existing pages. Do not hard-wrap inside tables.

## 7. Format for scanning

- One `#` heading comes from `title`. Use `##` for sections and `###` only for real subsections; do
  not skip levels.
- Headings are sentence case, have no terminal punctuation, and are not numbered unless the order is
  the instruction (tutorial steps).
- **Bold** UI labels, buttons, menu paths and the one fact that matters. Keep emphasized text under
  roughly 10% of the page; never bold a whole sentence.
- `Backticks` for code, commands, paths, routes, environment variables, tool names and literal values.
- Use tables for enumerable facts: caps, options, roles, errors, response fields. Write complete
  phrases in cells, not fragments.
- Use a list for parallel items, not for prose chopped into lines. Introduce every list or table with
  a sentence that says what it is.
- Use `:::note` for context the reader can skip and `:::caution` for data loss or security
  consequences. Do not put ordinary steps in an aside.
- Prefer exact labels and paths over screenshots. If a screenshot is necessary, show the real product,
  write alt text that states what it proves, and remove personal data.

## 8. Make examples executable

- Declare the language on every fenced block: `sh`, `json`, `text`, `html`, `yaml`.
- Commands must run as written. Put placeholders in `<angle-brackets>` and explain them immediately
  before or after the block.
- Show the response or the visible result, not only the request. A reader should know how success
  looks without guessing.
- Tool-call examples must be accepted by the tool, including required fields. Use a block title such
  as `json title="artifact_write"` when the payload is the point.
- One complete example beats three fragments. Keep samples free of secrets, tokens and personal data.
- Use `https://artifacts.example.com` for the reader's instance origin, and say once that it is a
  placeholder.

## 9. Link like the site depends on it

- Site links are absolute and end with a slash: `/docs/guides/invite-people/`. Link to a heading with
  `/docs/api/limits/#size-caps`.
- Link to the page that owns a fact instead of copying the fact. Duplicated numbers drift.
- Do not link unpublished pages or pages you have not created yet. The built-site check fails on dead
  routes.
- Link text names the destination: "[Share with a person](/docs/guides/invite-people/)", never "click here".
- End guides and reference pages with 2–4 **Related** or **Next** links, not a link dump.
- External links go to the official source and keep their own titles. Do not cite a blog post when
  the code or an RFC is the authority.

## 10. Keep terms stable

| Term        | Meaning on this site                                                           |
| ----------- | ------------------------------------------------------------------------------ |
| Artifact    | The logical object a user owns, whatever its kind                              |
| Revision    | One immutable version of an artifact's bytes                                   |
| Kind        | The artifact format chosen at creation; the dashboard's type filter maps to it |
| Upload      | A bounded staging session that ends in a commit                                |
| Owner       | The account whose `ownerId` matches the artifact                               |
| Grant       | Access given to a registered account, carrying a role                          |
| Role        | `reader`, `editor` or `commenter`                                              |
| Public link | An unguessable URL that serves an artifact read-only                           |
| Library     | The signed-in dashboard listing at `/library`                                  |
| Viewer      | The page that renders an artifact at `/artifact/<artifactId>`                  |

Use `Artiflow`, `MCP`, `OAuth`, `PostgreSQL` and tool names with their exact casing. Prefer "the
dashboard" over "the UI", and "the docs" only for this site.

## 11. Verify before calling it done

- [ ] Every claim was read from code or observed on a running instance; no route, option, tool or
      limit was invented.
- [ ] The page is one type, sits in the right section, and its `sidebar.order` fits the neighbors.
- [ ] `title`, `description`, `quadrant`, `reader` and `next` exist and follow the rules above.
- [ ] No em dash (`—`) anywhere on the page. Use a comma, a colon or parentheses.
- [ ] Every step has an observable result; destructive actions state what cannot be undone.
- [ ] Links resolve, and no existing page already owns the same fact.
- [ ] No hardcoded count of artifact kinds or MCP tools. Refer to the source file and the current
      checker output instead.
- [ ] `bun run check:docs` passes.
- [ ] `bun run web:verify` passes: Astro check, build, built links and configuration parity.

Preview the rendered page before review:

```sh
bun run web:dev   # http://127.0.0.1:4321/docs/
```

Read it in the sidebar, open the table of contents, and follow the task once as the named reader. If
a step assumes knowledge the page did not provide, add the prerequisite or link to it.

## 12. Keep the page true

- **Docs are part of the change, not a follow-up.** A behavior, limit, tool or configuration change
  updates its page in the same pull request.
- **Reference pages stay derived.** The configuration reference must match
  `apps/api/src/config.ts`; `check-reference.mjs` enforces both directions. Limits and tool surfaces
  name the file that owns them so the next change has an obvious destination.
- **No stale copies.** When two pages state the same fact, keep it on the canonical page and link the
  other one.
- **Split before it sprawls.** When a page stops fitting one type or one task, split it and link the
  parts rather than adding another section.
- **Capture the support question.** Every question a page is likely to generate becomes a
  troubleshooting row, a prerequisite or a note, whichever prevents the question.
- **When code and docs disagree, code wins.** Fix the page in the same change that moves the code, or
  open an issue that names both files.

## Sources

The rules above adapt three guides:

- [Documentation done right: A developer's guide](https://github.blog/developer-skills/documentation-done-right-a-developers-guide/)
  covers clarity, concision, structure, the Diátaxis split, and the 10% emphasis budget.
- [How to write technical documentation](https://buildwithfern.com/post/how-to-write-technical-documentation)
  covers audience mapping, templates, imperative steps, runnable examples, local constraints, CI gates.
- [Writing Better Documentation](https://www.aleksandrhovhannisyan.com/blog/writing-better-documentation/)
  says to document why over what, keep a glossary, answer the recurring questions, and document how to
  document.
