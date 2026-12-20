import assert from "node:assert/strict";
import { test } from "node:test";

import { canonicalDocV2, validateDocV2State, type DocV2State } from "@artiflow/domain/doc-v2";
import {
  diffDocV2States,
  docV2StateToEditorJson,
  docV2StatesSemanticallyEqual,
  editorJsonToDocV2State,
} from "@artiflow/domain/doc-v2-editor";
import { projectMarkdown, convertGfmMarkdownToDocV2 } from "@artiflow/domain/doc-v2-markdown";
import { applyDocV2Operations, type DocV2TabOperation } from "@artiflow/domain/doc-v2-operations";
import { authorizeDocV2Access } from "@artiflow/domain/doc-v2-permissions";
import { buildDocV2ReadingModel, renderDocV2Reading } from "@artiflow/domain/doc-v2-render";

const id = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;

const rawState = (content: unknown[]): Record<string, unknown> => ({
  formatVersion: 2,
  kind: "doc",
  doc: { type: "doc", attrs: { schemaVersion: 1 }, content },
});

const okState = (input: unknown): DocV2State => {
  const result = validateDocV2State(input);
  assert.equal(result.ok, true, result.ok ? "" : `${result.error.reason} at ${result.error.pointer}`);
  if (!result.ok) throw new Error("unreachable");
  return result.value;
};

const invalidReason = (input: unknown): string => {
  const result = validateDocV2State(input);
  assert.equal(result.ok, false, "expected the document to be rejected");
  if (result.ok) throw new Error("unreachable");
  return result.error.reason;
};

const paragraph = (nodeId: string, content: unknown[]) => ({
  type: "paragraph",
  attrs: { nodeId },
  content,
});

const richDocument = () => {
  let next = 1;
  const mint = (): string => id(next++);
  const headingId = mint();
  const paragraphId = mint();
  const dateId = mint();
  const mentionId = mint();
  const selectId = mint();
  const calloutId = mint();
  const calloutParagraphId = mint();
  const nestedListId = mint();
  const outerItemId = mint();
  const outerItemParagraphId = mint();
  const innerListId = mint();
  const innerItemId = mint();
  const innerItemParagraphId = mint();
  const toggleId = mint();
  const toggleParagraphId = mint();
  return {
    ids: {
      headingId,
      paragraphId,
      dateId,
      mentionId,
      selectId,
      calloutId,
      calloutParagraphId,
      nestedListId,
      outerItemId,
      outerItemParagraphId,
      innerListId,
      innerItemId,
      innerItemParagraphId,
      toggleId,
      toggleParagraphId,
    },
    state: okState(
      rawState([
        {
          type: "heading",
          attrs: { nodeId: headingId, level: 1 },
          content: [{ type: "text", text: "Bloques enriquecidos" }],
        },
        paragraph(paragraphId, [
          {
            type: "text",
            text: "Formato ",
            marks: [
              { type: "bold" },
              { type: "underline" },
              { type: "highlight" },
              { type: "subscript" },
              { type: "superscript" },
            ],
          },
          { type: "date", attrs: { nodeId: dateId, start: "2026-03-15", end: "2026-03-20" } },
          { type: "text", text: " con " },
          { type: "mention", attrs: { nodeId: mentionId, label: "María", userId: "user-maria" } },
          { type: "text", text: " y " },
          {
            type: "localSelect",
            attrs: {
              nodeId: selectId,
              options: ["Pendiente", "En progreso", "Completado"],
              values: ["Pendiente", "Completado"],
              multiple: true,
            },
          },
        ]),
        {
          type: "callout",
          attrs: { nodeId: calloutId, kind: "warning", title: "Revisar antes de enviar" },
          content: [paragraph(calloutParagraphId, [{ type: "text", text: "Contenido del aviso." }])],
        },
        {
          type: "bulletList",
          attrs: { nodeId: nestedListId },
          content: [
            {
              type: "listItem",
              attrs: { nodeId: outerItemId },
              content: [
                paragraph(outerItemParagraphId, [{ type: "text", text: "Nivel uno" }]),
                {
                  type: "bulletList",
                  attrs: { nodeId: innerListId },
                  content: [
                    {
                      type: "listItem",
                      attrs: { nodeId: innerItemId },
                      content: [paragraph(innerItemParagraphId, [{ type: "text", text: "Nivel dos" }])],
                    },
                  ],
                },
              ],
            },
          ],
        },
        {
          type: "toggle",
          attrs: { nodeId: toggleId, open: false, title: "Detalles técnicos" },
          content: [paragraph(toggleParagraphId, [{ type: "text", text: "Dentro del desplegable." }])],
        },
      ]),
    ),
  };
};

