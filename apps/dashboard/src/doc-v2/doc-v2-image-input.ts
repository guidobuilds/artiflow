import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";

import { safeImageSourceUrl } from "./doc-v2-image-actions.ts";

export type DocV2ImageInputOptions = {
  editable: () => boolean;
  files: (files: File[], afterNodeId: string | null) => void;
  url: (url: string, afterNodeId: string | null) => void;
};

const imageInputKey = new PluginKey("docV2ImageInput");

const topNodeIdAt = (view: EditorView, position?: number): string | null => {
  const selection = view.state.selection;
  const pos = position !== undefined ? Math.max(0, Math.min(position, view.state.doc.content.size)) : selection.from;
  const $pos = view.state.doc.resolve(pos);
  if ($pos.depth >= 1) {
    const node = $pos.node(1);
    if (typeof node.attrs.nodeId === "string") return node.attrs.nodeId;
  }
  if ("node" in selection) {
    const selected = (selection as { node?: { attrs?: Record<string, unknown> } }).node;
    if (selected?.attrs !== undefined && typeof selected.attrs.nodeId === "string") return selected.attrs.nodeId;
  }
  if ($pos.nodeBefore !== null && typeof $pos.nodeBefore.attrs.nodeId === "string") return $pos.nodeBefore.attrs.nodeId;
  if ($pos.nodeAfter !== null && typeof $pos.nodeAfter.attrs.nodeId === "string") return $pos.nodeAfter.attrs.nodeId;
  return null;
};

const imageFilesOf = (transfer: DataTransfer | null): File[] => {
  if (transfer === null) return [];
  const files: File[] = [];
  if (transfer.files !== undefined && transfer.files.length > 0) {
    for (const file of Array.from(transfer.files)) if (file.type.startsWith("image/")) files.push(file);
  }
  if (files.length > 0) return files;
  if (transfer.items !== undefined) {
    for (const item of Array.from(transfer.items)) {
      if (item.kind !== "file") continue;
      const file = item.getAsFile();
      if (file !== null && file.type.startsWith("image/")) files.push(file);
    }
  }
  return files;
};

const droppedUrlOf = (transfer: DataTransfer | null): string | null => {
  if (transfer === null) return null;
  const uriList = transfer.getData("text/uri-list");
  const plain = transfer.getData("text/plain");
  const raw = uriList !== "" ? uriList : plain;
  if (raw === "") return null;
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
  if (lines.length !== 1) return null;
  return safeImageSourceUrl(lines[0]);
};

export const docV2ImageInput = (options: DocV2ImageInputOptions) =>
  Extension.create({
    name: "docV2ImageInput",
    priority: 1400,
    addProseMirrorPlugins() {
      return [
        new Plugin({
          key: imageInputKey,
          props: {
            handlePaste: (view, event) => {
              if (!options.editable()) return false;
              const files = imageFilesOf(event.clipboardData);
              if (files.length === 0) return false;
              event.preventDefault();
              options.files(files, topNodeIdAt(view));
              return true;
            },
            handleDrop: (view, event, _slice, moved) => {
              if (moved || !options.editable()) return false;
              const files = imageFilesOf(event.dataTransfer);
              if (files.length > 0) {
                event.preventDefault();
                const coords = view.posAtCoords({ left: event.clientX, top: event.clientY });
                options.files(files, coords === null ? null : topNodeIdAt(view, coords.pos));
                return true;
              }
              const url = droppedUrlOf(event.dataTransfer);
              if (url === null) return false;
              event.preventDefault();
              const coords = view.posAtCoords({ left: event.clientX, top: event.clientY });
              options.url(url, coords === null ? null : topNodeIdAt(view, coords.pos));
              return true;
            },
          },
        }),
      ];
    },
  });
