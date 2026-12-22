import type { Mark, Node as ProseMirrorNode } from "@tiptap/pm/model";
import { TextSelection, type Selection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";

import {
  classifyDocumentHref,
  headingSlug,
  normalizePastedHref,
  type DocumentLinkDestination,
  type DocumentLinkKind,
} from "@artiflow/domain/document-links";

export { classifyDocumentHref, headingSlug, normalizePastedHref };
export type { DocumentLinkDestination, DocumentLinkKind };

export type ActiveDocumentLink = { href: string; title: string | null };

export function findAnchorTarget(
  doc: ProseMirrorNode,
  fragment: string,
): { pos: number; nodeId: string | null } | null {
  const wanted = fragment.toLowerCase();
  let found: { pos: number; nodeId: string | null } | null = null;
  doc.descendants((node, pos) => {
    if (found !== null) return false;
    const nodeId = typeof node.attrs.nodeId === "string" ? node.attrs.nodeId : null;
    if (nodeId !== null && nodeId.toLowerCase() === wanted) {
      found = { pos, nodeId };
      return false;
    }
    if (node.type.name !== "heading") return true;
    if (headingSlug(node.textContent) !== wanted) return true;
    found = { pos, nodeId };
    return false;
  });
  return found;
}

const linkMarkOf = (marks: readonly Mark[] | null | undefined, linkType: unknown): Mark | null => {
  if (marks === null || marks === undefined) return null;
  for (const mark of marks) {
    if (mark.type === linkType || mark.type.name === "link") return mark;
  }
  return null;
};

const linkFromMark = (mark: Mark | null): ActiveDocumentLink | null => {
  if (mark === null) return null;
  const href = typeof mark.attrs.href === "string" ? mark.attrs.href : null;
  if (href === null || classifyDocumentHref(href) === null) return null;
  const title = typeof mark.attrs.title === "string" ? mark.attrs.title : null;
  return { href, title };
};

export function linkAtSelection(state: {
  doc: ProseMirrorNode;
  selection: Selection;
  storedMarks?: readonly Mark[] | null;
}): ActiveDocumentLink | null {
  const { from, to, empty, $from } = state.selection;
  const linkType = state.doc.type.schema.marks.link ?? null;
  if (!empty) {
    let found: ActiveDocumentLink | null = null;
    state.doc.nodesBetween(from, to, (node) => {
      if (found !== null) return false;
      if (!node.isText) return true;
      found = linkFromMark(linkMarkOf(node.marks, linkType));
      return found === null;
    });
    if (found !== null) return found;
  }
  const stored = linkFromMark(linkMarkOf(state.storedMarks ?? null, linkType));
  if (stored !== null) return stored;
  if (typeof $from.marks === "function") {
    const fromMarks = linkFromMark(linkMarkOf($from.marks(), linkType));
    if (fromMarks !== null) return fromMarks;
  }
  const parent = $from.parent;
  if (parent !== null && typeof $from.parentOffset === "number" && parent.isTextblock) {
    const offset = $from.parentOffset;
    let found: ActiveDocumentLink | null = null;
    let position = 0;
    parent.forEach((child) => {
      const end = position + child.nodeSize;
      const touches = (offset > position && offset <= end) || (offset === position && child.isText);
      if (found === null && touches && child.isText) {
        found = linkFromMark(linkMarkOf(child.marks, linkType));
      }
      position = end;
    });
    if (found !== null) return found;
  }
  return null;
}

export type FollowLinkView = Pick<EditorView, "state" | "dispatch" | "dom" | "focus"> &
  Partial<Pick<EditorView, "nodeDOM">> & { editable?: boolean };

const openSafeDestination = (href: string): void => {
  if (typeof document === "undefined") return;
  let parsed: URL;
  try {
    parsed = new URL(href, document.baseURI);
  } catch {
    return;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:" && parsed.protocol !== "mailto:") return;
  const anchor = document.createElement("a");
  anchor.href = parsed.href;
  anchor.target = "_blank";
  anchor.rel = "noopener noreferrer";
  anchor.style.display = "none";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
};

export function followDocumentLink(view: FollowLinkView, rawHref: string): boolean {
  const destination = classifyDocumentHref(rawHref);
  if (destination === null) return true;
  if (destination.kind === "anchor") {
    const target = findAnchorTarget(view.state.doc, destination.fragment ?? "");
    if (target === null) return true;
    let element: Node | null = null;
    if (typeof view.nodeDOM === "function") element = view.nodeDOM(target.pos);
    else if (target.nodeId !== null) element = view.dom.querySelector(`[data-node-id="${target.nodeId}"]`);
    if (element instanceof Element && typeof element.scrollIntoView === "function") {
      element.scrollIntoView({ block: "center" });
    }
    const editable = view.editable ?? true;
    if (editable) {
      const position = Math.min(target.pos + 1, view.state.doc.content.size);
      try {
        const selection = TextSelection.near(view.state.doc.resolve(position));
        view.dispatch(view.state.tr.setSelection(selection));
        view.focus();
      } catch {
        return true;
      }
    }
    return true;
  }
  if (/^(?:https?:\/\/|mailto:)/i.test(destination.href) || destination.kind === "relative") {
    openSafeDestination(destination.href);
  }
  return true;
}

export function openLinkAtSelection(view: FollowLinkView): boolean {
  const link = linkAtSelection(view.state);
  if (link === null) return false;
  return followDocumentLink(view, link.href);
}

export function linkClickDestination(input: {
  href: string;
  editing: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}): "open" | "caret" | "unsafe" {
  const destination = classifyDocumentHref(input.href);
  if (destination === null) return "unsafe";
  if (!input.editing) return "open";
  if ((input.metaKey || input.ctrlKey) && !input.shiftKey && !input.altKey) return "open";
  return "caret";
}

export function linkKeyDestination(href: string, editing: boolean): "open" | "none" {
  if (editing) return "none";
  return classifyDocumentHref(href) === null ? "none" : "open";
}
