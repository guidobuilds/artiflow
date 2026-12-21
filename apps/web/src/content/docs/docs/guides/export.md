---
title: Export a document
description: Download the current draft of a Doc as Markdown, Word, standalone HTML, readable text or PDF, or import Markdown, TXT, sanitized HTML and CSV into a new Doc.
quadrant: how-to
reader: user
sidebar:
  order: 7
next:
  link: /docs/guides/invite-people/
  label: Share with a person
---

A Doc can leave Artiflow as a file. **Export** downloads the tab you are looking at, exactly as the
draft stands, so you do not have to publish first.

## Prerequisites

- A Doc you can read. Export needs read access, not edit access.
- The editor open on the tab you want.

## Steps

1. Open the Doc from the library. The editor opens on the main tab unless the link you followed
   names another tab.
2. Switch to the tab you want if the Doc has more than one. **Export** works on the current tab only.
3. Open the title menu in the top bar and choose **Export**, then choose a format from the submenu.
4. Choose one format:

   | Menu item                 | What you get                                                                 |
   | ------------------------- | ---------------------------------------------------------------------------- |
   | **Markdown**              | `.md`, the stored source text                                                |
   | **Word document (.docx)** | `.docx`, an editable Word document with native tables and links              |
   | **HTML document (.html)** | `.html`, one self-contained document that opens offline with styles embedded |
   | **Plain text (.txt)**     | `.txt`, readable text with tables and link addresses                         |
   | **PDF**                   | `.pdf`                                                                       |

5. The browser downloads the file. Its name comes from the artifact title, lowercased and reduced to
   letters, digits and single hyphens.

## Verify it worked

- [ ] The download appears in the browser's downloads.
- [ ] The file opens and matches the text in the editor.
- [ ] The file name matches the artifact title, not a revision number.
- [ ] A pending section is absent from the file.
- [ ] Tables are native tables and links are clickable in Word and HTML; the HTML opens offline.
- [ ] Unicode text (accents, CJK, RTL, emoji) survives in every format.
- [ ] Unauthorized tabs and private comments, reservations or notes never appear in the file.

## Import a file

1. In the library choose **New**, then **Import document**.
2. Pick a `.md`, `.txt`, `.html`/`.htm` or `.csv` file. The new Doc opens in the editor.
3. Markdown keeps its headings, lists, links and tables; plain text stays literal text; HTML is
   sanitized on the server (scripts, styles, frames, event handlers, remote media and unsafe links
   are dropped); CSV becomes a native table with a header row.
4. Imports are limited to 1 MiB, and a CSV table to 500 rows and 32 columns. Importing DOCX or PDF,
   and restoring a native backup, remain deferred and are refused with a clear message.

## Troubleshooting

| Symptom                                   | Likely cause                                            | Fix                                                                                              |
| ----------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| A section is missing from the file        | The section is still a pending placeholder              | Fill it, then export again                                                                       |
| **Export** is blocked in the title menu   | You are not in the editor, or the artifact is not a Doc | Open the Doc from the library; Pages, Designs and Decks show **Not available for this type yet** |
| The file has the wrong tab's text         | **Export** works on the tab you are on                  | Switch to the right tab and export again                                                         |
| The download starts but the file is empty | The Doc has no content in the current tab               | Write or fill the tab, then export again                                                         |

## Related

- [Docs](/docs/artifacts/markdown/) describes the document editor.
- [Use tabs in a document](/docs/guides/tabs/) explains which tab an export carries.
- [Fill a pending section](/docs/guides/pending-sections/) covers the placeholder an export drops.
