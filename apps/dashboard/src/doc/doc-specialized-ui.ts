import { Extension, type Editor, type NodeViewRendererProps } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type NodeView, type ViewMutationRecord } from "@tiptap/pm/view";

import { DOC_CODE_LANGUAGE_OPTIONS, normalizeDocCodeLanguage, tokenizeDocCode } from "@artiflow/domain/doc-code";
import { renderDocSpecializedBlock, renderDocSpecializedInline } from "@artiflow/domain/doc-specialized";

import type { DocSourceFocusElement } from "./doc-source-focus.ts";

const highlightKey = new PluginKey("docSpecializedHighlights");

const codeDecorations = (doc: ProseMirrorNode): DecorationSet => {
  const decorations: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name !== "codeBlock") return true;
    const source = node.textContent;
    const language = typeof node.attrs.language === "string" ? node.attrs.language : null;
    const tokenized = tokenizeDocCode(source, language);
    if (!tokenized.ok) return false;
    let offset = 0;
    const contentStart = pos + 1;
    for (const token of tokenized.tokens) {
      const length = token.text.length;
      if (token.type !== "plain" && length > 0) {
        decorations.push(
          Decoration.inline(contentStart + offset, contentStart + offset + length, {
            class: `doc-tok-${token.type}`,
          }),
        );
      }
      offset += length;
    }
    return false;
  });
  return DecorationSet.create(doc, decorations);
};

export const docSpecializedHighlights = Extension.create({
  name: "docSpecializedHighlights",
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: highlightKey,
        props: {
          decorations: (state) => codeDecorations(state.doc),
        },
      }),
    ];
  },
});

const positionOf = (getPos: NodeViewRendererProps["getPos"]): number | null => {
  const value = getPos();
  return typeof value === "number" ? value : null;
};

const dispatchAttrs = (
  editor: Editor,
  getPos: NodeViewRendererProps["getPos"],
  attrs: Record<string, unknown>,
): void => {
  const position = positionOf(getPos);
  if (position === null) return;
  const current = editor.state.doc.nodeAt(position);
  if (current === null) return;
  editor.view.dispatch(editor.state.tr.setNodeMarkup(position, undefined, { ...current.attrs, ...attrs }));
};

const bindEditable = (
  editor: Editor,
  apply: (editable: boolean) => void,
): { sync: () => void; destroy: () => void } => {
  const handler = (): void => apply(editor.isEditable);
  return {
    sync: handler,
    destroy: () => {
      editor.off("transaction", handler);
      editor.off("update", handler);
    },
  };
};

const optionFor = (language: string): string => {
  const normalized = normalizeDocCodeLanguage(language);
  const match = DOC_CODE_LANGUAGE_OPTIONS.find((entry) => entry.id === normalized);
  return match === undefined ? language : match.label;
};

const fillLanguageOptions = (select: HTMLSelectElement, current: string | null): void => {
  select.replaceChildren();
  const auto = document.createElement("option");
  auto.value = "";
  auto.textContent = "Auto";
  select.append(auto);
  const known = DOC_CODE_LANGUAGE_OPTIONS.some((entry) => entry.id === current);
  if (current !== null && current !== "" && !known) {
    const extra = document.createElement("option");
    extra.value = current;
    extra.textContent = `${optionFor(current)} (${current})`;
    select.append(extra);
  }
  for (const entry of DOC_CODE_LANGUAGE_OPTIONS) {
    const option = document.createElement("option");
    option.value = entry.id;
    option.textContent = entry.label;
    select.append(option);
  }
  select.value = current ?? "";
};

const lineNumbersText = (source: string): string => {
  const count = Math.max(1, source.split("\n").length);
  return Array.from({ length: count }, (_, index) => String(index + 1)).join("\n");
};

