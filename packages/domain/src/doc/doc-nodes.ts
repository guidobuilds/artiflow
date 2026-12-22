import type { DocAnyNode } from "./doc-operations-types.ts";
import type { DocState } from "./doc.ts";

export type LocatedNode = {
  node: DocAnyNode;
  parent: DocAnyNode | null;
  index: number;
  path: number[];
  nodeId?: string;
};

export const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

export const nodeIdOf = (node: DocAnyNode): string | undefined => {
  const attrs = (node as { attrs?: unknown }).attrs;
  if (!isPlainObject(attrs)) return undefined;
  return typeof attrs.nodeId === "string" ? attrs.nodeId : undefined;
};

export const contentOf = (node: DocAnyNode): unknown[] | null => {
  const content = (node as { content?: unknown }).content;
  return Array.isArray(content) ? (content as unknown[]) : null;
};

const nodeById = (
  node: DocAnyNode,
  nodeId: string,
  parent: DocAnyNode | null,
  index: number,
  path: number[],
): LocatedNode | null => {
  if (nodeIdOf(node) === nodeId) {
    return { node, parent, index, path, nodeId };
  }
  const content = contentOf(node);
  if (content === null) return null;
  for (let childIndex = 0; childIndex < content.length; childIndex += 1) {
    const child = content[childIndex];
    if (typeof child !== "object" || child === null) continue;
    const found = nodeById(child as DocAnyNode, nodeId, node, childIndex, [...path, childIndex]);
    if (found !== null) return found;
  }
  return null;
};

export const findNodeById = (state: DocState, nodeId: string): LocatedNode | null =>
  nodeById(state.doc, nodeId, null, -1, []);
