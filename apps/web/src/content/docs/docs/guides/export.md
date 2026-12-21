---
title: Export a document
description: Download the current draft of a Doc as Markdown, Word, standalone HTML, readable text or PDF, and import Markdown, TXT, sanitized HTML and CSV into a new Doc.
quadrant: how-to
reader: user
sidebar:
  order: 7
next:
  link: /docs/guides/invite-people/
  label: Share with a person
---

A Doc can leave Artiflow as a file. **Export** downloads the tab you are looking at, exactly as the
draft stands, so you do not have to publish first. This guide also lists the formats accepted on
import, the limits that apply, and worked exchange examples.

## Prerequisites

- A Doc you can read. Export needs read access, not edit access.
- The editor open on the tab you want.

## Export steps

1. Open the Doc from the library. The editor opens on the main tab unless the link you followed
   names another tab.
2. Switch to the tab you want if the Doc has more than one. **Export** works on the current tab only.
3. Open the title menu in the top bar and choose **Export**, then choose a format from the submenu.
4. Choose one format:

   | Menu item                 | What you get                                                                                              |
   | ------------------------- | --------------------------------------------------------------------------------------------------------- |
   | **Markdown**              | `.md`: the legacy draft source, or the Docs projection of the structured tree with its reported losses |
   | **Word document (.docx)** | `.docx`: an editable Word document with headings, lists, native tables, hyperlinks and internal bookmarks |
   | **HTML document (.html)** | `.html`: one self-contained document that opens offline with styles embedded                              |
   | **Plain text (.txt)**     | `.txt`: readable text with tables and link addresses                                                      |
   | **PDF**                   | `.pdf`: the printable render with embedded images                                                         |

5. The browser downloads the file. Its name comes from the artifact title, lowercased and reduced to
   letters, digits and single hyphens.

For a Docs document, the export renders the shared reading model: Mermaid diagrams and math are
rendered locally, table totals are included where the format supports a data row, and authorized
images are embedded in HTML and PDF. Word carries an image's alt text and caption as text. An
unresolved pending block is dropped from every format, and private comments, suggestions, reservation
notes and tabs outside the authorized scope never enter the file. For Markdown export, the projection
keeps headings, lists, quotes, links, code fences, Mermaid fences, math fences, inline math, callout
and toggle markers, task lists and `![alt](artiflow-asset://<sha256> "caption")` image references; it
reports formatting it cannot carry such as typed or formula columns, column widths, merged cells,
image width, alignment and link, dates, mentions and local selects. The `document_read` tool with
`mode: "markdown"` returns the same projection plus its `losses` array.

A legacy Markdown document exports its source text and derived renderings in the same five formats,
without the Docs loss report.

## Import a file

1. In the library choose **New**, then **Import document**.
2. Pick a `.md`, `.txt`, `.html`/`.htm` or `.csv` file. The new Doc opens in the editor.
3. The content is converted as follows:

   | File                          | Conversion                                                                                                                                                                                                                                                                             |
   | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | Markdown (`.md`, `.markdown`) | Headings, lists, links, tables, quotes, code, Mermaid fences, math fences, callout and toggle markers and task lists convert to the structured model; raw HTML is refused and remote images are refused with `unresolved_image` unless they use an `artiflow-asset://<sha256>` locator |
   | Plain text (`.txt`)           | Line breaks and paragraphs stay literal text; markup characters are escaped so the text stays harmless                                                                                                                                                                                 |
   | HTML (`.html`, `.htm`)        | Sanitized on the server into headings, paragraphs, lists, tables, links and code; scripts, styles, frames, event handlers, remote media and unsafe links are dropped, and image alt text stays as text                                                                                 |
   | CSV (`.csv`)                  | A native table with a header row, quoted cells and escaped pipes; ragged rows are refused                                                                                                                                                                                              |

4. Limits are 1 MiB per file, 500 rows, 32 columns and 4,000 characters per cell in a CSV table.
   Importing DOCX, DOC, PDF, RTF or ODT, and restoring a native backup, remain deferred and are
   refused with `import_format_unsupported` (`deferred: true` on the HTTP route).
5. On an instance with `ARTIFLOW_DOC_NEW_DOCS (removed: structured Docs are always on)`, the import is stored as a Docs draft; while
   the flag is off it is stored as a legacy Markdown Doc.

## Exchange examples

