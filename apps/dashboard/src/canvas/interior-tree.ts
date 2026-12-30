import {
  interiorAncestorsOf,
  type InteriorNode,
  type InteriorRole,
  type InteriorSnapshot,
  type InteriorTruncation,
} from "@artiflow/domain/interior-protocol";
import {
  interiorDisplayedTreeOf,
  type InteriorDisplayedRow,
  type InteriorDisplayedTree,
  type InteriorLayerType,
} from "@artiflow/domain/interior-names";
import { interiorDropPlacementOf, type InteriorDropPlacement } from "@artiflow/domain/interior-move";

import { INTERIOR_TYPE_WORD } from "./interior-layer-name.ts";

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
  readonly type: InteriorLayerType;
  readonly word: string;
  readonly name: string | null;
  readonly number: number | null;
  readonly total: number;
  readonly hidden: boolean;
  readonly link: boolean;
  readonly branch: boolean;
  readonly expanded: boolean;
  readonly forcedOpen: boolean;
  readonly selected: boolean;
  readonly artboard: boolean;
  readonly parentId: string | null;
  readonly accessibleName: string;
  readonly children: number;
};

export type InteriorTreeView = {
  readonly available: boolean;
  readonly rows: readonly InteriorTreeRow[];
  readonly total: number;
  readonly shown: number;
  readonly hidden: number;
  readonly more: number;
  readonly truncation: readonly InteriorTruncation[];
  readonly footer: string | null;
  readonly bodyId: string;
};

export const interiorTreeCountOf = (node: InteriorNode): number =>
  1 + node.children.reduce((total, child) => total + interiorTreeCountOf(child), 0);

const collapseWhitespace = (text: string): string => text.replace(/\s+/g, " ").trim();

const wordOf = (row: InteriorDisplayedRow): string => {
  if (row.type === "artboard") return INTERIOR_TYPE_WORD.artboard;
  const base = INTERIOR_TYPE_WORD[row.type];
  return row.hidden ? `Hidden ${base.toLowerCase()}` : base;
};

const displayedTreeCache = new WeakMap<
  InteriorSnapshot,
  { readonly key: string; readonly tree: InteriorDisplayedTree }
>();
const realNodesCache = new WeakMap<InteriorSnapshot, ReadonlyMap<string, InteriorNode>>();

export const interiorDisplayedTreeForOf = (
  snapshot: InteriorSnapshot,
  selected: string | null,
): InteriorDisplayedTree => {
  const key = selected ?? "";
  const known = displayedTreeCache.get(snapshot);
  if (known !== undefined && known.key === key) return known.tree;
  const tree = interiorDisplayedTreeOf({ root: snapshot.root, selected });
  displayedTreeCache.set(snapshot, { key, tree });
  return tree;
};

const realNodesOf = (snapshot: InteriorSnapshot): ReadonlyMap<string, InteriorNode> => {
  const known = realNodesCache.get(snapshot);
  if (known !== undefined) return known;
  const nodes = new Map<string, InteriorNode>();
  const walk = (node: InteriorNode): void => {
    nodes.set(node.id, node);
    for (const child of node.children) walk(child);
  };
  walk(snapshot.root);
  realNodesCache.set(snapshot, nodes);
  return nodes;
};

const unavailableView: InteriorTreeView = {
  available: false,
  rows: [],
  total: 0,
  shown: 0,
  hidden: 0,
  more: 0,
  truncation: [],
  footer: null,
  bodyId: "",
};

const nameOfArtboard = (artboardName: string | undefined): string | null => {
  if (artboardName === undefined) return null;
  const trimmed = collapseWhitespace(artboardName);
  return trimmed === "" ? null : trimmed;
};

export const interiorTreeAccessibleNameOf = (row: {
  readonly artboard: boolean;
  readonly word: string;
  readonly name: string | null;
  readonly number: number | null;
  readonly total: number;
}): string => {
  if (row.artboard) return row.name ?? "Artboard";
  const base = row.name === null ? row.word : `${row.word} ${row.name}`;
  return row.number === null ? base : `${base}, ${row.number} of ${row.total}`;
};

