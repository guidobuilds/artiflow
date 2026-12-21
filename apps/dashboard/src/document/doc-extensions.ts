import { Extension, Mark, Node, mergeAttributes, type Editor } from "@tiptap/core";
import { createParagraphNear, newlineInCode, splitBlock } from "@tiptap/pm/commands";
import { liftListItem, sinkListItem, splitListItem } from "@tiptap/pm/schema-list";
import { Plugin } from "@tiptap/pm/state";
import type { Node as ProseMirrorNode, NodeType } from "@tiptap/pm/model";
import { DocTableDataExtension } from "./doc-table-decorations.ts";

import {
  DOC_CALLOUT_KINDS,
  DOC_CALLOUT_LABELS,
  docDateLabel,
  type DocCalloutKind,
} from "@artiflow/domain/doc-rich";
import { DOC_LINK_REL, DOC_LINK_TARGET, docLinkHrefAllowed } from "./doc-link-navigation.ts";
import {
  codeBlockNodeView,
  docSpecializedHighlights,
  mathBlockNodeView,
  mathInlineNodeView,
  mermaidBlockNodeView,
} from "./doc-specialized-ui.ts";
import { docImageNodeView, type DocImageNodeOptions } from "./doc-image-node-view.ts";

const nodeIdAttribute = {
  default: null,
  parseHTML: (element: HTMLElement) => element.getAttribute("data-node-id"),
  renderHTML: (attributes: Record<string, unknown>) =>
    typeof attributes.nodeId === "string" && attributes.nodeId !== "" ? { "data-node-id": attributes.nodeId } : {},
};

const INTERNAL_RENDER_ATTRS = new Set([
  "nodeId",
  "nodeid",
  "titleLink",
  "columns",
  "kind",
  "sha256",
  "alt",
  "caption",
  "width",
  "alignment",
  "link",
  "checked",
  "source",
  "targetNodeId",
  "label",
  "rowSpan",
  "colSpan",
  "kind",
  "title",
  "open",
  "start",
  "end",
  "userId",
  "options",
  "values",
  "multiple",
  "index",
]);

const cleanHTMLAttributes = (
  attributes: Record<string, unknown>,
  node: ProseMirrorNode,
  extra: Record<string, unknown> = {},
): Record<string, unknown> => {
  const cleaned: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(attributes)) {
    if (!INTERNAL_RENDER_ATTRS.has(key)) cleaned[key] = value;
  }
  const nodeId = typeof node.attrs.nodeId === "string" && node.attrs.nodeId !== "" ? node.attrs.nodeId : null;
  return mergeAttributes(cleaned, nodeId === null ? {} : { "data-node-id": nodeId }, extra);
};

const DocDocument = Node.create({
  name: "doc",
  topNode: true,
  content: "block+",
  addAttributes() {
    return { schemaVersion: { default: 1 } };
  },
});

const DocText = Node.create({
  name: "text",
  group: "inline",
});

const textAlignmentExtra = (node: ProseMirrorNode): Record<string, unknown> => {
  const alignment = node.attrs.alignment;
  if (alignment !== "center" && alignment !== "right") return {};
  return { class: `doc-align-${alignment}`, "data-alignment": alignment };
};

const DocParagraph = Node.create({
  name: "paragraph",
  group: "block",
  content: "inline*",
  priority: 1000,
  addAttributes() {
    return { nodeId: nodeIdAttribute, alignment: { default: null } };
  },
  parseHTML() {
    return [{ tag: "p" }];
  },
  renderHTML({ node, HTMLAttributes }) {
    return ["p", cleanHTMLAttributes(HTMLAttributes, node, textAlignmentExtra(node)), 0];
  },
});

const DocHeading = Node.create({
  name: "heading",
  group: "block",
  content: "inline*",
  defining: true,
  priority: 1000,
  addAttributes() {
    return {
      nodeId: nodeIdAttribute,
      level: { default: 1 },
      titleLink: { default: false },
      alignment: { default: null },
    };
  },
  parseHTML() {
    return [{ tag: "h1" }, { tag: "h2" }, { tag: "h3" }, { tag: "h4" }, { tag: "h5" }, { tag: "h6" }];
  },
  renderHTML({ node, HTMLAttributes }) {
    const level = Math.min(6, Math.max(1, Number(node.attrs.level) || 1));
    return [
      `h${level}`,
      cleanHTMLAttributes(HTMLAttributes, node, { "data-level": String(level), ...textAlignmentExtra(node) }),
      0,
    ];
  },
});

const DocBlockquote = Node.create({
  name: "blockquote",
  group: "block",
  content: "block+",
  defining: true,
  addAttributes() {
    return { nodeId: nodeIdAttribute };
  },
  parseHTML() {
    return [{ tag: "blockquote" }];
  },
  renderHTML({ node, HTMLAttributes }) {
    return ["blockquote", cleanHTMLAttributes(HTMLAttributes, node), 0];
  },
});

const DocListItem = Node.create({
  name: "listItem",
  group: "block",
  content: "block+",
  defining: true,
  addAttributes() {
    return { nodeId: nodeIdAttribute };
  },
  parseHTML() {
    return [{ tag: "li" }];
  },
  renderHTML({ node, HTMLAttributes }) {
    return ["li", cleanHTMLAttributes(HTMLAttributes, node), 0];
  },
});

