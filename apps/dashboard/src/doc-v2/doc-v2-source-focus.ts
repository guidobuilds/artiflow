import type { Editor } from "@tiptap/react";

export type DocV2SourceFocusElement = HTMLElement & {
  docV2FocusSource?: (initialKey?: string) => boolean;
};

const SOURCE_NODE_TYPES = new Set(["mermaidBlock", "mathBlock"]);

export const sourceFocusElementOf = (editor: Editor, nodeId: string): DocV2SourceFocusElement | null => {
  if (editor.isDestroyed) return null;
  const nodes = Array.from(editor.view.dom.querySelectorAll<DocV2SourceFocusElement>("[data-node-id]"));
  return nodes.find((element) => element.dataset.nodeId === nodeId) ?? null;
};

export const focusSourceBlockById = (editor: Editor, nodeId: string): boolean => {
  const element = sourceFocusElementOf(editor, nodeId);
  if (element === null) return false;
  const focus = (): boolean => {
    if (typeof element.docV2FocusSource === "function") return element.docV2FocusSource();
    const textarea = element.querySelector<HTMLTextAreaElement>(".docv2-source-input");
    if (textarea === null) return false;
    textarea.focus();
    return true;
  };
  const focused = focus();
  window.requestAnimationFrame(() => {
    if (element.isConnected) focus();
  });
  window.setTimeout(() => {
    if (!element.isConnected) return;
    const active = document.activeElement;
    if (active instanceof HTMLTextAreaElement && element.contains(active)) return;
    if (active === null || active === document.body || active === editor.view.dom || editor.view.dom.contains(active)) {
      focus();
    }
  }, 60);
  return focused;
};

export const redirectSourceBlockKey = (editor: Editor, event: KeyboardEvent): boolean => {
  if (event.metaKey || event.ctrlKey || event.altKey) return false;
  if (event.key !== "Backspace" && event.key !== "Enter" && event.key.length !== 1) return false;
  const selection = editor.state.selection as {
    node?: { type: { name: string }; attrs: { nodeId?: unknown } };
  };
  const node = selection.node;
  if (node === undefined || !SOURCE_NODE_TYPES.has(node.type.name)) return false;
  const nodeId = typeof node.attrs.nodeId === "string" ? node.attrs.nodeId : "";
  if (nodeId === "") return false;
  const element = sourceFocusElementOf(editor, nodeId);
  if (element === null || typeof element.docV2FocusSource !== "function") return false;
  return element.docV2FocusSource(event.key);
};