export function interiorTreeViewOf(input: {
  readonly snapshot: InteriorSnapshot | null;
  readonly expanded?: readonly string[];
  readonly selected?: string | null;
  readonly artboardName?: string;
  readonly artboardSelected?: boolean;
  readonly limit?: number;
}): InteriorTreeView {
  const snapshot = input.snapshot;
  if (snapshot === null) return unavailableView;
  const selected = input.selected ?? null;
  const displayed = interiorDisplayedTreeForOf(snapshot, selected);
  const realNodes = realNodesOf(snapshot);
  const open = new Set(input.expanded ?? [INTERIOR_TREE_ROOT]);
  const limit = Math.max(1, Math.floor(input.limit ?? INTERIOR_TREE_LIMIT));
  const artboardName = nameOfArtboard(input.artboardName);
  const ordered: InteriorTreeRow[] = [];
  let shown = 0;
  const visit = (row: InteriorDisplayedRow, depth: number, parentId: string | null): void => {
    const artboard = row.type === "artboard";
    const word = wordOf(row);
    const name = artboard ? artboardName : row.name;
    const number = row.number;
    const expanded = row.branch && (open.has(row.id) || row.forcedOpen);
    const real = realNodes.get(row.id);
    const body = realNodes.get(displayed.bodyId);
    const role: InteriorRole = real?.role ?? "column";
    const tag = real?.tag ?? "";
    const selectedHere = artboard
      ? selected === null
        ? input.artboardSelected === true
        : selected === displayed.artboardId || selected === displayed.bodyId
      : selected === row.id;
    if (ordered.length < limit && !row.selectionOnly) shown += 1;
    ordered.push({
      id: row.id,
      depth,
      tag,
      role,
      type: row.type,
      word,
      name,
      number,
      total: row.total,
      hidden: row.hidden,
      link: row.type === "link",
      branch: row.branch,
      expanded,
      forcedOpen: row.forcedOpen,
      selected: selectedHere,
      artboard,
      parentId,
      accessibleName: interiorTreeAccessibleNameOf({ artboard, word, name, number, total: row.total }),
      children: artboard && body !== undefined ? body.children.length : (real?.children.length ?? 0),
    });
    if (!expanded) return;
    for (const child of row.children) visit(child, depth + 1, row.id);
  };
  visit(displayed.root, 0, null);
  const rows = ordered.slice(0, limit);
  const total = displayed.count;
  const hidden = Math.max(0, total - shown);
  return {
    available: true,
    rows,
    total,
    shown,
    hidden,
    more: Math.max(0, ordered.length - rows.length),
    truncation: snapshot.truncation,
    footer: hidden > 0 ? `… ${hidden} more not shown` : null,
    bodyId: displayed.bodyId,
  };
}

export const interiorTreeToggle = (expanded: readonly string[], id: string): readonly string[] =>
  expanded.includes(id) ? expanded.filter((entry) => entry !== id) : [...expanded, id];

export const interiorTreeReveal = (id: string): readonly string[] => interiorAncestorsOf(id);

export const interiorTreeLimitNext = (limit: number): number => Math.max(1, Math.floor(limit)) + INTERIOR_TREE_STEP;

export const interiorTreeFocusStepOf = (
  rows: readonly Pick<InteriorTreeRow, "id">[],
  focusedId: string | null,
  target: "next" | "previous" | "first" | "last",
): string | null => {
  if (rows.length === 0) return null;
  if (target === "first") return rows[0]?.id ?? null;
  if (target === "last") return rows[rows.length - 1]?.id ?? null;
  const at = rows.findIndex((row) => row.id === focusedId);
  if (at < 0) return rows[0]?.id ?? null;
  const next = target === "next" ? Math.min(rows.length - 1, at + 1) : Math.max(0, at - 1);
  return rows[next]?.id ?? null;
};

export const interiorTreeTypeSearchOf = (
  rows: readonly Pick<InteriorTreeRow, "id" | "name" | "word">[],
  focusedId: string | null,
  query: string,
  includeFocused = false,
): string | null => {
  const needle = query.toLowerCase();
  if (needle === "" || rows.length === 0) return null;
  const at = rows.findIndex((row) => row.id === focusedId);
  const start = at < 0 ? 0 : includeFocused ? at : at + 1;
  for (let offset = 0; offset < rows.length; offset += 1) {
    const row = rows[(start + offset) % rows.length];
    if (row === undefined) continue;
    const candidates = [row.name ?? "", row.word].map((value) => value.toLowerCase());
    if (candidates.some((value) => value.startsWith(needle))) return row.id;
  }
  return null;
};

export const interiorTreeFocusAfterOf = (input: {
  readonly previousRows: readonly Pick<InteriorTreeRow, "id" | "parentId">[];
  readonly nextRows: readonly Pick<InteriorTreeRow, "id" | "parentId">[];
  readonly focusedId: string | null;
}): string | null => {
  if (input.focusedId === null) return null;
  if (input.nextRows.some((row) => row.id === input.focusedId)) return input.focusedId;
  const child = input.previousRows.find(
    (row) => row.parentId === input.focusedId && input.nextRows.some((next) => next.id === row.id),
  );
  if (child !== undefined) return child.id;
  let current = input.previousRows.find((row) => row.id === input.focusedId);
  const seen = new Set<string>();
  while (current !== undefined && current.parentId !== null && !seen.has(current.id)) {
    seen.add(current.id);
    if (input.nextRows.some((row) => row.id === current?.parentId)) return current.parentId;
    current = input.previousRows.find((row) => row.id === current?.parentId);
  }
  return input.nextRows[0]?.id ?? null;
};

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