export const codeBlockNodeView = ({ node, getPos, editor }: NodeViewRendererProps): NodeView => {
  let currentNode = node;
  let wrap = false;
  let lineNumbers = false;
  let statusTimer: number | null = null;

  const dom = document.createElement("div");
  dom.className = "doc-code-block";
  dom.dataset.wrap = "false";
  dom.dataset.lineNumbers = "false";

  const toolbar = document.createElement("div");
  toolbar.className = "doc-code-toolbar";
  toolbar.contentEditable = "false";

  const select = document.createElement("select");
  select.className = "doc-code-language";
  select.setAttribute("aria-label", "Code language");

  const wrapButton = document.createElement("button");
  wrapButton.type = "button";
  wrapButton.className = "doc-code-control";
  wrapButton.textContent = "Wrap";
  wrapButton.setAttribute("aria-label", "Toggle line wrap");
  wrapButton.setAttribute("aria-pressed", "false");

  const linesButton = document.createElement("button");
  linesButton.type = "button";
  linesButton.className = "doc-code-control";
  linesButton.textContent = "#";
  linesButton.setAttribute("aria-label", "Toggle line numbers");
  linesButton.setAttribute("aria-pressed", "false");

  const copyButton = document.createElement("button");
  copyButton.type = "button";
  copyButton.className = "doc-code-control";
  copyButton.textContent = "Copy";
  copyButton.setAttribute("aria-label", "Copy code");

  const status = document.createElement("span");
  status.className = "doc-code-status";
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");

  toolbar.append(select, wrapButton, linesButton, copyButton, status);

  const body = document.createElement("div");
  body.className = "doc-code-body";

  const gutter = document.createElement("span");
  gutter.className = "doc-code-line-numbers";
  gutter.setAttribute("aria-hidden", "true");
  gutter.hidden = true;

  const pre = document.createElement("pre");
  pre.className = "doc-code-pre";
  const code = document.createElement("code");
  code.className = "doc-code-content";
  code.spellcheck = false;
  pre.append(code);
  body.append(gutter, pre);
  dom.append(toolbar, body);

  const applyNode = (next: ProseMirrorNode): void => {
    currentNode = next;
    const nodeId = typeof next.attrs.nodeId === "string" ? next.attrs.nodeId : "";
    if (nodeId === "") delete dom.dataset.nodeId;
    else dom.dataset.nodeId = nodeId;
    const language = typeof next.attrs.language === "string" ? next.attrs.language : null;
    if (select.value !== (language ?? "")) fillLanguageOptions(select, language);
    const source = next.textContent;
    gutter.textContent = lineNumbersText(source);
    gutter.hidden = !lineNumbers;
  };

  const syncControls = (editable: boolean): void => {
    select.disabled = !editable;
    wrapButton.disabled = !editable;
    linesButton.disabled = !editable;
  };

  const showStatus = (message: string): void => {
    status.textContent = message;
    if (statusTimer !== null) window.clearTimeout(statusTimer);
    statusTimer = window.setTimeout(() => {
      status.textContent = "";
      statusTimer = null;
    }, 3000);
  };

  const writeClipboard = async (text: string): Promise<void> => {
    if (navigator.clipboard !== undefined && typeof navigator.clipboard.writeText === "function") {
      const written = await navigator.clipboard.writeText(text).then(
        () => true,
        () => false,
      );
      if (written) return;
    }
    const helper = document.createElement("textarea");
    helper.value = text;
    helper.setAttribute("readonly", "");
    helper.style.position = "fixed";
    helper.style.opacity = "0";
    dom.append(helper);
    helper.select();
    document.execCommand("copy");
    helper.remove();
  };

  select.addEventListener("change", () => {
    if (!editor.isEditable) return;
    dispatchAttrs(editor, getPos, { language: select.value === "" ? null : select.value });
  });
  wrapButton.addEventListener("click", () => {
    wrap = !wrap;
    dom.dataset.wrap = wrap ? "true" : "false";
    wrapButton.setAttribute("aria-pressed", wrap ? "true" : "false");
  });
  linesButton.addEventListener("click", () => {
    lineNumbers = !lineNumbers;
    dom.dataset.lineNumbers = lineNumbers ? "true" : "false";
    linesButton.setAttribute("aria-pressed", lineNumbers ? "true" : "false");
    gutter.hidden = !lineNumbers;
  });
  copyButton.addEventListener("click", () => {
    const text = currentNode.textContent;
    void writeClipboard(text).then(
      () => showStatus("Copied code."),
      () => showStatus("Copy failed."),
    );
  });

  fillLanguageOptions(select, typeof node.attrs.language === "string" ? node.attrs.language : null);
  applyNode(node);
  const binding = bindEditable(editor, syncControls);
  editor.on("transaction", binding.sync);
  editor.on("update", binding.sync);
  binding.sync();

  return {
    dom,
    contentDOM: code,
    update(updated) {
      if (updated.type.name !== "codeBlock") return false;
      applyNode(updated);
      binding.sync();
      return true;
    },
    stopEvent(event) {
      const target = event.target;
      return !(target instanceof Node && code.contains(target));
    },
    ignoreMutation(mutation: ViewMutationRecord) {
      return !code.contains(mutation.target);
    },
    destroy() {
      binding.destroy();
      if (statusTimer !== null) window.clearTimeout(statusTimer);
    },
  };
};

