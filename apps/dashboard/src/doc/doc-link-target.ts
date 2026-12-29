import type { Mark, MarkType, Node as ProseMirrorNode } from "@tiptap/pm/model";
import { NodeSelection, type Selection } from "@tiptap/pm/state";
import { CellSelection } from "@tiptap/pm/tables";

export type DocLinkTargetMode = "create" | "edit" | "multiple";

export type DocLinkTarget = {
  from: number;
  to: number;
  mode: DocLinkTargetMode;
  href: string;
};

export type DocLinkTargetState = {
  doc: ProseMirrorNode;
  selection: Selection;
};

type LinkRun = {
  from: number;
  to: number;
  href: string;
};

const linkMarkOf = (marks: readonly Mark[], linkType: MarkType | null): Mark | null => {
  for (const mark of marks) {
    if ((linkType !== null && mark.type === linkType) || mark.type.name === "link") return mark;
  }
  return null;
};

const hrefOf = (mark: Mark | null): string | null => {
  if (mark === null) return null;
  return typeof mark.attrs.href === "string" ? mark.attrs.href : null;
};

const allowsLinkMark = (marks: readonly Mark[], linkType: MarkType): boolean =>
  marks.every((mark) => mark.type === linkType || (!mark.type.excludes(linkType) && !linkType.excludes(mark.type)));

const linkRunsOf = (node: ProseMirrorNode, contentStart: number, linkType: MarkType | null): LinkRun[] => {
  const runs: LinkRun[] = [];
  let offset = 0;
  let current: { start: number; href: string } | null = null;
  const flush = (end: number): void => {
    if (current === null) return;
    runs.push({ from: contentStart + current.start, to: contentStart + end, href: current.href });
    current = null;
  };
  node.forEach((child) => {
    const start = offset;
    const end = start + child.nodeSize;
    const href = hrefOf(linkMarkOf(child.marks, linkType));
    if (href === null) {
      flush(start);
    } else if (current === null) {
      current = { start, href };
    } else if (current.href !== href) {
      flush(start);
      current = { start, href };
    }
    offset = end;
  });
  flush(offset);
  return runs;
};

const collapsedTarget = (state: DocLinkTargetState, linkType: MarkType): DocLinkTarget | null => {
  const { doc, selection } = state;
  const resolved = doc.resolve(selection.from);
  const parent = resolved.parent;
  if (!parent.isTextblock || !parent.type.allowsMarkType(linkType)) return null;
  const contentStart = resolved.start(resolved.depth);
  const runs = linkRunsOf(parent, contentStart, linkType);
  if (runs.length === 0) return null;
  const offset = resolved.parentOffset;
  let touched: LinkRun | null = null;
  let position = 0;
  for (let index = 0; index < parent.childCount; index += 1) {
    const child = parent.child(index);
    const childStart = position;
    const childEnd = childStart + child.nodeSize;
    const touches = (offset > childStart && offset <= childEnd) || (offset === childStart && child.isText);
    if (touched === null && touches && child.isText) {
      const absolute = contentStart + childStart;
      touched = runs.find((run) => run.from <= absolute && run.to > absolute) ?? null;
    }
    position = childEnd;
  }
  if (touched === null) return null;
  return { from: touched.from, to: touched.to, mode: "edit", href: touched.href };
};

const isUnsupportedSelection = (selection: Selection): boolean => {
  if (selection instanceof NodeSelection || selection instanceof CellSelection) return true;
  return "node" in selection || "$anchorCell" in selection;
};

export function resolveDocLinkTarget(state: DocLinkTargetState): DocLinkTarget | null {
  const { doc, selection } = state;
  const linkType = doc.type.schema.marks.link ?? null;
  if (linkType === null) return null;
  if (isUnsupportedSelection(selection)) return null;
  if (selection.empty) return collapsedTarget(state, linkType);
  const { from, to } = selection;
  const runs: LinkRun[] = [];
  let hasEligibleText = false;
  doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isTextblock) return true;
    if (!node.type.allowsMarkType(linkType)) return false;
    const contentStart = pos + 1;
    for (const run of linkRunsOf(node, contentStart, linkType)) {
      if (from < run.to && to > run.from) runs.push(run);
    }
    let offset = 0;
    node.forEach((child) => {
      const childStart = contentStart + offset;
      const childEnd = childStart + child.nodeSize;
      offset += child.nodeSize;
      if (hasEligibleText || !child.isText) return;
      if (childEnd <= from || childStart >= to) return;
      if (allowsLinkMark(child.marks, linkType)) hasEligibleText = true;
    });
    return false;
  });
  if (runs.length >= 2) return { from, to, mode: "multiple", href: "" };
  if (runs.length === 1) {
    const run = runs[0] as LinkRun;
    if (from >= run.from && to <= run.to) {
      return { from: run.from, to: run.to, mode: "edit", href: run.href };
    }
    return { from, to, mode: "edit", href: run.href };
  }
  if (!hasEligibleText) return null;
  return { from, to, mode: "create", href: "" };
}