const DocBulletList = Node.create({
  name: "bulletList",
  group: "block",
  content: "listItem+",
  addAttributes() {
    return { nodeId: nodeIdAttribute, index: { default: null } };
  },
  parseHTML() {
    return [{ tag: "ul" }];
  },
  renderHTML({ node, HTMLAttributes }) {
    return ["ul", cleanHTMLAttributes(HTMLAttributes, node), 0];
  },
});

const DocOrderedList = Node.create({
  name: "orderedList",
  group: "block",
  content: "listItem+",
  addAttributes() {
    return { nodeId: nodeIdAttribute, start: { default: 1 } };
  },
  parseHTML() {
    return [{ tag: "ol" }];
  },
  renderHTML({ node, HTMLAttributes }) {
    const start = Number(node.attrs.start);
    return [
      "ol",
      cleanHTMLAttributes(HTMLAttributes, node, {
        start: Number.isInteger(start) && start !== 1 ? String(start) : undefined,
      }),
      0,
    ];
  },
});

const DocTaskItem = Node.create({
  name: "taskItem",
  group: "block",
  content: "block+",
  defining: true,
  priority: 900,
  addAttributes() {
    return { nodeId: nodeIdAttribute, checked: { default: false } };
  },
  parseHTML() {
    return [{ tag: "li[data-type='taskItem']" }];
  },
  renderHTML({ node, HTMLAttributes }) {
    return [
      "li",
      cleanHTMLAttributes(HTMLAttributes, node, {
        "data-type": "taskItem",
        "data-checked": node.attrs.checked === true ? "true" : "false",
        class: "doc-task-item",
      }),
      0,
    ];
  },
  addNodeView() {
    return ({ node, getPos, editor }) => {
      let current = node;
      const li = document.createElement("li");
      li.className = "doc-task-item";
      li.dataset.type = "taskItem";
      const label = document.createElement("label");
      label.contentEditable = "false";
      const input = document.createElement("input");
      input.type = "checkbox";
      const content = document.createElement("div");
      content.className = "doc-task-content";
      li.append(label, content);
      label.append(input);
      const apply = (next: ProseMirrorNode): void => {
        li.dataset.nodeId = typeof next.attrs.nodeId === "string" ? next.attrs.nodeId : "";
        li.dataset.checked = next.attrs.checked === true ? "true" : "false";
        input.checked = next.attrs.checked === true;
        input.disabled = !editor.isEditable;
        input.setAttribute("aria-label", next.attrs.checked === true ? "Mark task as not done" : "Mark task as done");
      };
      input.addEventListener("change", () => {
        if (!editor.isEditable) {
          input.checked = current.attrs.checked === true;
          return;
        }
        const position = typeof getPos === "function" ? getPos() : null;
        if (typeof position !== "number") return;
        editor.view.dispatch(
          editor.state.tr.setNodeMarkup(position, undefined, { ...current.attrs, checked: input.checked }),
        );
      });
      apply(node);
      return {
        dom: li,
        contentDOM: content,
        update(updated) {
          if (updated.type.name !== "taskItem") return false;
          current = updated;
          apply(updated);
          return true;
        },
      };
    };
  },
});

const DocTaskList = Node.create({
  name: "taskList",
  group: "block",
  content: "taskItem+",
  addAttributes() {
    return { nodeId: nodeIdAttribute };
  },
  parseHTML() {
    return [{ tag: "ul[data-type='taskList']" }];
  },
  renderHTML({ node, HTMLAttributes }) {
    return ["ul", cleanHTMLAttributes(HTMLAttributes, node, { "data-type": "taskList" }), 0];
  },
});

const DocCodeBlock = Node.create({
  name: "codeBlock",
  group: "block",
  content: "text*",
  marks: "",
  code: true,
  defining: true,
  addAttributes() {
    return { nodeId: nodeIdAttribute, language: { default: null } };
  },
  parseHTML() {
    return [{ tag: "pre" }];
  },
  renderHTML({ node, HTMLAttributes }) {
    const language = typeof node.attrs.language === "string" ? node.attrs.language : "";
    return ["pre", cleanHTMLAttributes(HTMLAttributes, node, { "data-language": language }), ["code", 0]];
  },
  addNodeView() {
    return codeBlockNodeView;
  },
});

const sourceBlock = (name: "mermaidBlock" | "mathBlock", label: string, blockLabel: string) =>
  Node.create({
    name,
    group: "block",
    atom: true,
    selectable: true,
    addAttributes() {
      return { nodeId: nodeIdAttribute, source: { default: "" } };
    },
    parseHTML() {
      return [{ tag: `div[data-block-type='${name}']` }];
    },
    renderHTML({ node, HTMLAttributes }) {
      const source = typeof node.attrs.source === "string" ? node.attrs.source : "";
      return [
        "div",
        cleanHTMLAttributes(HTMLAttributes, node, {
          "data-block-type": name,
          role: "group",
          "aria-label": label,
          class: "doc-source-block",
        }),
        ["span", { class: "doc-source-label", contenteditable: "false" }, blockLabel],
        ["pre", { class: "doc-source-text" }, source],
      ];
    },
    addNodeView() {
      return name === "mermaidBlock" ? mermaidBlockNodeView : mathBlockNodeView;
    },
  });

const DocMermaidBlock = sourceBlock("mermaidBlock", "Mermaid diagram", "Mermaid");
const DocMathBlock = sourceBlock("mathBlock", "Math block", "Math");

