---
name: writing-product-docs
description: Write, edit or review Artiflow's product documentation on the website docs at artiflow.dev/docs. Use when a product change needs documentation, when adding or restructuring a docs page, when deciding whether a topic is for users, administrators or developers, when writing a prompt that readers give to their agent, or when checking that a page is accurate, plain and written for its reader.
---

# Writing Artiflow product documentation

Product documentation lives on the website, and only there. Every page is a file under
`apps/web/src/content/docs/docs/`, rendered by Astro and Starlight at `/docs`. READMEs may summarize
and point to it, but the website page is the one that must stay true.

Write for the person reading, not for the person who built the feature. Decide who that is first,
because it determines what the page may say.

## 1. Choose one role

Every page serves one of three roles.

| Role          | Who they are                                                                                       | What they want                                            |
| ------------- | -------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| User          | Creates artifacts with an agent, then reads, edits, comments and shares. Not technical.            | Get something done in the browser or by asking the agent. |
| Administrator | Manages people and sign-in in the dashboard, or installs and runs the server.                      | Set it up safely, keep it running, fix it when it breaks. |
| Developer     | Connects software to Artiflow through the HTTP API or MCP, or changes the code of Artiflow itself. | Exact contracts, working examples and how the parts fit.  |

The `reader` field in the frontmatter names the role: `user`, `administrator` or `developer`. The allowed
values are in `apps/web/src/page-meta.mjs`.

When a topic matters to two roles, write a page for each and link them. Do not add a technical
section to the end of a User page. For Administrators, keep work done in the dashboard apart from work
that needs access to the server, because different people often do each one.

## 2. Keep each role's page at the right level

### User pages

Assume the reader has a browser, an account and an agent. They have never seen the repository, the
server or a tool call. Describe what they can do and what they will see.

Never put these on a User page, including inside code blocks:

- Tool names, JSON payloads, API routes or scopes.
- `kind` values, node ids, artifact ids, revision ids or hashes.
- Format versions, drafts as a storage concept, migrations or legacy behavior.
- Databases, storage, environment variables, server commands or source file names.
- Internal error codes. Quote the message the person sees on screen instead.

Two exceptions. The page about connecting an agent may show the instance address and the one command
or setting the person has to copy. A limit may appear when a person can run into it, in everyday terms.

Use the names in the dashboard: Page, Doc, Design, Deck, version. Explain a new idea by what it lets
the reader do.

Before:

> A Doc is the document artifact. Its draft is a format 2 tree of typed blocks with `n_` node ids.

After:

> A Doc is a document you and your agent can write together. Edit it in the browser, leave comments,
> suggest changes, and export it when you need a file.

The first version is not wrong. It belongs on a Developer page.

### Administrator pages

Start with the outcome and what the reader must have or decide before starting. Commands, environment
variables and file paths are welcome when the reader has to use them. Source code and internal design
are not. Put a warning before any step that can lose data, lock people out or expose something to the
internet, and say how to recover.

### Developer pages

Be exact and complete: names, types, limits, errors and examples that run. Get an integrator to a
first successful call before the full reference. This is the only role whose pages may name source
files. Technical facts removed from a User page go here, not in the bin.

## 3. Give the page one job

Declare one Diataxis type in the `quadrant` field.

| `quadrant`    | The page                                                      |
| ------------- | ------------------------------------------------------------- |
| `tutorial`    | Takes a beginner along one path to a working result.          |
| `how-to`      | Solves one task and stops.                                    |
| `reference`   | Lists exact facts for someone looking one up.                 |
| `explanation` | Explains why something works as it does and how parts relate. |

Most User pages are how-to guides. Name them after the task in the reader's words, such as "Share with
someone", not after the feature or the component. If a page needs two types, split it.

## 4. Offer a prompt when an agent can do the work

Our readers already have an agent. When it can do a task, or a good part of it, give the reader a
prompt to copy, especially for connecting, installing, configuring, upgrading and troubleshooting.

Put the prompt near the top, before the manual steps, in a `text` block so it has a copy button:

````markdown
```text title="Prompt for your agent"
Create a one-page comparison of our three pricing plans and publish it to Artiflow.
Give me the link when it is ready.
```
````

Around the prompt, say what the agent will do, what the person still has to do (for example, approve
access in the browser) and how they will know it worked. Always keep the manual steps for people who
prefer them or whose agent gets stuck.

Rules for the prompt itself:

- A User prompt is short and sounds like something a person would type. It has no tool names or ids.
- An Administrator prompt tells the agent to inspect the current state first, to keep secrets out of
  its output, to ask before anything destructive or public, and to finish with checks the person can see.
- Mark values to replace with `<angle-brackets>` and explain each one next to the prompt.
- Do not ask for something the agent cannot do. Check the tools and permissions it really has.
- Do not ask the reader to paste a password, token or key into the chat.
- Run the prompt from a clean start before publishing it. If you have not run it, do not publish it.

## 5. Write like a person

Write the way you would explain it to a colleague sitting next to you: direct, calm and specific.

- Start with what the reader gets. Skip openings such as "This page describes".
- Talk to the reader as "you", in the present tense. Use the imperative for steps.
- Prefer full sentences and short paragraphs. Do not chop an explanation into bullets.
- Use the everyday word when there is one. Define a necessary term once, then keep using it.
- Say what happens after a step, so the reader knows it worked.
- Be definite when you have checked. "The link stops working" is better than "the link should stop
  working".
- Cut "simply", "just", "easily", "powerful" and "seamless". No jokes, marketing or exclamation marks.
- Avoid "we" and "our". Describe the product, not the team.
- Read it aloud. Rewrite anything you would not say to someone.

### Punctuation and characters