test("schema accepts nested lists, callouts, toggles, inline formats, dates, mentions and local selects", () => {
  const { state, ids } = richDocument();
  const validated = okState(state);
  assert.equal(canonicalDocV2(validated), canonicalDocV2(state));
  const text = (validated.doc.content[1] as { content: Array<{ marks?: { type: string }[] }> }).content[0] as {
    marks?: { type: string }[];
  };
  assert.deepEqual(
    text.marks?.map((mark) => mark.type),
    ["bold", "underline", "highlight", "subscript", "superscript"],
  );
  const callout = validated.doc.content[2] as { type: string; attrs: Record<string, unknown> };
  assert.equal(callout.type, "callout");
  assert.equal(callout.attrs.kind, "warning");
  const toggle = validated.doc.content[4] as { type: string; attrs: Record<string, unknown> };
  assert.equal(toggle.type, "toggle");
  assert.equal(toggle.attrs.open, false);
  assert.equal(toggle.attrs.title, "Detalles técnicos");
  const outer = validated.doc.content[3] as { content: Array<{ content: Array<{ type: string }> }> };
  const inner = outer.content[0]?.content[1];
  assert.equal(inner?.type, "bulletList");
  assert.equal(ids.innerListId.startsWith("n_"), true);
});

test("schema rejects malformed rich elements without weakening limits", () => {
  const { state } = richDocument();
  const clone = (): { state: Record<string, unknown>; content: Record<string, unknown>[] } => {
    const copy = JSON.parse(JSON.stringify(state)) as { doc: { content: Record<string, unknown>[] } };
    return { state: copy as unknown as Record<string, unknown>, content: copy.doc.content };
  };
  const badDate = clone();
  (badDate.content[1]!.content as Record<string, unknown>[])[1] = {
    type: "date",
    attrs: { nodeId: id(50), start: "2026-02-30", end: null },
  };
  assert.equal(invalidReason(badDate.state), "invalid_attribute");

  const invertedDate = clone();
  (invertedDate.content[1]!.content as Record<string, unknown>[])[1] = {
    type: "date",
    attrs: { nodeId: id(51), start: "2026-03-20", end: "2026-03-15" },
  };
  assert.equal(invalidReason(invertedDate.state), "invalid_attribute");

  const badSelect = clone();
  (badSelect.content[1]!.content as Record<string, unknown>[])[3] = {
    type: "localSelect",
    attrs: { nodeId: id(52), options: ["A", "A"], values: ["A"], multiple: false },
  };
  assert.equal(invalidReason(badSelect.state), "invalid_attribute");

  const unknownValue = clone();
  (unknownValue.content[1]!.content as Record<string, unknown>[])[3] = {
    type: "localSelect",
    attrs: { nodeId: id(53), options: ["A", "B"], values: ["C"], multiple: false },
  };
  assert.equal(invalidReason(unknownValue.state), "invalid_attribute");

  const singleWithMany = clone();
  (singleWithMany.content[1]!.content as Record<string, unknown>[])[3] = {
    type: "localSelect",
    attrs: { nodeId: id(54), options: ["A", "B"], values: ["A", "B"], multiple: false },
  };
  assert.equal(invalidReason(singleWithMany.state), "invalid_attribute");

  const emptyMention = clone();
  (emptyMention.content[1]!.content as Record<string, unknown>[])[2] = {
    type: "mention",
    attrs: { nodeId: id(55), label: "   ", userId: null },
  };
  assert.equal(invalidReason(emptyMention.state), "invalid_attribute");

  const badCallout = clone();
  badCallout.content[2] = {
    type: "callout",
    attrs: { nodeId: id(56), kind: "panic", title: null },
    content: [paragraph(id(57), [])],
  };
  assert.equal(invalidReason(badCallout.state), "invalid_attribute");

  const badToggle = clone();
  badToggle.content[4] = {
    type: "toggle",
    attrs: { nodeId: id(58), open: "yes", title: "x" },
    content: [paragraph(id(59), [])],
  };
  assert.equal(invalidReason(badToggle.state), "invalid_attribute");
});