const DocHorizontalRule = Node.create({
  name: "horizontalRule",
  group: "block",
  atom: true,
  selectable: true,
  addAttributes() {
    return { nodeId: nodeIdAttribute };
  },
  renderHTML({ node, HTMLAttributes }) {
    return ["hr", cleanHTMLAttributes(HTMLAttributes, node)];
  },
});

const DocImage = Node.create<DocImageNodeOptions>({
  name: "image",
  group: "block",
  atom: true,
  selectable: true,
  addOptions() {
    return {};
  },
  addAttributes() {
    return {
      nodeId: nodeIdAttribute,
      kind: { default: "asset" },
      sha256: { default: "" },
      alt: { default: "" },
      caption: { default: null },
      width: { default: null },
      alignment: { default: null },
      link: { default: null },
    };
  },
  parseHTML() {
    return [{ tag: "figure[data-node-id]" }];
  },
  renderHTML({ node, HTMLAttributes }) {
    const alt = typeof node.attrs.alt === "string" ? node.attrs.alt : "";
    const caption = typeof node.attrs.caption === "string" ? node.attrs.caption : "";
    const sha256 = typeof node.attrs.sha256 === "string" ? node.attrs.sha256 : "";
    const alignment =
      node.attrs.alignment === "left" || node.attrs.alignment === "center" || node.attrs.alignment === "right"
        ? node.attrs.alignment
        : "left";
    return [
      "figure",
      cleanHTMLAttributes(HTMLAttributes, node, {
        class: "doc-image-node",
        "data-alignment": alignment,
        "aria-label": alt === "" ? "Image asset" : `Image: ${alt}`,
      }),
      ["span", { class: "doc-image-badge", contenteditable: "false" }, `Image · ${sha256.slice(0, 8) || "asset"}`],
      ["span", { class: "doc-image-alt", contenteditable: "false" }, alt || "Sin texto alternativo"],
      ...(caption === "" ? [] : [["figcaption", { contenteditable: "false" }, caption]]),
    ];
  },
  addNodeView() {
    return docImageNodeView({
      ...(this.options.imageSrc === undefined ? {} : { imageSrc: this.options.imageSrc }),
      ...(this.options.onResize === undefined ? {} : { onResize: this.options.onResize }),
    });
  },
});

const tableColumnWidths = (node: ProseMirrorNode): (number | null)[] => {
  const columns = Array.isArray(node.attrs.columns) ? (node.attrs.columns as unknown[]) : [];
  return columns.map((column) => {
    if (typeof column !== "object" || column === null) return null;
    const width = (column as { width?: unknown }).width;
    return typeof width === "number" && Number.isFinite(width) ? width : null;
  });
};

const DocTable = Node.create({
  name: "table",
  group: "block",
  content: "tableRow+",
  isolating: true,
  addAttributes() {
    return { nodeId: nodeIdAttribute, columns: { default: [] } };
  },
  parseHTML() {
    return [{ tag: "table" }];
  },
  renderHTML({ node, HTMLAttributes }) {
    const widths = tableColumnWidths(node);
    const colgroup =
      widths.length === 0
        ? []
        : [["colgroup", ...widths.map((width) => (width === null ? ["col"] : ["col", { style: `width:${width}px` }]))]];
    return ["table", cleanHTMLAttributes(HTMLAttributes, node), ...colgroup, ["tbody", 0]];
  },
});

const DocTableRow = Node.create({
  name: "tableRow",
  content: "(tableHeader | tableCell)+",
  addAttributes() {
    return { nodeId: nodeIdAttribute };
  },
  parseHTML() {
    return [{ tag: "tr" }];
  },
  renderHTML({ node, HTMLAttributes }) {
    return ["tr", cleanHTMLAttributes(HTMLAttributes, node), 0];
  },
});

const numericSpanAttribute = (name: "rowspan" | "colspan") => ({
  default: null,
  parseHTML: (element: HTMLElement) => {
    const raw = element.getAttribute(name);
    if (raw === null) return null;
    const value = Number(raw);
    return Number.isInteger(value) && value > 1 ? value : null;
  },
  renderHTML: () => ({}),
});

const spanAttributes = (node: ProseMirrorNode): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  const rowSpan = Number(node.attrs.rowSpan);
  const colSpan = Number(node.attrs.colSpan);
  if (Number.isInteger(rowSpan) && rowSpan > 1) out.rowspan = String(rowSpan);
  if (Number.isInteger(colSpan) && colSpan > 1) out.colspan = String(colSpan);
  return out;
};

const DocTableCell = Node.create({
  name: "tableCell",
  content: "block+",
  isolating: true,
  addAttributes() {
    return {
      nodeId: nodeIdAttribute,
      rowSpan: numericSpanAttribute("rowspan"),
      colSpan: numericSpanAttribute("colspan"),
    };
  },
  parseHTML() {
    return [{ tag: "td" }];
  },
  renderHTML({ node, HTMLAttributes }) {
    return ["td", cleanHTMLAttributes(HTMLAttributes, node, spanAttributes(node)), 0];
  },
});

const DocTableHeader = Node.create({
  name: "tableHeader",
  content: "block+",
  isolating: true,
  addAttributes() {
    return {
      nodeId: nodeIdAttribute,
      rowSpan: numericSpanAttribute("rowspan"),
      colSpan: numericSpanAttribute("colspan"),
    };
  },
  parseHTML() {
    return [{ tag: "th" }];
  },
  renderHTML({ node, HTMLAttributes }) {
    return ["th", cleanHTMLAttributes(HTMLAttributes, node, { scope: "col", ...spanAttributes(node) }), 0];
  },
});

