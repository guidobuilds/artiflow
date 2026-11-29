import {
  interiorAncestorsOf,
  type InteriorNode,
  type InteriorRole,
  type InteriorSnapshot,
  type InteriorTruncation,
} from "@artiflow/domain/interior-protocol";
import { interiorDropPlacementOf, type InteriorDropPlacement } from "@artiflow/domain/interior-move";

export const INTERIOR_TREE_ROOT = "0";
export const INTERIOR_TREE_LIMIT = 300;
export const INTERIOR_TREE_STEP = INTERIOR_TREE_LIMIT;
export const INTERIOR_TREE_UNAVAILABLE = "Element layers unavailable";

export const INTERIOR_ROLE_GLYPH: Readonly<Record<InteriorRole, string>> = {
  row: "M4 7h16M4 12h16M4 17h16",
  column: "M9 6h11M9 12h11M9 18h11M4 6h1.5M4 12h1.5M4 18h1.5",
  text: "M5 7V5h14v2M12 5v14M9 19h6",
  button: "M6 9h12a3 3 0 0 1 0 6H6a3 3 0 0 1 0-6z",
  graphic: "M4 5h16v14H4zM4 5l6 6 4-4 6 6",
};

export const INTERIOR_LINK_GLYPH =
  "M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1";

export const INTERIOR_CHEVRON_GLYPH = "m7 10 5 5 5-5";

export type InteriorTreeRow = {
  readonly id: string;
  readonly depth: number;
  readonly tag: string;
  readonly role: InteriorRole;
  readonly label: string;
  readonly title: string;
  readonly link: boolean;
  readonly branch: boolean;
  readonly expanded: boolean;
  readonly selected: boolean;
  readonly children: number;
};

export type InteriorTreeView = {
  readonly available: boolean;
  readonly rows: readonly InteriorTreeRow[];
  readonly total: number;
  readonly hidden: number;
  readonly more: number;
  readonly truncation: readonly InteriorTruncation[];
  readonly footer: string | null;
};

const collapseWhitespace = (text: string): string => text.replace(/\s+/g, " ").trim();

export const interiorTreeCountOf = (node: InteriorNode): number =>
  1 + node.children.reduce((total, child) => total + interiorTreeCountOf(child), 0);

export const interiorTreeLabelOf = (
  node: Pick<InteriorNode, "tag" | "text"> & { readonly children?: readonly unknown[] },
): string => {
  const text = collapseWhitespace(node.text);
  if ((node.children?.length ?? 0) > 0) return `<${node.tag}>`;
  return text === "" ? `<${node.tag}>` : text;
};

export const interiorTreeTitleOf = (node: Pick<InteriorNode, "tag" | "text">): string => {
  const text = collapseWhitespace(node.text);
  return text === "" ? node.tag : `${node.tag}: ${text}`;
};

const unavailableView: InteriorTreeView = {
  available: false,
  rows: [],
  total: 0,
  hidden: 0,
  more: 0,
  truncation: [],
  footer: null,
};

export function interiorTreeViewOf(input: {
  readonly snapshot: InteriorSnapshot | null;
  readonly expanded?: readonly string[];
  readonly selected?: string | null;
  readonly limit?: number;
}): InteriorTreeView {
  const snapshot = input.snapshot;
  if (snapshot === null) return unavailableView;
  const limit = Math.max(1, Math.floor(input.limit ?? INTERIOR_TREE_LIMIT));
  const open = new Set(input.expanded ?? [INTERIOR_TREE_ROOT]);
  const selected = input.selected ?? null;
  const ordered: { node: InteriorNode; depth: number }[] = [];
  const stack: { node: InteriorNode; depth: number }[] = [{ node: snapshot.root, depth: 0 }];
  while (stack.length > 0) {
    const entry = stack.pop();
    if (entry === undefined) break;
    ordered.push(entry);
    if (!open.has(entry.node.id)) continue;
    for (let index = entry.node.children.length - 1; index >= 0; index -= 1) {
      const child = entry.node.children[index];
      if (child !== undefined) stack.push({ node: child, depth: entry.depth + 1 });
    }
  }
  const rows: InteriorTreeRow[] = ordered.slice(0, limit).map(({ node, depth }) => ({
    id: node.id,
    depth,
    tag: node.tag,
    role: node.role,
    label: interiorTreeLabelOf(node),
    title: interiorTreeTitleOf(node),
    link: node.tag === "a",
    branch: node.children.length > 0,
    expanded: node.children.length > 0 && open.has(node.id),
    selected: node.id === selected,
    children: node.children.length,
  }));
  const total = Math.max(snapshot.nodes, ordered.length);
  const hidden = Math.max(0, total - rows.length);
  return {
    available: true,
    rows,
    total,
    hidden,
    more: Math.max(0, ordered.length - rows.length),
    truncation: snapshot.truncation,
    footer: hidden > 0 ? `… ${hidden} more not shown` : null,
  };
}

export const interiorTreeToggle = (expanded: readonly string[], id: string): readonly string[] =>
  expanded.includes(id) ? expanded.filter((entry) => entry !== id) : [...expanded, id];

export const interiorTreeReveal = (id: string): readonly string[] => interiorAncestorsOf(id);

export const interiorTreeLimitNext = (limit: number): number => Math.max(1, Math.floor(limit)) + INTERIOR_TREE_STEP;

export type InteriorTreeDrop = {
  readonly id: string;
  readonly placement: InteriorDropPlacement;
};

export const interiorTreeRowAcceptsChildrenOf = (row: Pick<InteriorTreeRow, "role" | "children">): boolean =>
  row.children > 0 || row.role === "row" || row.role === "column";

export const interiorTreeDropPlacementOf = (input: {
  readonly pointerY: number;
  readonly top: number;
  readonly height: number;
  readonly container: boolean;
}): InteriorDropPlacement =>
  interiorDropPlacementOf({
    pointer: { x: 0, y: input.pointerY },
    box: { x: 0, y: input.top, width: 0, height: input.height },
    container: input.container,
  });
