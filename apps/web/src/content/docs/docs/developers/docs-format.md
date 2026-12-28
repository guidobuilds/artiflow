---
title: Docs content format
description: The format 2 tree behind a Doc, its block and inline types, limits, and how Markdown and other formats move content in and out.
quadrant: reference
reader: developer
next:
  link: /docs/developers/scene-format/
  label: Design and Deck scene format
---

A Doc (kind `doc`) stores its draft as a format 2 tree of tabs, typed blocks, attributes and marks.
`packages/domain/src/doc/doc.ts` owns the schema. Markdown is the interchange format, not the stored form.

## Content model

A Doc draft is a tabbed tree of typed blocks with a stable `nodeId` on every node (`n_` plus 32
hex digits): paragraphs, headings 1 to 6, blockquotes, callouts (`info`, `warning`, `error`, `success`,
`note`, `custom`), toggles, bullet and ordered lists, task lists, code blocks, Mermaid diagram blocks,
math blocks, tables with typed columns (`text`, `number`, `checkbox`, `date`, `select`, `formula` and
formula aggregates `sum`, `count`, `avg`, `min`, `max`), image nodes that name an authorized asset by
SHA-256, dividers and inserted indexes. Inline nodes are text with marks (`bold`, `italic`, `underline`,
`strike`, `highlight`, `subscript`, `superscript`, `code`, `link`), `mathInline`, `internalRef`, `date`,
`mention`, `localSelect` and `hardBreak`. Table formulas support `[key]` references, unary `+` and
`-`, binary `+`, `-`, `*`, `/`, parentheses, and `SUM`, `COUNT`, `AVG`, `MIN`, `MAX`, `ROUND` and
`ABS`; Mermaid supports flowchart and sequence diagrams; math accepts the bounded LaTeX subset the
renderer supports. Limits live in `DOC_V2_LIMITS` .

## Mermaid subset

Mermaid blocks render static, escaped SVG for flowcharts and sequence diagrams. A flowchart starts
with `graph` or `flowchart` and an optional direction (`TD`, `TB`, `LR`, `RL`, `BT`). It supports
node labels and shapes (`[...]`, `(...)`, `{...}`, `([...])`, `[[...]]`, `((...))`, `[(...)]` as a
cylinder), `&` node lists, chained arrows, edge labels and directed, undirected, dotted and thick
links (`-->`, `---`, `-.->`, `-.-`, `==>`, `===`). `subgraph` boundaries may be nested and labelled
(`subgraph api` or `subgraph api [Label]`), with their nodes laid out inside and cross-boundary links
drawn between them; bare `subgraph` and `subgraph ""` receive generated identities, malformed or
unclosed brackets are refused while quoted labels may contain inner brackets such as
`subgraph x ["a [b] (c)"]`, and `end` closes a group. Links whose endpoint is a subgraph id are
not supported and are refused as a syntax error instead of creating a duplicate node; colliding
subgraph and node ids are refused. Edges start at the source box boundary, straight edges stay direct
unless they would cross another node, and colliding edges are routed around every node box with a
shared obstacle index and a deterministic per-diagram work budget; when that budget is exhausted,
remaining colliding edges gracefully fall back to straight segments. Edge lines are routed first and
edge labels are painted last with opaque backings; label placement searches collision-free positions
inside the reserved viewBox, clear of the title, node boxes, group labels, other labels and every edge
line including self-loops, within the same total work budget. An inline placement must also sit close
to its own edge and clearly nearer its own edge than every other edge (placements inside the
two-to-ten pixel ambiguity margin or farther than 26 px from their own edge are rejected); LR and RL
layer gaps widen for label width and side padding reserves space for vertical-edge labels. Width and
bounds use one conservative per-character-class text measure for layout, placement, backings, node
labels, legends and endpoints, covering narrow and regular Latin, uppercase and wide W/M glyphs,
digits, narrow punctuation, spaces, at/percent symbols, CJK/Hangul/Kana/fullwidth, Emoji
Presentation characters and FE0F variation-selector sequences, arrows/dashes and a conservative
non-ASCII fallback while preserving Latin layout. Duplicate node display names are compared after
whitespace normalization (trimming and collapsing runs of whitespace) and by the rendered line
signature produced by wrapping, then made collision-safe consistently on visible nodes and in
legend endpoints (appending a visible node suffix and re-resolving names that collide with an
already-generated name or with the same final wrapped lines), so labels such as `Load  Balancer` and
`Load Balancer`, hard-wrapped underscore/space variants or 28-character versus 14-space-14 CJK
strings visibly receive distinct identifiers and matching legend names. Short node ids are used
as suffixes; overlong ids use a bounded prefix plus a unique ordinal suffix, so extremely long
source ids cannot inflate display names or repeated edge endpoint attributes (`data-from` and
`data-to`), while each node's `data-node-id` retains the raw source id. Wrapping measures each
grapheme once with cached rendered-line signatures so very long labels and duplicate-name cascades
stay linear, and keeps a word following an overlong word on the same final wrapped line when it fits. Node display text wraps by grapheme cluster
(keeping FE0F variation selectors with their base and ZWJ emoji sequences intact) without clipping
into multiple lines within a bounded visual line width; node boxes are sized for the widest wrapped
line, grow in height to fit every line, and diamond, circle, stadium and other shaped outlines are
sized so each text line's corners fit the actual sloped or curved boundary at their vertical
position rather than only the bounding box. Long Latin names with visible suffixes and unbroken CJK
words therefore stay unique and matching identifiers remain visible on nodes and in legend endpoints. When no valid inline position fits, or coincident/opposite
edges make ownership ambiguous, the label is kept readable in a bounded keyed legend that grows the
reserved viewBox. Each legend row shows its key, visible endpoints built from the collision-safe
displayed node names, a directed, bidirectional or undirected separator as appropriate
(bidirectional links are not misstated as one-way in the legend), and the full label; rows, endpoint
slots and opaque backings are sized conservatively for the full rendered endpoint and label glyphs
and all names stay escaped. Every
source edge label, including duplicates, remains visible. The viewBox reserves bounds for the title,
group labels, loops, long edge labels, routed paths and the legend so rendered bounds stay inside.
The dashboard preview keeps Mermaid SVGs at native width inside its horizontal scroll area so wide
LR/RL diagrams do not shrink labels at 100%, and the page zoom control can magnify them further.
Flowchart line arrowhead rendering for bidirectional links remains the pre-existing renderer behavior;
the legend direction separator is accurate even where that line arrow is not a two-way marker.
Sequence diagrams support participants, actors, messages and notes, with the documented block depth.