const DocHardBreak = Node.create({
  name: "hardBreak",
  group: "inline",
  inline: true,
  selectable: false,
  renderHTML() {
    return ["br"];
  },
});

const DocMathInline = Node.create({
  name: "mathInline",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return { nodeId: nodeIdAttribute, source: { default: "" } };
  },
  renderHTML({ node, HTMLAttributes }) {
    const source = typeof node.attrs.source === "string" ? node.attrs.source : "";
    return [
      "span",
      cleanHTMLAttributes(HTMLAttributes, node, {
        class: "doc-math-inline",
        role: "img",
        "aria-label": `Math: ${source}`,
        "data-inline": "math",
      }),
      source || "∅",
    ];
  },
  addNodeView() {
    return mathInlineNodeView;
  },
});

const DocInternalRef = Node.create({
  name: "internalRef",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return {
      nodeId: nodeIdAttribute,
      targetNodeId: { default: "" },
      label: { default: "" },
    };
  },
  renderHTML({ node, HTMLAttributes }) {
    const label = typeof node.attrs.label === "string" && node.attrs.label !== "" ? node.attrs.label : "Referencia";
    return [
      "span",
      cleanHTMLAttributes(HTMLAttributes, node, {
        class: "doc-internal-ref",
        role: "link",
        tabindex: "0",
        "aria-label": `Reference to ${label}`,
        "data-ref-target": typeof node.attrs.targetNodeId === "string" ? node.attrs.targetNodeId : "",
      }),
      `↗ ${label}`,
    ];
  },
});

const richNodeAttrs = (
  editor: Editor,
  getPos: (() => number | undefined | boolean) | undefined,
  current: ProseMirrorNode,
  patch: Record<string, unknown>,
): void => {
  if (!editor.isEditable) return;
  const position = typeof getPos === "function" ? getPos() : null;
  if (typeof position !== "number") return;
  editor.view.dispatch(editor.state.tr.setNodeMarkup(position, undefined, { ...current.attrs, ...patch }));
};

const stopEditingKeys = (...elements: HTMLElement[]): void => {
  for (const element of elements) {
    element.addEventListener("keydown", (event) => event.stopPropagation());
    element.addEventListener("mousedown", (event) => event.stopPropagation());
  }
};

const DocCallout = Node.create({
  name: "callout",
  group: "block",
  content: "block+",
  defining: true,
  addAttributes() {
    return {
      nodeId: nodeIdAttribute,
      kind: { default: "note" },
      title: { default: null },
    };
  },
  parseHTML() {
    return [{ tag: "aside[data-block-type='callout']" }];
  },
  renderHTML({ node, HTMLAttributes }) {
    const kind = typeof node.attrs.kind === "string" ? node.attrs.kind : "note";
    const title = typeof node.attrs.title === "string" && node.attrs.title !== "" ? node.attrs.title : "";
    return [
      "aside",
      cleanHTMLAttributes(HTMLAttributes, node, {
        "data-block-type": "callout",
        "data-callout-kind": kind,
        class: `doc-callout doc-callout-${kind}`,
      }),
      ...(title === "" ? [] : [["p", { class: "doc-callout-title", contenteditable: "false" }, title]]),
      ["div", { class: "doc-callout-body" }, 0],
    ];
  },
  addNodeView() {
    return ({ node, getPos, editor }) => {
      let current = node;
      const aside = document.createElement("aside");
      const header = document.createElement("div");
      header.className = "doc-callout-header";
      header.contentEditable = "false";
      const kindSelect = document.createElement("select");
      kindSelect.setAttribute("aria-label", "Callout type");
      for (const kind of DOC_CALLOUT_KINDS) {
        const option = document.createElement("option");
        option.value = kind;
        option.textContent = DOC_CALLOUT_LABELS[kind as DocCalloutKind];
        kindSelect.append(option);
      }
      const titleInput = document.createElement("input");
      titleInput.setAttribute("aria-label", "Callout title");
      titleInput.placeholder = "Callout title";
      const body = document.createElement("div");
      body.className = "doc-callout-body";
      header.append(kindSelect, titleInput);
      aside.append(header, body);
      stopEditingKeys(kindSelect, titleInput);
      const apply = (next: ProseMirrorNode): void => {
        const kind = typeof next.attrs.kind === "string" ? next.attrs.kind : "note";
        const title = typeof next.attrs.title === "string" ? next.attrs.title : "";
        aside.className = `doc-callout doc-callout-${kind}`;
        aside.dataset.calloutKind = kind;
        if (typeof next.attrs.nodeId === "string") aside.dataset.nodeId = next.attrs.nodeId;
        kindSelect.value = kind;
        kindSelect.disabled = !editor.isEditable;
        if (titleInput.value !== title) titleInput.value = title;
        titleInput.disabled = !editor.isEditable;
      };
      kindSelect.addEventListener("change", () => {
        richNodeAttrs(editor, typeof getPos === "function" ? getPos : undefined, current, { kind: kindSelect.value });
      });
      titleInput.addEventListener("input", () => {
        const trimmed = titleInput.value;
        richNodeAttrs(editor, typeof getPos === "function" ? getPos : undefined, current, {
          title: trimmed === "" ? null : trimmed,
        });
      });
      const syncEditable = (): void => apply(current);
      editor.on("transaction", syncEditable);
      apply(node);
      return {
        dom: aside,
        contentDOM: body,
        update(updated) {
          if (updated.type.name !== "callout") return false;
          current = updated;
          apply(updated);
          return true;
        },
        destroy() {
          editor.off("transaction", syncEditable);
        },
      };
    };
  },
});