const setRenderedMarkup = (container: HTMLElement, markup: string): void => {
  const parsed = new DOMParser().parseFromString(`<body>${markup}</body>`, "text/html");
  const nodes = Array.from(parsed.body.childNodes).map((child) => document.importNode(child, true));
  container.replaceChildren(...nodes);
};

const formulaIncomplete = (reason: string, source: string): boolean =>
  /syntax|parse|unclosed|incomplete|unexpected|empty/.test(reason) || /[+\-*/^_(=\\]\s*$/.test(source.trim());

const renderBlockInto = (
  container: HTMLElement,
  kind: "mermaidBlock" | "mathBlock",
  nodeId: string,
  source: string,
): void => {
  const rendered = renderDocSpecializedBlock({ kind, nodeId, source });
  if (rendered.ok) {
    setRenderedMarkup(container, rendered.html);
    return;
  }
  setRenderedMarkup(container, rendered.fallbackHtml);
  const messageNode = container.querySelector(".doc-specialized-error-message");
  if (messageNode === null) return;
  if (kind === "mermaidBlock") {
    const position =
      rendered.error.line === undefined
        ? ""
        : rendered.error.column === undefined
          ? ` on line ${rendered.error.line}`
          : ` on line ${rendered.error.line}, column ${rendered.error.column}`;
    messageNode.textContent = `This diagram has an error${position}.`;
    return;
  }
  messageNode.textContent = formulaIncomplete(rendered.error.reason, source)
    ? "This formula is not complete."
    : "This formula could not be shown.";
};

export const mermaidBlockNodeView = ({ node, getPos, editor }: NodeViewRendererProps): NodeView => {
  let currentNode = node;
  let mode: "diagram" | "source" = "diagram";

  const dom = document.createElement("div") as DocSourceFocusElement;
  dom.className = "doc-source-block doc-mermaid-block";
  dom.contentEditable = "false";
  dom.dataset.blockType = "mermaidBlock";

  const toolbar = document.createElement("div");
  toolbar.className = "doc-specialized-toolbar";

  const label = document.createElement("span");
  label.className = "doc-source-label";
  label.textContent = "Mermaid";

  const diagramButton = document.createElement("button");
  diagramButton.type = "button";
  diagramButton.className = "doc-code-control";
  diagramButton.textContent = "Mermaid diagram view";

  const sourceButton = document.createElement("button");
  sourceButton.type = "button";
  sourceButton.className = "doc-code-control";
  sourceButton.textContent = "Mermaid source view";

  toolbar.append(label, diagramButton, sourceButton);

  const preview = document.createElement("div");
  preview.className = "doc-specialized-preview";

  const editorWrap = document.createElement("div");
  editorWrap.className = "doc-source-editor";
  const textarea = document.createElement("textarea");
  textarea.className = "doc-source-input";
  textarea.spellcheck = false;
  textarea.setAttribute("aria-label", "Mermaid source");
  editorWrap.append(textarea);

  dom.append(toolbar, editorWrap, preview);

  const sourceOf = (current: ProseMirrorNode): string =>
    typeof current.attrs.source === "string" ? current.attrs.source : "";

  const syncMode = (): void => {
    const editable = editor.isEditable;
    const showPreview = mode === "diagram" || !editable;
    preview.hidden = !showPreview;
    editorWrap.hidden = !editable || mode !== "source";
    toolbar.hidden = !editable;
    diagramButton.setAttribute("aria-pressed", mode === "diagram" ? "true" : "false");
    sourceButton.setAttribute("aria-pressed", mode === "source" ? "true" : "false");
  };

  const renderPreview = (): void => {
    if (editor.isEditable && mode === "source") return;
    const nodeId = typeof currentNode.attrs.nodeId === "string" ? currentNode.attrs.nodeId : "";
    const source = sourceOf(currentNode);
    if (editor.isEditable && source.trim() === "") {
      const hint = document.createElement("p");
      hint.className = "doc-source-hint";
      hint.textContent = "Write Mermaid source to see the diagram.";
      preview.replaceChildren(hint);
      return;
    }
    renderBlockInto(preview, "mermaidBlock", nodeId, source);
  };

  const applyNode = (next: ProseMirrorNode): void => {
    currentNode = next;
    const nodeId = typeof next.attrs.nodeId === "string" ? next.attrs.nodeId : "";
    if (nodeId === "") delete dom.dataset.nodeId;
    else dom.dataset.nodeId = nodeId;
    const source = sourceOf(next);
    if (document.activeElement !== textarea && textarea.value !== source) textarea.value = source;
    renderPreview();
    syncMode();
  };

  const openSource = (initialKey?: string): boolean => {
    if (!editor.isEditable) return false;
    mode = "source";
    syncMode();
    textarea.focus();
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    window.requestAnimationFrame(() => {
      if (!dom.isConnected || !editor.isEditable) return;
      const active = document.activeElement;
      if (active !== null && active !== document.body && active !== textarea && active !== editor.view.dom) return;
      textarea.focus();
    });
    window.requestAnimationFrame(() => {
      if (!dom.isConnected || !editor.isEditable || mode !== "source") return;
      const active = document.activeElement;
      if (active !== null && active !== document.body && active !== textarea && active !== editor.view.dom) return;
      textarea.focus();
    });
    if (initialKey !== undefined && initialKey !== "") {
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      if (initialKey === "Backspace") {
        if (end > 0) textarea.setRangeText("", Math.max(0, end - 1), end, "end");
      } else {
        const text = initialKey === "Enter" ? "\n" : initialKey;
        textarea.setRangeText(text, start, end, "end");
      }
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    }
    return true;
  };
  dom.docFocusSource = openSource;
  dom.addEventListener("mousedown", (event) => {
    if (!editor.isEditable) return;
    if (event.target instanceof Element && event.target.closest("button, textarea") !== null) return;
    event.preventDefault();
    openSource();
  });
  dom.addEventListener("click", (event) => {
    if (!editor.isEditable) return;
    if (event.target instanceof Element && event.target.closest("button, textarea") !== null) return;
    window.setTimeout(() => {
      if (!dom.isConnected || !editor.isEditable || mode !== "source") return;
      textarea.focus();
    }, 0);
  });

  diagramButton.addEventListener("click", () => {
    mode = "diagram";
    renderPreview();
    syncMode();
  });
  sourceButton.addEventListener("click", () => {
    mode = "source";
    syncMode();
  });
  textarea.addEventListener("input", () => {
    if (!editor.isEditable) return;
    dispatchAttrs(editor, getPos, { source: textarea.value });
  });

  textarea.value = sourceOf(node);
  applyNode(node);
  const binding = bindEditable(editor, () => syncMode());
  editor.on("transaction", binding.sync);
  editor.on("update", binding.sync);

  return {
    dom,
    update(updated) {
      if (updated.type.name !== "mermaidBlock") return false;
      applyNode(updated);
      return true;
    },
    stopEvent: () => true,
    ignoreMutation: () => true,
    destroy() {
      binding.destroy();
    },
  };
};

export const mathBlockNodeView = ({ node, getPos, editor }: NodeViewRendererProps): NodeView => {
  let currentNode = node;

  const dom = document.createElement("div") as DocSourceFocusElement;
  dom.className = "doc-source-block doc-math-block";
  dom.contentEditable = "false";
  dom.dataset.blockType = "mathBlock";

  const toolbar = document.createElement("div");
  toolbar.className = "doc-specialized-toolbar";
  const label = document.createElement("span");
  label.className = "doc-source-label";
  label.textContent = "Math";
  toolbar.append(label);

  const editorWrap = document.createElement("div");
  editorWrap.className = "doc-source-editor";
  const textarea = document.createElement("textarea");
  textarea.className = "doc-source-input";
  textarea.spellcheck = false;
  textarea.setAttribute("aria-label", "Math source");
  editorWrap.append(textarea);

  const preview = document.createElement("div");
  preview.className = "doc-specialized-preview doc-math-preview";
  preview.dataset.mathPreview = "";

  dom.append(toolbar, editorWrap, preview);

  const sourceOf = (current: ProseMirrorNode): string =>
    typeof current.attrs.source === "string" ? current.attrs.source : "";

  const syncMode = (): void => {
    editorWrap.hidden = !editor.isEditable;
  };

  const renderPreview = (): void => {
    const nodeId = typeof currentNode.attrs.nodeId === "string" ? currentNode.attrs.nodeId : "";
    const source = sourceOf(currentNode);
    if (editor.isEditable && source.trim() === "") {
      const hint = document.createElement("p");
      hint.className = "doc-source-hint";
      hint.textContent = "Write a formula to see the preview.";
      preview.replaceChildren(hint);
      return;
    }
    renderBlockInto(preview, "mathBlock", nodeId, source);
  };

  const applyNode = (next: ProseMirrorNode): void => {
    currentNode = next;
    const nodeId = typeof next.attrs.nodeId === "string" ? next.attrs.nodeId : "";
    if (nodeId === "") delete dom.dataset.nodeId;
    else dom.dataset.nodeId = nodeId;
    const source = sourceOf(next);
    if (document.activeElement !== textarea && textarea.value !== source) textarea.value = source;
    renderPreview();
    syncMode();
  };

  const openSource = (initialKey?: string): boolean => {
    if (!editor.isEditable) return false;
    syncMode();
    textarea.focus();
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    if (initialKey !== undefined && initialKey !== "") {
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      if (initialKey === "Backspace") {
        if (end > 0) textarea.setRangeText("", Math.max(0, end - 1), end, "end");
      } else {
        const text = initialKey === "Enter" ? "\n" : initialKey;
        textarea.setRangeText(text, start, end, "end");
      }
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    }
    return true;
  };
  dom.docFocusSource = openSource;
  dom.addEventListener("mousedown", (event) => {
    if (!editor.isEditable) return;
    if (event.target instanceof Element && event.target.closest("button, textarea") !== null) return;
    event.preventDefault();
    openSource();
  });
  dom.addEventListener("click", (event) => {
    if (!editor.isEditable) return;
    if (event.target instanceof Element && event.target.closest("button, textarea") !== null) return;
    window.setTimeout(() => {
      if (!dom.isConnected || !editor.isEditable) return;
      textarea.focus();
    }, 0);
  });

  textarea.addEventListener("input", () => {
    if (!editor.isEditable) return;
    dispatchAttrs(editor, getPos, { source: textarea.value });
  });

  textarea.value = sourceOf(node);
  applyNode(node);
  const binding = bindEditable(editor, () => syncMode());
  editor.on("transaction", binding.sync);
  editor.on("update", binding.sync);

  return {
    dom,
    update(updated) {
      if (updated.type.name !== "mathBlock") return false;
      applyNode(updated);
      return true;
    },
    stopEvent: () => true,
    ignoreMutation: () => true,
    destroy() {
      binding.destroy();
    },
  };
};

export const mathInlineNodeView = ({ node, getPos, editor }: NodeViewRendererProps): NodeView => {
  let currentNode = node;

  const dom = document.createElement("span");
  dom.className = "doc-math-inline doc-math-inline-editor";
  dom.contentEditable = "false";
  dom.dataset.inline = "math";

  const input = document.createElement("input");
  input.type = "text";
  input.className = "doc-math-inline-input";
  input.spellcheck = false;
  input.setAttribute("aria-label", "Inline math source");

  const preview = document.createElement("span");
  preview.className = "doc-math-inline-preview";
  preview.dataset.inlinePreview = "math";

  const error = document.createElement("span");
  error.className = "doc-math-inline-error";
  error.dataset.inlineError = "math";
  error.setAttribute("role", "alert");
  error.hidden = true;

  dom.append(input, preview, error);

  const sourceOf = (current: ProseMirrorNode): string =>
    typeof current.attrs.source === "string" ? current.attrs.source : "";

  const syncMode = (): void => {
    input.hidden = !editor.isEditable;
  };

  const renderPreview = (): void => {
    const nodeId = typeof currentNode.attrs.nodeId === "string" ? currentNode.attrs.nodeId : "";
    const rendered = renderDocSpecializedInline({
      kind: "mathInline",
      nodeId,
      source: sourceOf(currentNode),
    });
    if (rendered.ok) {
      setRenderedMarkup(preview, rendered.html);
      error.hidden = true;
      error.textContent = "";
      return;
    }
    preview.replaceChildren();
    error.hidden = false;
    error.textContent = formulaIncomplete(rendered.error.reason, sourceOf(currentNode))
      ? "This formula is not complete."
      : "This formula could not be shown.";
  };

  const applyNode = (next: ProseMirrorNode): void => {
    currentNode = next;
    const nodeId = typeof next.attrs.nodeId === "string" ? next.attrs.nodeId : "";
    if (nodeId === "") delete dom.dataset.nodeId;
    else dom.dataset.nodeId = nodeId;
    const source = sourceOf(next);
    if (document.activeElement !== input && input.value !== source) input.value = source;
    renderPreview();
    syncMode();
  };

  input.addEventListener("input", () => {
    if (!editor.isEditable) return;
    dispatchAttrs(editor, getPos, { source: input.value });
  });

  input.value = sourceOf(node);
  applyNode(node);
  const binding = bindEditable(editor, () => syncMode());
  editor.on("transaction", binding.sync);
  editor.on("update", binding.sync);

  return {
    dom,
    update(updated) {
      if (updated.type.name !== "mathInline") return false;
      applyNode(updated);
      return true;
    },
    stopEvent: () => true,
    ignoreMutation: () => true,
    destroy() {
      binding.destroy();
    },
  };
};
