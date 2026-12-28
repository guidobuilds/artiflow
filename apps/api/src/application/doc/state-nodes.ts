import { createDocSubtreeGuard, type DocState } from "@artiflow/domain/doc";
import type { DocGuard } from "@artiflow/domain/doc-operations";

export const NODE_ID_PATTERN = /^n_[0-9a-f]{32}$/;

export type DocFlatEntry = {
  node: Record<string, unknown>;
  nodeId: string | null;
  type: string;
  ordinal: number;
  pointer: string;
  parentNodeId: string | null;
  depth: number;
  childCount: number;
  topLevelIndex: number | null;
};

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const recordOf = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {});

export const nodeListOf = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.map(recordOf) : [];

export const docRecordOf = (state: DocState): Record<string, unknown> => {
  const value: unknown = state.doc;
  return recordOf(value);
};

export const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const pointerOf = (base: string, key: string | number): string => {
  if (typeof key === "number") return `${base}/${key}`;
  return `${base}/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`;
};

export const attrsOf = (node: Record<string, unknown>): Record<string, unknown> =>
  isRecord(node.attrs) ? node.attrs : {};

export const nodeIdOfRecord = (node: Record<string, unknown>): string | null => {
  const attrs = attrsOf(node);
  return typeof attrs.nodeId === "string" ? attrs.nodeId : null;
};

export const flattenState = (state: DocState): DocFlatEntry[] => {
  const entries: DocFlatEntry[] = [];
  let ordinal = 0;
  const visit = (
    node: Record<string, unknown>,
    pointer: string,
    parentNodeId: string | null,
    depth: number,
    topLevelIndex: number | null,
  ): void => {
    const content = Array.isArray(node.content) ? node.content : [];
    const nodeId = nodeIdOfRecord(node);
    const type = typeof node.type === "string" ? node.type : "";
    entries.push({
      node,
      nodeId,
      type,
      ordinal,
      pointer,
      parentNodeId,
      depth,
      childCount: content.length,
      topLevelIndex,
    });
    ordinal += 1;
    content.forEach((child, index) => {
      if (isRecord(child))
        visit(child, pointerOf(pointerOf(pointer, "content"), index), nodeId ?? parentNodeId, depth + 1, topLevelIndex);
    });
  };
  const doc = docRecordOf(state);
  entries.push({
    node: doc,
    nodeId: null,
    type: typeof doc.type === "string" ? doc.type : "doc",
    ordinal: 0,
    pointer: "/doc",
    parentNodeId: null,
    depth: 0,
    childCount: Array.isArray(doc.content) ? doc.content.length : 0,
    topLevelIndex: null,
  });
  ordinal = 1;
  if (Array.isArray(doc.content)) {
    doc.content.forEach((child, index) => {
      if (isRecord(child)) visit(child, `/doc/content/${index}`, null, 1, index);
    });
  }
  return entries;
};

export const guardOf = (state: DocState, nodeId: string): DocGuard | null => {
  const created = createDocSubtreeGuard(state, nodeId);
  return created.ok ? { kind: "id", guard: created.value } : null;
};