const DocToggle = Node.create({
  name: "toggle",
  group: "block",
  content: "block+",
  defining: true,
  addAttributes() {
    return {
      nodeId: nodeIdAttribute,
      open: { default: true },
      title: { default: "Toggle" },
    };
  },
  parseHTML() {
    return [{ tag: "div[data-block-type='toggle']" }];
  },
  renderHTML({ node, HTMLAttributes }) {
    const open = node.attrs.open === true;
    const title = typeof node.attrs.title === "string" && node.attrs.title !== "" ? node.attrs.title : "Toggle";
    return [
      "div",
      cleanHTMLAttributes(HTMLAttributes, node, {
        "data-block-type": "toggle",
        "data-open": open ? "true" : "false",
        class: "doc-toggle",
      }),
      ["summary", { class: "doc-toggle-title", contenteditable: "false" }, title],
      ["div", { class: "doc-toggle-content" }, 0],
    ];
  },
  addNodeView() {
    return ({ node, getPos, editor }) => {
      let current = node;
      const root = document.createElement("div");
      root.className = "doc-toggle";
      const header = document.createElement("div");
      header.className = "doc-toggle-header";
      header.contentEditable = "false";
      const toggleButton = document.createElement("button");
      toggleButton.type = "button";
      toggleButton.setAttribute("aria-label", "Toggle section");
      const titleInput = document.createElement("input");
      titleInput.setAttribute("aria-label", "Toggle title");
      titleInput.placeholder = "Toggle";
      const content = document.createElement("div");
      content.className = "doc-toggle-content";
      header.append(toggleButton, titleInput);
      root.append(header, content);
      stopEditingKeys(toggleButton, titleInput);
      const apply = (next: ProseMirrorNode): void => {
        const open = next.attrs.open === true;
        const title = typeof next.attrs.title === "string" ? next.attrs.title : "Toggle";
        root.dataset.open = open ? "true" : "false";
        if (typeof next.attrs.nodeId === "string") root.dataset.nodeId = next.attrs.nodeId;
        toggleButton.setAttribute("aria-expanded", open ? "true" : "false");
        toggleButton.textContent = open ? "▾" : "▸";
        toggleButton.disabled = !editor.isEditable;
        if (titleInput.value !== title) titleInput.value = title;
        titleInput.disabled = !editor.isEditable;
      };
      toggleButton.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        richNodeAttrs(editor, typeof getPos === "function" ? getPos : undefined, current, {
          open: current.attrs.open !== true,
        });
      });
      titleInput.addEventListener("input", () => {
        richNodeAttrs(editor, typeof getPos === "function" ? getPos : undefined, current, {
          title: titleInput.value === "" ? "Toggle" : titleInput.value,
        });
      });
      const syncEditable = (): void => apply(current);
      editor.on("transaction", syncEditable);
      apply(node);
      return {
        dom: root,
        contentDOM: content,
        update(updated) {
          if (updated.type.name !== "toggle") return false;
          current = updated;
          apply(updated);
          return true;
        },
        destroy() {
          editor.off("transaction", syncEditable);
        },
      };
    };
  },
});

const DocDate = Node.create({
  name: "date",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return {
      nodeId: nodeIdAttribute,
      start: { default: "" },
      end: { default: null },
    };
  },
  parseHTML() {
    return [{ tag: "time[data-inline='date']" }];
  },
  renderHTML({ node, HTMLAttributes }) {
    const start = typeof node.attrs.start === "string" ? node.attrs.start : "";
    const end = typeof node.attrs.end === "string" ? node.attrs.end : null;
    const datetime = end === null ? start : `${start}/${end}`;
    return [
      "time",
      cleanHTMLAttributes(HTMLAttributes, node, {
        "data-inline": "date",
        class: "doc-date",
        datetime,
      }),
      docDateLabel(start, end),
    ];
  },
  addNodeView() {
    return ({ node, getPos, editor }) => {
      let current = node;
      const root = document.createElement("span");
      root.className = "doc-date";
      root.contentEditable = "false";
      const startInput = document.createElement("input");
      startInput.type = "date";
      startInput.setAttribute("aria-label", "Date value");
      const endInput = document.createElement("input");
      endInput.type = "date";
      endInput.setAttribute("aria-label", "Date end");
      stopEditingKeys(startInput, endInput);
      root.append(startInput);
      const apply = (next: ProseMirrorNode): void => {
        const start = typeof next.attrs.start === "string" ? next.attrs.start : "";
        const end = typeof next.attrs.end === "string" ? next.attrs.end : null;
        if (typeof next.attrs.nodeId === "string") root.dataset.nodeId = next.attrs.nodeId;
        if (startInput.value !== start) startInput.value = start;
        startInput.disabled = !editor.isEditable;
        if (end !== null) {
          if (!endInput.isConnected) root.append(endInput);
          if (endInput.value !== end) endInput.value = end;
          endInput.disabled = !editor.isEditable;
        } else if (endInput.isConnected) {
          endInput.remove();
        }
      };
      startInput.addEventListener("change", () => {
        richNodeAttrs(editor, typeof getPos === "function" ? getPos : undefined, current, {
          start: startInput.value,
        });
      });
      endInput.addEventListener("change", () => {
        richNodeAttrs(editor, typeof getPos === "function" ? getPos : undefined, current, {
          end: endInput.value === "" ? null : endInput.value,
        });
      });
      const syncEditable = (): void => apply(current);
      editor.on("transaction", syncEditable);
      apply(node);
      return {
        dom: root,
        update(updated) {
          if (updated.type.name !== "date") return false;
          current = updated;
          apply(updated);
          return true;
        },
        destroy() {
          editor.off("transaction", syncEditable);
        },
      };
    };
  },
});