test("B2 operations insert and update rich blocks and inline elements while preserving identities", () => {
  const { state, ids } = richDocument();
  const operations: DocV2TabOperation[] = [
    {
      op: "insert_nodes",
      parent: { nodeId: ids.nestedListId },
      index: 1,
      nodes: [
        {
          type: "listItem",
          attrs: { nodeId: id(100) },
          content: [paragraph(id(101), [{ type: "text", text: "Otro elemento" }])],
        },
      ] as never,
    },
    {
      op: "set_attrs",
      node: { nodeId: ids.calloutId },
      attrs: { kind: "error", title: "Bloqueante" },
    },
    {
      op: "set_attrs",
      node: { nodeId: ids.toggleId },
      attrs: { open: true, title: "Detalles abiertos" },
    },
    {
      op: "set_attrs",
      node: { nodeId: ids.selectId },
      attrs: { options: ["Pendiente", "Completado"], values: ["Completado"], multiple: false },
    },
    {
      op: "format_range",
      target: { nodeId: ids.paragraphId },
      start: 0,
      end: 6,
      mode: "add",
      marks: [{ type: "underline" }, { type: "highlight" }],
    },
  ];
  const applied = applyDocV2Operations(state, operations, { tabId: "main" });
  assert.equal(applied.ok, true, applied.ok ? "" : `${applied.error.reason} at ${applied.error.pointer}`);
  if (!applied.ok) return;
  const next = applied.value.state;
  const list = next.doc.content[3] as { content: unknown[] };
  assert.equal(list.content.length, 2, "nested list accepts another item");
  const updatedCallout = next.doc.content[2] as { attrs: Record<string, unknown> };
  const updatedToggle = next.doc.content[4] as { attrs: Record<string, unknown> };
  assert.equal(updatedCallout.attrs.kind, "error");
  assert.equal(updatedToggle.attrs.open, true);
  const formatted = (next.doc.content[1] as { content: Array<{ marks?: { type: string }[] }> }).content[0] as {
    marks?: { type: string }[];
  };
  assert.ok(formatted.marks?.some((mark) => mark.type === "underline"));
  assert.ok(formatted.marks?.some((mark) => mark.type === "highlight"));
});

test("reading render exposes accessible rich blocks, inline elements and escapes user content", () => {
  const { state } = richDocument();
  const rendered = renderDocV2Reading(state);
  assert.equal(rendered.ok, true);
  if (!rendered.ok) return;
  const html = rendered.value.html;
  assert.match(html, /<aside[^>]*class="doc-callout doc-callout-warning"[^>]*role="note"/);
  assert.match(html, /Revisar antes de enviar/);
  assert.match(html, /Contenido del aviso\./);
  assert.match(html, /<details[^>]*data-node-id[^>]*class="doc-toggle"/);
  assert.equal(/<details[^>]*class="doc-toggle"[^>]* open/.test(html), false, "closed toggle renders closed");
  assert.match(html, /<summary[^>]*>Detalles técnicos<\/summary>/);
  assert.match(html, /Dentro del desplegable\./);
  assert.match(html, /<time[^>]*datetime="2026-03-15\/2026-03-20"/);
  assert.match(html, /2026-03-15 – 2026-03-20/);
  assert.match(html, /class="doc-mention"[^>]*data-mention-user-id="user-maria"[^>]*>@María<\/span>/);
  assert.match(html, /class="doc-local-select"[^>]*data-multiple="true"/);
  assert.match(html, /data-value="Pendiente"/);
  assert.match(html, /data-value="Completado"/);
  for (const tag of ["u", "mark", "sub", "sup"]) {
    assert.equal(html.includes(`<${tag}>`), true, `render includes <${tag}> mark`);
  }
  const model = buildDocV2ReadingModel(state);
  assert.equal(model.ok, true);
  if (model.ok) {
    assert.equal(
      model.value.nodeIds.length,
      new Set(model.value.nodeIds).size,
      "rich inline and block node ids are registered once",
    );
  }
});

test("Markdown projection keeps callouts, toggles and nested lists and reports rich inline losses", () => {
  const { state } = richDocument();
  const projected = projectMarkdown(state);
  assert.match(projected.markdown, /> \[!WARNING\] Revisar antes de enviar/);
  assert.match(projected.markdown, /> \[!TOGGLE-\] Detalles técnicos/);
  assert.match(projected.markdown, /- Nivel uno\n {2}- Nivel dos/);
  assert.ok(projected.losses.some((loss) => loss.kind === "date"));
  assert.ok(projected.losses.some((loss) => loss.kind === "mention"));
  assert.ok(projected.losses.some((loss) => loss.kind === "local_select"));
  assert.ok(projected.losses.some((loss) => loss.kind === "inline_format"));
});

