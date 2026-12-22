---
title: Write documentation
description: Where the docs live, which rules apply to each reader, and how to check a page before you open a pull request.
quadrant: how-to
reader: developer
next:
  link: /docs/developers/
  label: Developer overview
---

Product documentation lives only in `apps/web/src/content/docs/docs/`. The rules for readers, page types,
wording and punctuation are in `skills/writing-product-docs/SKILL.md`. Read it before you add or change a
page; it is the single source for those rules.

```text title="Prompt for your agent"
Read skills/writing-product-docs/SKILL.md and follow it to document <change>. Check every claim against the
code, then run the docs checks and tell me what you could not verify.
```

Replace `<change>` with the behavior you changed.

1. Pick the one reader the page is for: user, administrator or developer.
2. Create or edit the page, with `title`, `description`, `quadrant`, `reader` and `next` in the frontmatter.
3. Write site links as absolute paths that end with a slash. If you move a page, add the old address to
   `apps/web/src/redirects.mjs`.
4. Check the page:

   ```sh
   bun run check:docs
   bun test ./test/web-docs.test.ts
   bun run web:verify
   ```

5. Read it at `http://127.0.0.1:4321/docs/` after `bun run web:dev`.

`check:docs` does not catch every banned character or technical wording on a user page, so check those
yourself. Update the page in the same pull request as the behavior it describes.