const DocMention = Node.create({
  name: "mention",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return {
      nodeId: nodeIdAttribute,
      label: { default: "" },
      userId: { default: null },
    };
  },
  parseHTML() {
    return [{ tag: "span[data-inline='mention']" }];
  },
  renderHTML({ node, HTMLAttributes }) {
    const label = typeof node.attrs.label === "string" ? node.attrs.label : "";
    const userId = typeof node.attrs.userId === "string" ? node.attrs.userId : null;
    return [
      "span",
      cleanHTMLAttributes(HTMLAttributes, node, {
        "data-inline": "mention",
        class: "doc-mention",
        ...(userId === null ? {} : { "data-mention-user-id": userId }),
      }),
      `@${label}`,
    ];
  },
  addNodeView() {
    return ({ node, getPos, editor }) => {
      let current = node;
      const root = document.createElement("span");
      root.className = "doc-mention";
      root.contentEditable = "false";
      const prefix = document.createElement("span");
      prefix.textContent = "@";
      const input = document.createElement("input");
      input.setAttribute("aria-label", "Mention name");
      input.size = 8;
      stopEditingKeys(input);
      root.append(prefix, input);
      const apply = (next: ProseMirrorNode): void => {
        const label = typeof next.attrs.label === "string" ? next.attrs.label : "";
        const userId = typeof next.attrs.userId === "string" ? next.attrs.userId : null;
        if (typeof next.attrs.nodeId === "string") root.dataset.nodeId = next.attrs.nodeId;
        if (userId === null) delete root.dataset.mentionUserId;
        else root.dataset.mentionUserId = userId;
        if (input.value !== label) input.value = label;
        input.size = Math.max(6, label.length + 1);
        input.disabled = !editor.isEditable;
      };
      input.addEventListener("input", () => {
        richNodeAttrs(editor, typeof getPos === "function" ? getPos : undefined, current, {
          label: input.value,
        });
      });
      const syncEditable = (): void => apply(current);
      editor.on("transaction", syncEditable);
      apply(node);
      return {
        dom: root,
        update(updated) {
          if (updated.type.name !== "mention") return false;
          current = updated;
          apply(updated);
          return true;
        },
        destroy() {
          editor.off("transaction", syncEditable);
        },
      };
    };
  },
});

const DocLocalSelect = Node.create({
  name: "localSelect",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return {
      nodeId: nodeIdAttribute,
      options: { default: [] },
      values: { default: [] },
      multiple: { default: false },
    };
  },
  parseHTML() {
    return [{ tag: "span[data-inline='local-select']" }];
  },
  renderHTML({ node, HTMLAttributes }) {
    const options = Array.isArray(node.attrs.options) ? (node.attrs.options as string[]) : [];
    const values = Array.isArray(node.attrs.values) ? (node.attrs.values as string[]) : [];
    const multiple = node.attrs.multiple === true;
    const text = values.length === 0 ? "No selection" : values.join(", ");
    return [
      "span",
      cleanHTMLAttributes(HTMLAttributes, node, {
        "data-inline": "local-select",
        "data-multiple": multiple ? "true" : "false",
        "data-options": options.join(","),
        class: "doc-local-select",
      }),
      text,
    ];
  },
  addNodeView() {
    return ({ node, getPos, editor }) => {
      let current = node;
      const root = document.createElement("span");
      root.className = "doc-local-select";
      root.contentEditable = "false";
      const select = document.createElement("select");
      select.setAttribute("aria-label", "Local selection");
      stopEditingKeys(select);
      root.append(select);
      const apply = (next: ProseMirrorNode): void => {
        const options = Array.isArray(next.attrs.options) ? (next.attrs.options as string[]) : [];
        const values = Array.isArray(next.attrs.values) ? (next.attrs.values as string[]) : [];
        const multiple = next.attrs.multiple === true;
        if (typeof next.attrs.nodeId === "string") root.dataset.nodeId = next.attrs.nodeId;
        root.dataset.multiple = multiple ? "true" : "false";
        root.dataset.options = options.join(",");
        select.multiple = multiple;
        const signature = `${multiple}:${options.join("\u0001")}`;
        if (select.dataset.signature !== signature) {
          select.replaceChildren();
          if (!multiple) {
            const empty = document.createElement("option");
            empty.value = "";
            empty.textContent = "Select…";
            select.append(empty);
          }
          for (const option of options) {
            const item = document.createElement("option");
            item.value = option;
            item.textContent = option;
            select.append(item);
          }
          select.dataset.signature = signature;
        }
        for (const item of Array.from(select.options)) {
          item.selected = values.includes(item.value);
        }
        select.disabled = !editor.isEditable;
      };
      select.addEventListener("change", () => {
        const selected = Array.from(select.selectedOptions)
          .map((option) => option.value)
          .filter((value) => value !== "");
        richNodeAttrs(editor, typeof getPos === "function" ? getPos : undefined, current, { values: selected });
      });
      const syncEditable = (): void => apply(current);
      editor.on("transaction", syncEditable);
      apply(node);
      return {
        dom: root,
        update(updated) {
          if (updated.type.name !== "localSelect") return false;
          current = updated;
          apply(updated);
          return true;
        },
        destroy() {
          editor.off("transaction", syncEditable);
        },
      };
    };
  },
});