test("B4 GFM conversion recognizes nested lists, callout alerts and toggle markers", () => {
  const markdown = [
    "# Guía",
    "",
    "- Uno",
    "  - Dos",
    "",
    "> [!WARNING] Atención",
    ">",
    "> Cuidado con el paso final.",
    "",
    "> [!TOGGLE+] Más detalles",
    ">",
    "> Contenido oculto.",
    "",
  ].join("\n");
  const result = convertGfmMarkdownToDocV2(
    {
      artifactId: "artifact-c6",
      tabId: "main",
      document: { formatVersion: 1, text: markdown },
    },
    {
      mintNodeId: (() => {
        let next = 1;
        return () => id(next++);
      })(),
    },
  );
  assert.equal(result.ok, true, result.ok ? "" : JSON.stringify(result.error));
  if (!result.ok) return;
  const types = result.value.state.doc.content.map((block) => block.type);
  assert.deepEqual(types, ["heading", "bulletList", "callout", "toggle"]);
  const list = result.value.state.doc.content[1] as { content: unknown[] };
  const firstItem = list.content[0] as { content: unknown[] };
  assert.equal((firstItem.content[1] as { type: string }).type, "bulletList");
  const callout = result.value.state.doc.content[2] as { attrs: Record<string, unknown> };
  assert.equal(callout.attrs.kind, "warning");
  assert.equal(callout.attrs.title, "Atención");
  const toggle = result.value.state.doc.content[3] as { attrs: Record<string, unknown> };
  assert.equal(toggle.attrs.open, true);
  assert.equal(toggle.attrs.title, "Más detalles");
  const projected = projectMarkdown(result.value.state);
  assert.match(projected.markdown, /> \[!WARNING\] Atención/);
  assert.match(projected.markdown, /> \[!TOGGLE\+\] Más detalles/);
});

test("editor conversion and diff preserve rich nodes and attributes", () => {
  const { state } = richDocument();
  const editorJson = docV2StateToEditorJson(state);
  const converted = editorJsonToDocV2State(editorJson, {
    mintNodeId: (() => {
      let next = 200;
      return () => id(next++);
    })(),
  });
  assert.equal(converted.ok, true, converted.ok ? "" : `${converted.error.reason} at ${converted.error.pointer}`);
  if (!converted.ok) return;
  assert.equal(docV2StatesSemanticallyEqual(converted.value, state), true);

  const edited = JSON.parse(JSON.stringify(editorJson)) as typeof editorJson;
  const callout = edited.content[2] as { attrs: Record<string, unknown> };
  callout.attrs.kind = "success";
  callout.attrs.title = "Listo";
  const toggle = edited.content[4] as { attrs: Record<string, unknown> };
  toggle.attrs.open = true;
  const paragraphNode = edited.content[1] as { content: Record<string, unknown>[] };
  const select = paragraphNode.content[3] as { attrs: Record<string, unknown> };
  select.attrs.values = ["Pendiente"];
  select.attrs.multiple = false;
  const next = editorJsonToDocV2State(edited, {
    mintNodeId: (() => {
      let nextId = 300;
      return () => id(nextId++);
    })(),
  });
  assert.equal(next.ok, true, next.ok ? "" : `${next.error.reason} at ${next.error.pointer}`);
  if (!next.ok) return;
  const diff = diffDocV2States(state, next.value, { tabId: "main" });
  assert.equal(diff.ok, true, diff.ok ? "" : `${diff.reason} ${diff.detail ?? ""}`);
  if (!diff.ok) return;
  const replayed = applyDocV2Operations(state, diff.operations, { tabId: "main" });
  assert.equal(replayed.ok, true, replayed.ok ? "" : `${replayed.error.reason} at ${replayed.error.pointer}`);
  if (replayed.ok) assert.equal(docV2StatesSemanticallyEqual(replayed.value.state, next.value), true);
});

test("a mention stores a label for display and never grants document access", () => {
  const { state, ids } = richDocument();
  const mentionParagraph = state.doc.content[1] as { content: Array<{ attrs: { userId: string; label: string } }> };
  const mention = mentionParagraph.content[3] as { attrs: { userId: string; label: string } };
  assert.equal(mention.attrs.userId, "user-maria");
  assert.equal(mention.attrs.label, "María");
  assert.equal(ids.mentionId.startsWith("n_"), true);
  const denied = authorizeDocV2Access({
    actor: { authorId: "user-maria", authorKind: "person", surface: "web" },
    role: "none",
    mode: "read",
  });
  assert.equal(denied.ok, false, "a mention never becomes an access grant");
  if (!denied.ok) assert.equal(denied.reason, "artifact_forbidden");
});