A leading YAML frontmatter block is read as top-level bounded plain data, never executed or
evaluated: a top-level `title` string such as `Mint (Scaled)`, including safely quoted single- or
double-quoted scalars, becomes the visible diagram title, while nested `config.title` entries never
override it. YAML comments outside quotes are ignored, and plain titles such as `R &D` or
`Q1 *draft* plan` keep their indicator characters as escaped literal text; malformed lines, leading
YAML tags, anchors, aliases, block indicators and directives are refused. Labels, titles and group
names are escaped, and scripts, external links and click directives never reach the SVG. Parse
failures keep the original source line and column; the preview error shows only a clear message with
that position and never echoes the source, offending tokens or a source block. Edit mode keeps the
original text without rendering the hidden preview while typing, switching back to diagram view or
from Editing to Viewing renders the latest source, and read-only previews stay current.

## Limits

| Limit                  | Value                                                                                     |
| ---------------------- | ----------------------------------------------------------------------------------------- |
| Document               | 25,000 nodes, depth 32, 4,194,304 bytes, 1,048,576 text bytes                             |
| Tables                 | 64 per document, 500 rows, 32 columns                                                     |
| Formula                | 512 characters, 128 tokens, 32 nested levels                                              |
| Code or Mermaid source | 131,072 bytes; Mermaid 64 subgraphs, 200 nodes or participants, 400 edges, depth 8        |
| Mermaid routing        | 400,000 deterministic work units per diagram; excess edges fall back to straight segments |
| Math source            | 8,192 bytes, 32 nested levels, 512 nodes                                                  |
| Images                 | 256 per document, 2,097,152 bytes each, width 1 to 8,192 pixels                           |

## Markdown projection

Export, `document_read` with `mode: "markdown"`, and `insert_markdown` and `replace_markdown` use the
same Markdown projection. It keeps headings, lists, quotes, links, code, Mermaid and math fences,
inline math, callout and toggle markers, task lists and
`![alt](artiflow-asset://<sha256> "caption")` image references. It reports in `losses` what it cannot
carry: typed or formula columns, column widths, merged cells, image width, alignment and link, dates,
mentions and local selects.

## Export and import

Export renders Markdown, plain text, standalone HTML, Word (`docx`) and PDF for one tab. Pending
placeholders, comments and suggestions are never included.

Import accepts Markdown (`.md`, `.markdown`), plain text (`.txt`), HTML (`.html`, `.htm`, sanitized on
the server) and CSV (`.csv`). A file is at most 1 MiB; a CSV table is at most 500 rows, 32 columns and
4,000 characters per cell, and ragged rows are refused. Markdown with raw HTML is refused, and remote
images are refused with `unresolved_image` unless they use an `artiflow-asset://<sha256>` locator.
DOCX, DOC, PDF, RTF and ODT are refused with `import_format_unsupported` (`deferred: true` on the HTTP
route).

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