const simpleMark = (
  name: "bold" | "italic" | "underline" | "strike" | "highlight" | "subscript" | "superscript" | "code",
  tag: string,
  shortcut: string,
) =>
  Mark.create({
    name,
    parseHTML() {
      return [{ tag }];
    },
    renderHTML() {
      return [tag, 0];
    },
    addKeyboardShortcuts() {
      return {
        [shortcut]: () => this.editor.commands.toggleMark(this.name),
      };
    },
  });

const DocBold = simpleMark("bold", "strong", "Mod-b");
const DocItalic = simpleMark("italic", "em", "Mod-i");
const DocUnderline = simpleMark("underline", "u", "Mod-u");
const DocStrike = simpleMark("strike", "s", "Mod-Shift-s");
const DocHighlight = simpleMark("highlight", "mark", "Mod-Shift-h");
const DocSubscript = simpleMark("subscript", "sub", "Mod-Alt-s");
const DocSuperscript = simpleMark("superscript", "sup", "Mod-Alt-x");
const DocCode = simpleMark("code", "code", "Mod-e");

const DocLink = Mark.create({
  name: "link",
  inclusive: false,
  addAttributes() {
    return {
      href: { default: null, parseHTML: (element: HTMLElement) => element.getAttribute("href") },
      title: { default: null, parseHTML: (element: HTMLElement) => element.getAttribute("title") },
    };
  },
  parseHTML() {
    return [
      {
        tag: "a[href]",
        getAttrs: (element) => {
          const href = element instanceof HTMLElement ? element.getAttribute("href") : null;
          return href !== null && docLinkHrefAllowed(href) ? null : false;
        },
      },
    ];
  },
  renderHTML({ HTMLAttributes }) {
    const href = typeof HTMLAttributes.href === "string" ? HTMLAttributes.href : null;
    if (href === null || !docLinkHrefAllowed(href)) {
      return ["span", mergeAttributes(HTMLAttributes, { href: undefined }), 0];
    }
    return ["a", mergeAttributes(HTMLAttributes, { target: DOC_LINK_TARGET, rel: DOC_LINK_REL }), 0];
  },
});

const inListItem = (editor: Editor, names: readonly string[]) => {
  const { $from } = editor.state.selection;
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    const node = $from.node(depth);
    if (names.includes(node.type.name)) return node;
  }
  return null;
};

const selectionTouchesIndex = (view: { doc: ProseMirrorNode; selection: { from: number; to: number } }): boolean => {
  let inside = false;
  view.doc.forEach((node, offset) => {
    if (inside) return;
    if (node.type.name !== "bulletList" || node.attrs.index === null || node.attrs.index === undefined) return;
    if (view.selection.from >= offset && view.selection.to <= offset + node.nodeSize) inside = true;
  });
  return inside;
};

const inIndexList = (editor: Editor): boolean => selectionTouchesIndex(editor.state);

const indexBlocksOf = (doc: ProseMirrorNode): Map<string, ProseMirrorNode> => {
  const blocks = new Map<string, ProseMirrorNode>();
  doc.forEach((node) => {
    if (node.type.name !== "bulletList" || node.attrs.index === null || node.attrs.index === undefined) return;
    const id = typeof node.attrs.nodeId === "string" ? node.attrs.nodeId : "";
    if (id !== "") blocks.set(id, node);
  });
  return blocks;
};

export const DocIndexLock = Extension.create<{ onEditBlocked?: () => void }>({
  name: "docIndexLock",
  addOptions() {
    return {};
  },
  addProseMirrorPlugins() {
    const blocked = (): false => {
      this.options.onEditBlocked?.();
      return false;
    };
    return [
      new Plugin({
        filterTransaction: (transaction, state) => {
          if (!transaction.docChanged) return true;
          if (transaction.getMeta("docSyncPatch") === true || transaction.getMeta("preventUpdate") === true) {
            return true;
          }
          if (selectionTouchesIndex(state) || selectionTouchesIndex(transaction)) return blocked();
          const before = indexBlocksOf(state.doc);
          if (before.size === 0) return true;
          const after = indexBlocksOf(transaction.doc);
          for (const [id, node] of before) {
            const next = after.get(id);
            if (next === undefined || !node.content.eq(next.content)) return blocked();
          }
          return true;
        },
      }),
    ];
  },
});

const runListCommand = (
  editor: Editor,
  run: (itemType: NodeType, state: Editor["state"], dispatch?: Editor["view"]["dispatch"]) => boolean,
): boolean => {
  const item = inListItem(editor, ["listItem", "taskItem"]);
  if (item === null) return false;
  return run(item.type, editor.state, editor.view.dispatch);
};

type HistoryOptions = { undo: () => void; redo: () => void };

