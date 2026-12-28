import { Extension } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

import { editAnnouncementOf } from "../lib/generation-presence.ts";
import type {
  GenerationLiveAnnouncement,
  GenerationLiveAnnouncementTarget,
  GenerationLiveSnapshot,
} from "../lib/generation-live.ts";

export const docAnnouncementKey = new PluginKey("docAnnouncement");
export const DOC_ANNOUNCEMENT_REFRESH_META = "af-doc-announcement-refresh";

export type DocAnnouncementTarget = Extract<
  GenerationLiveAnnouncementTarget,
  { kind: "insert-block" | "replace-block" }
>;

export type DocEditAnnouncement = Omit<GenerationLiveAnnouncement, "target"> & { target: DocAnnouncementTarget };

export type DocAnnouncementOptions = {
  announcement: () => DocEditAnnouncement | null;
};

type FoundNode = { node: ProseMirrorNode; from: number; to: number };

export function docAnnouncementView(announcement: GenerationLiveAnnouncement | null): DocEditAnnouncement | null {
  if (announcement === null || announcement.kind !== "doc") return null;
  if (announcement.target.kind !== "insert-block" && announcement.target.kind !== "replace-block") return null;
  return { ...announcement, target: announcement.target };
}

export function docAnnouncementOf(
  snapshot: GenerationLiveSnapshot | null,
  input: { tabId?: string; nowMs?: number } = {},
): DocEditAnnouncement | null {
  return docAnnouncementView(
    editAnnouncementOf(snapshot, {
      kind: "doc",
      ...(input.tabId === undefined ? {} : { tabId: input.tabId }),
      ...(input.nowMs === undefined ? {} : { nowMs: input.nowMs }),
    }),
  );
}

export function docAnnouncementTargetIdOf(announcement: DocEditAnnouncement | null): string | null {
  if (announcement === null) return null;
  const target = announcement.target;
  return target.kind === "replace-block" ? target.blockId : (target.afterBlockId ?? null);
}

const nodeById = (doc: ProseMirrorNode, nodeId: string): FoundNode | null => {
  const found: { entry: FoundNode | null } = { entry: null };
  doc.descendants((node, pos) => {
    if (found.entry !== null) return false;
    if (typeof node.attrs.nodeId === "string" && node.attrs.nodeId === nodeId) {
      found.entry = { node, from: pos, to: pos + node.nodeSize };
      return false;
    }
    return true;
  });
  return found.entry;
};

const agentCaret = (): HTMLElement => {
  const caret = document.createElement("span");
  caret.className = "af-agent-caret";
  caret.setAttribute("aria-hidden", "true");
  caret.setAttribute("contenteditable", "false");
  const tag = document.createElement("span");
  tag.className = "af-agent-caret-label";
  tag.textContent = "Agent";
  caret.appendChild(tag);
  return caret;
};

const announcementCursor = (kind: DocAnnouncementTarget["kind"]): HTMLElement => {
  const wrap = document.createElement("span");
  wrap.className = "af-agent-announcement";
  wrap.setAttribute("data-agent-cursor", "true");
  wrap.setAttribute("data-agent-announcement", kind);
  wrap.setAttribute("role", "status");
  wrap.setAttribute("aria-live", "polite");
  wrap.setAttribute("aria-label", "Agent");
  wrap.setAttribute("contenteditable", "false");
  if (kind === "insert-block") {
    const gap = document.createElement("span");
    gap.className = "af-agent-blink-gap";
    gap.setAttribute("aria-hidden", "true");
    gap.setAttribute("data-agent-blink", "true");
    wrap.appendChild(gap);
  }
  wrap.appendChild(agentCaret());
  return wrap;
};

const cursorPositionOf = (found: FoundNode): number => {
  if (found.node.isTextblock) return found.from + 1 + found.node.content.size;
  if (found.node.isLeaf) return found.to;
  return found.to - 1;
};

export function docAnnouncementDecorations(
  doc: ProseMirrorNode,
  announcement: DocEditAnnouncement | null,
): DecorationSet {
  if (announcement === null) return DecorationSet.empty;
  const target = announcement.target;
  if (target.kind === "insert-block") {
    const after = target.afterBlockId === undefined ? null : nodeById(doc, target.afterBlockId);
    if (target.afterBlockId !== undefined && after === null) return DecorationSet.empty;
    const position = after === null ? doc.content.size : after.to;
    return DecorationSet.create(doc, [
      Decoration.widget(position, () => announcementCursor("insert-block"), {
        key: `af-agent-announcement-insert-block-${target.afterBlockId ?? "end"}`,
        side: 1,
        ignoreSelection: true,
        stopEvent: () => true,
      }),
    ]);
  }
  const found = nodeById(doc, target.blockId);
  if (found === null) return DecorationSet.empty;
  return DecorationSet.create(doc, [
    Decoration.node(found.from, found.to, {
      class: "af-agent-blink",
      "data-agent-announcement": "replace-block",
    }),
    Decoration.widget(cursorPositionOf(found), () => announcementCursor("replace-block"), {
      key: `af-agent-announcement-replace-block-${target.blockId}`,
      side: 1,
      ignoreSelection: true,
      stopEvent: () => true,
    }),
  ]);
}

export const docAnnouncementPlugin = (options: DocAnnouncementOptions): Plugin =>
  new Plugin({
    key: docAnnouncementKey,
    props: {
      decorations: (state) => docAnnouncementDecorations(state.doc, options.announcement()),
    },
  });

export const docAnnouncementExtension = (options: DocAnnouncementOptions): Extension =>
  Extension.create({
    name: "docAnnouncement",
    addProseMirrorPlugins() {
      return [docAnnouncementPlugin(options)];
    },
  });
