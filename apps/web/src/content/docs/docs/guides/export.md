---
title: Export a document
description: Download the current draft of a Doc as Markdown, a Word document or a PDF from the editor.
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

   | Menu item                 | What you get                  |
   | ------------------------- | ----------------------------- |
   | **Markdown**              | `.md`, the stored source text |
   | **Word document (.docx)** | `.docx`, a Word document      |
   | **PDF**                   | `.pdf`                        |

5. The browser downloads the file. Its name comes from the artifact title, lowercased and reduced to
   letters, digits and single hyphens.

## Verify it worked

- [ ] The download appears in the browser's downloads.
- [ ] The file opens and matches the text in the editor.
- [ ] The file name matches the artifact title, not a revision number.
- [ ] A pending section is absent from the file.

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