The examples below are valid import payloads. The Markdown sample converts to headings, a callout, a
toggle, a table, a task list, a Mermaid diagram and a math block:

````markdown title="exchange-markdown"
# Propuesta de servicios

Resumen con **negrita**, _cursiva_, `codigo` y un [enlace](https://example.com/propuesta).

> [!INFO] Vigencia
>
> La oferta vence el 31 de marzo.

> [!TOGGLE+] Alcance
>
> Incluye soporte y actualizaciones.

## Presupuesto

| Concepto  | Cantidad | Precio |
| --------- | -------: | -----: |
| Licencias |        5 |    100 |
| Soporte   |        2 |    250 |

- [x] Enviado al cliente

```mermaid
flowchart LR
  Cliente-->Portal
```

```math
Total = \sum_{i=1}^{n} cantidad_i \times precio_i
```
````

The CSV sample becomes a two-row table with the header `Concepto`, `Cantidad` and `Precio`:

```csv title="exchange-csv"
Concepto,Cantidad,Precio
Licencias,5,100
Soporte,2,250
```

The HTML sample keeps its heading, paragraph, emphasis and safe link; the script, the event handler
and the remote image are dropped during sanitization, and the image's alt text remains as literal
text:

```html title="exchange-html"
<h1>Resumen</h1>
<p>Oferta con <strong>condiciones</strong> y un <a href="https://example.com/propuesta">enlace</a>.</p>
<script>
  alert(1);
</script>
<img src="https://remote.example/logo.png" alt="Logo" />
<p onclick="alert(2)">El script, el manejador y la imagen remota se descartan.</p>
```

## What reaches a public download

A public delivery keeps downloads off unless the owner enables **Allow downloads**. When enabled, the
**Download** menu offers Markdown, HTML, plain text, Word and PDF for the authorized tabs and the
delivery's live or pinned version. The same projection rules apply: no internal comments, suggestions,
history, pending placeholders or out-of-scope tabs, and images are served only when the delivery
authorizes the tab that references them. A pinned delivery exports its pinned revision; a live
delivery exports the same authorized projection it shows. See
[Publish a public link](/docs/guides/public-link/).

## Verify it worked

- [ ] The download appears in the browser's downloads.
- [ ] The file opens and matches the text in the editor.
- [ ] The file name matches the artifact title, not a revision number.
- [ ] A pending section is absent from the file.
- [ ] Tables are native tables and links are clickable in Word and HTML; the HTML opens offline.
- [ ] Unicode text (accents, CJK, RTL, emoji) survives in every format.
- [ ] Unauthorized tabs and private comments, suggestions, reservations or notes never appear in the file.
- [ ] After importing an example, the new Doc shows its heading, table, callout and toggle as described.

## Troubleshooting

| Symptom                                       | Likely cause                                                        | Fix                                                                                                           |
| --------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| A section is missing from the file            | The section is still a pending placeholder                          | Fill it, then export again                                                                                    |
| **Export** is blocked in the title menu       | You are not in the editor, or the artifact is not a Doc             | Open the Doc from the library; Pages, Designs and Decks show **Not available for this type yet**              |
| The file has the wrong tab's text             | **Export** works on the tab you are on                              | Switch to the right tab and export again                                                                      |
| The download starts but the file is empty     | The Doc has no content in the current tab                           | Write or fill the tab, then export again                                                                      |
| Markdown export has blank formula cells       | Formula columns are computed values, not stored GFM cell text       | Use HTML, Word, PDF or plain text when the computed totals matter; Markdown reports the typed column loss     |
| An import answers `unresolved_image`          | The Markdown file references a remote image                         | Use an `artiflow-asset://<sha256>` locator for an authorized asset, or insert the image in the editor instead |
| An import answers `import_format_unsupported` | The file is DOCX, DOC, PDF, RTF or ODT                              | Convert it to Markdown, TXT, HTML or CSV first; these formats are deferred                                    |
| An HTML import lost a script or image         | Sanitization removes scripts, frames, handlers and remote resources | Recreate the content as text or insert an authorized image after import                                       |

## Related

- [Docs](/docs/artifacts/markdown/) describes the document formats.
- [Docs](/docs/artifacts/markdown/) covers the structured tree and its exchange limits.
- [Use tabs in a document](/docs/guides/tabs/) explains which tab an export carries.
- [Fill a pending section](/docs/guides/pending-sections/) covers the placeholder an export drops.