Use standard keyboard punctuation: hyphens, commas, periods, colons, parentheses and straight quotation
marks. Do not use em dashes, en dashes, typographic quotation marks, Unicode ellipses, decorative
bullets, middle dots, arrows, checkmarks, emojis or decorative separators.

- Write ranges with a hyphen or a word: `1-200 characters`, "from 1 to 200 characters".
- Write menu paths with a greater-than sign: **Settings > Members**.
- When a label in the dashboard ends in an ellipsis, leave it out: write **Share**.
- When a button only shows an icon, name it by its accessible label or describe where it is.

Keep a special character only when code, a command or mathematical notation needs it to be correct.

### Formatting

- Use bold for interface labels the reader has to find, and almost nowhere else.
- Add a heading when it helps someone find a section. A short page may need only one or two.
- Use numbered lists for steps in order, bullets for items that are parallel, and tables to compare or
  look things up. Everything else is prose.
- Use `backticks` for text the reader types or reads literally.
- Use `:::note` for something the reader can skip and `:::caution` for a risk. Do not hide a step in one.
- Write headings in sentence case, with no final punctuation.
- Add a screenshot when it helps the reader find something. Show the real product, remove personal
  data and write alt text that says what it shows.

## 6. Check the facts first

- Read the code that owns the behavior, or try it in the running product. For dashboard behavior, use
  `skills/verify-dashboard/SKILL.md`.
- Copy names, commands and messages exactly, apart from the ellipsis rule above.
- Do not document planned or partial behavior as if it were available.
- When you find a fact in the code, put the file name in the pull request. Put it on the page only
  if the page is for Developers.
- State a fact on one page and link to it from the others. Duplicated numbers go out of date.

## 7. Put the page together

### Location

| Directory     | Role          | Holds                                                             |
| ------------- | ------------- | ----------------------------------------------------------------- |
| `use/`        | User          | Everything a person does in the browser or asks their agent to do |
| `admin/`      | Administrator | Managing people and sign-in, and running the server               |
| `developers/` | Developer     | The HTTP API, MCP, formats, limits, and how to contribute         |

The sidebar is in `apps/web/astro.config.mjs` and lists every page by name. Add each new page to its group. When you move or rename a page, add the old address to `apps/web/src/redirects.mjs` and
update every link to it.

### Frontmatter

```yaml
---
title: Share with someone
description: Invite a person to view, comment on or edit an artifact, and remove their access later.
quadrant: how-to
reader: user
next:
  link: /docs/use/public-link/
  label: Publish a public link
---
```

`title`, `description`, `quadrant`, `reader` and `next` are required. The title is short, unique and in
sentence case. The description is one sentence about the outcome.

### Shape

These are starting points. Leave out any part that has nothing useful to say.

- Tutorial: what you will have at the end, what you need, the steps with their results, what to do next.
- How-to: what this lets you do, the prompt if there is one, the steps, how to tell it worked, common
  problems.
- Reference: what it covers, the facts grouped for lookup, errors, and source files for Developers.
- Explanation: the idea in plain words, how it affects the reader, its limits.

### Links and examples

- Site links are absolute and end with a slash: `/docs/use/share-with-someone/`.
- Link text names the destination. Never use "click here".
- End with one to three useful links, not a list of everything related.
- Give every code block a language. Commands and tool calls must work as written.
- Use `https://artifacts.example.com` for the reader's instance and say once that it is a placeholder.
- Never include real secrets, tokens or personal data.

## 8. Keep words consistent

| Say this on User pages | Meaning                                                 | Developer term    |
| ---------------------- | ------------------------------------------------------- | ----------------- |
| Artifact               | Anything published to Artiflow                          | Artifact          |
| Type                   | Page, Doc, Design or Deck                               | Kind              |
| Version                | A saved state you can return to                         | Revision          |
| Owner                  | The person whose artifact it is                         | Owner             |
| Access                 | Can view, Can comment or Can edit                       | Grant with a role |
| Public link            | A link anyone can open without an account               | Public link       |
| Library                | The list of artifacts you own or that others shared     | Library           |
| Your agent             | Claude Code, OpenCode or another connected AI assistant | MCP client        |
| Your Artiflow address  | The address where you open Artiflow                     | Instance origin   |

Write `Artiflow`, `MCP`, `OAuth` and `PostgreSQL` with that casing. Say "the dashboard", not "the UI".

## 9. Review before you finish

- [ ] The page serves one role and answers one question.
- [ ] A User page contains nothing from the list in section 2. Look inside code blocks too.
- [ ] A person in that role could finish the task without asking what a word means.
- [ ] Every claim was checked in the code or the running product.
- [ ] Every published prompt was run, and the page says what the person still has to do.
- [ ] The text follows the punctuation rules and sounds natural when read aloud.
- [ ] Technical facts removed from a User or Administrator page have a home on a Developer page.
- [ ] Links work and moved pages have redirects.
- [ ] `bun run check:docs` and `bun run web:verify` pass.

`check:docs` finds banned characters, common technical terms on User pages, broken links and missing
frontmatter. It cannot judge tone or catch every technical word, so read the page yourself too.

Some tests also require exact wording on docs pages, for example in `test/docs-contracts.test.ts`. If a
test requires technical wording on a User page, move the fact and its assertion to the Developer page
in the same change. Do not keep the wording to satisfy the test, and do not drop the coverage.

To preview the site, run `bun run web:dev` and open `http://127.0.0.1:4321/docs/`. Follow the page once
as its reader would.

## 10. Keep it true

Update the page in the same pull request as the behavior it describes. When code and docs disagree,
the code wins and the page gets fixed. When people keep asking the same question, answer it on the page
where they got stuck.