export const DocHistory = Extension.create<HistoryOptions>({
  name: "docHistory",
  priority: 1100,
  addOptions() {
    return { undo: () => {}, redo: () => {} };
  },
  addKeyboardShortcuts() {
    return {
      "Mod-z": () => {
        this.options.undo();
        return true;
      },
      "Mod-Shift-z": () => {
        this.options.redo();
        return true;
      },
      "Mod-y": () => {
        this.options.redo();
        return true;
      },
    };
  },
});

type FormatOptions = { link: () => void };

export const DocFormatting = Extension.create<FormatOptions>({
  name: "docFormatting",
  priority: 1050,
  addOptions() {
    return { link: () => {} };
  },
  addKeyboardShortcuts() {
    return {
      "Mod-k": () => {
        if (!this.editor.isEditable) return false;
        this.options.link();
        return true;
      },
      "Mod-Alt-0": () => this.editor.commands.setNode("paragraph"),
      "Mod-Alt-1": () => this.editor.commands.setNode("heading", { level: 1 }),
      "Mod-Alt-2": () => this.editor.commands.setNode("heading", { level: 2 }),
      "Mod-Alt-3": () => this.editor.commands.setNode("heading", { level: 3 }),
      "Mod-Alt-4": () => this.editor.commands.setNode("heading", { level: 4 }),
      "Mod-Alt-5": () => this.editor.commands.setNode("heading", { level: 5 }),
      "Mod-Alt-6": () => this.editor.commands.setNode("heading", { level: 6 }),
    };
  },
});

export const DocKeymap = Extension.create({
  name: "docKeymap",
  priority: 1000,
  addKeyboardShortcuts() {
    return {
      Enter: () => {
        const editor = this.editor;
        if (!editor.isEditable) return false;
        if (inIndexList(editor)) return true;
        if (editor.isActive("codeBlock")) return newlineInCode(editor.state, editor.view.dispatch);
        const item = inListItem(editor, ["listItem", "taskItem"]);
        if (item !== null) {
          const isEmpty =
            item.childCount === 1 &&
            item.firstChild !== null &&
            item.firstChild.type.name === "paragraph" &&
            item.firstChild.content.size === 0;
          if (isEmpty) return liftListItem(item.type)(editor.state, editor.view.dispatch);
          const attrs = item.type.name === "taskItem" ? { checked: false, nodeId: null } : { nodeId: null };
          return splitListItem(item.type, attrs)(editor.state, editor.view.dispatch);
        }
        if (editor.isActive("blockquote")) {
          return (
            splitBlock(editor.state, editor.view.dispatch) || createParagraphNear(editor.state, editor.view.dispatch)
          );
        }
        return (
          splitBlock(editor.state, editor.view.dispatch) || createParagraphNear(editor.state, editor.view.dispatch)
        );
      },
      "Shift-Enter": () => {
        if (!this.editor.isEditable) return false;
        if (inIndexList(this.editor)) return true;
        return this.editor.commands.insertContent({ type: "hardBreak" });
      },
      Tab: () => {
        if (!this.editor.isEditable) return false;
        if (inIndexList(this.editor)) return true;
        return runListCommand(this.editor, (itemType, state, dispatch) => sinkListItem(itemType)(state, dispatch));
      },
      "Shift-Tab": () => {
        if (!this.editor.isEditable) return false;
        if (inIndexList(this.editor)) return true;
        return runListCommand(this.editor, (itemType, state, dispatch) => liftListItem(itemType)(state, dispatch));
      },
      Backspace: () => {
        if (!this.editor.isEditable) return false;
        if (inIndexList(this.editor)) return true;
        const item = inListItem(this.editor, ["listItem", "taskItem"]);
        if (item !== null) {
          const isEmpty =
            item.childCount === 1 &&
            item.firstChild !== null &&
            item.firstChild.type.name === "paragraph" &&
            item.firstChild.content.size === 0;
          if (isEmpty) return liftListItem(item.type)(this.editor.state, this.editor.view.dispatch);
        }
        return false;
      },
    };
  },
});

export const docEditorExtensions = (options: {
  undo: () => void;
  redo: () => void;
  link: () => void;
  imageSrc?: (sha256: string) => string;
  onResize?: (nodeId: string, width: number) => void;
  onIndexEditBlocked?: () => void;
}) => [
  DocDocument,
  DocText,
  DocParagraph,
  DocHeading,
  DocBlockquote,
  DocCallout,
  DocToggle,
  DocBulletList,
  DocOrderedList,
  DocListItem,
  DocTaskList,
  DocTaskItem,
  DocCodeBlock,
  DocMermaidBlock,
  DocMathBlock,
  DocHorizontalRule,
  DocImage.configure({
    ...(options.imageSrc === undefined ? {} : { imageSrc: options.imageSrc }),
    ...(options.onResize === undefined ? {} : { onResize: options.onResize }),
  }),
  DocTable,
  DocTableRow,
  DocTableHeader,
  DocTableCell,
  DocHardBreak,
  DocMathInline,
  docSpecializedHighlights,
  DocInternalRef,
  DocDate,
  DocMention,
  DocLocalSelect,
  DocBold,
  DocItalic,
  DocUnderline,
  DocStrike,
  DocHighlight,
  DocSubscript,
  DocSuperscript,
  DocCode,
  DocLink,
  DocFormatting.configure({ link: options.link }),
  DocHistory.configure({ undo: options.undo, redo: options.redo }),
  DocTableDataExtension,
  DocIndexLock.configure(
    options.onIndexEditBlocked === undefined ? {} : { onEditBlocked: options.onIndexEditBlocked },
  ),
  DocKeymap,
];
