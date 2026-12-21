import {
  DOC_NODE_ID_PATTERN,
  validateDocState,
  type DocDocument,
  type DocLimits,
  type DocState,
  type DocValidationError,
} from "./doc.ts";
import type {
  DocAnyNode,
  DocDestination,
  DocInsertableNode,
  DocNodeRef,
  DocOperationErrorReason,
  DocParentRef,
  DocTextBlockNode,
} from "./doc-operations-types.ts";

export type OperationFailureInit = {
  code?: "doc_invalid" | "unsupported_document_version" | "concurrent_edit";
  reason: DocOperationErrorReason;
  pointer: string;
  tabId?: string;
  nodeId?: string;
  expected?: string;
  detail?: Record<string, unknown>;
  validation?: DocValidationError;
  currentSeq?: number;
  currentSourceSeq?: number;
  currentTargetSeq?: number;
};

export class OperationFailure extends Error {
  readonly init: OperationFailureInit;

  constructor(init: OperationFailureInit) {
    super(init.reason);
    this.init = init;
  }
}

export function fail(init: OperationFailureInit): never {
  throw new OperationFailure(init);
}

export type AnyNodeWithContent = DocAnyNode & { content: unknown[] };

export type LocatedNode = {
  node: DocAnyNode;
  parent: DocAnyNode | null;
  index: number;
  path: number[];
  nodeId?: string;
};

export type ResolvedDestination = {
  container: DocAnyNode;
  containerPath: number[];
  containerNodeId?: string;
  index: number;
};

export type StateNodeLocation = {
  nodeId: string;
  path: number[];
  pointer: string;
};

export const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

export const cloneJson = <T>(value: T): T => {
  if (value === undefined) return value;
  return JSON.parse(JSON.stringify(value)) as T;
};

export const pointerOf = (base: string, key: string | number): string => {
  if (typeof key === "number") return `${base}/${key}`;
  return `${base}/${key.replace(/~/g, "~0").replace(/\//g, "~1")}`;
};

export const pointerOfNodePath = (path: readonly number[], suffix = ""): string => {
  let pointer = "/doc";
  if (path.length > 0) pointer += "/content";
  for (const index of path) pointer += `/${index}`;
  return `${pointer}${suffix}`;
};

export const nodeIdOf = (node: DocAnyNode): string | undefined => {
  const attrs = (node as { attrs?: unknown }).attrs;
  if (!isPlainObject(attrs)) return undefined;
  return typeof attrs.nodeId === "string" ? attrs.nodeId : undefined;
};

export const assertNodeId = (value: unknown, pointer: string, nodeId?: string): string => {
  if (typeof value !== "string" || !DOC_NODE_ID_PATTERN.test(value)) {
    fail({
      reason: "invalid_node_id",
      pointer,
      ...(nodeId === undefined ? {} : { nodeId }),
      expected: "n_ followed by 32 lowercase hex characters",
    });
  }
  return value as string;
};

export const contentOf = (node: DocAnyNode): unknown[] | null => {
  const content = (node as { content?: unknown }).content;
  return Array.isArray(content) ? (content as unknown[]) : null;
};

export const arePathsEqual = (left: readonly number[], right: readonly number[]): boolean =>
  left.length === right.length && left.every((value, index) => value === right[index]);

export const isPathPrefix = (prefix: readonly number[], path: readonly number[]): boolean =>
  prefix.length <= path.length && prefix.every((value, index) => value === path[index]);

const nodeAtPath = (state: DocState, path: readonly number[]): LocatedNode | null => {
  if (!Array.isArray(path) || path.length === 0) return null;
  for (const index of path) {
    if (!Number.isSafeInteger(index) || index < 0) return null;
  }
  let parent: DocAnyNode = state.doc;
  let current: DocAnyNode | undefined;
  let nodeIndex = -1;
  const traversed: number[] = [];
  for (const index of path) {
    const content = contentOf(parent);
    if (content === null) return null;
    const child = content[index];
    if (child === undefined || typeof child !== "object" || child === null) return null;
    traversed.push(index);
    current = child as DocAnyNode;
    nodeIndex = index;
    parent = current;
  }
  if (current === undefined) return null;
  const actualParent = path.length === 1 ? state.doc : (nodeAtPath(state, path.slice(0, -1))?.node ?? null);
  const locatedNodeId = nodeIdOf(current);
  return {
    node: current,
    parent: actualParent,
    index: nodeIndex,
    path: [...path],
    ...(locatedNodeId === undefined ? {} : { nodeId: locatedNodeId }),
  };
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

export const locateNode = (state: DocState, ref: DocNodeRef): LocatedNode => {
  if (!isPlainObject(ref)) {
    fail({ reason: "invalid_arguments", pointer: "/ref", expected: "node reference" });
  }
  if ("nodeId" in ref) {
    const nodeId = assertNodeId((ref as { nodeId: unknown }).nodeId, "/nodeId");
    const found = nodeById(state.doc, nodeId, null, -1, []);
    if (found === null) return fail({ reason: "node_not_found", pointer: "/nodeId", nodeId });
    return found;
  }
  const path = (ref as { path?: unknown }).path;
  if (!Array.isArray(path) || path.length === 0) {
    return fail({
      reason: "position_out_of_bounds",
      pointer: "/path",
      expected: "non-empty array of content indices",
    });
  }
  const found = nodeAtPath(state, path as number[]);
  if (found === null) {
    return fail({ reason: "position_out_of_bounds", pointer: "/path", detail: { path } });
  }
  return found;
};

export const findNodeByPath = (state: DocState, path: readonly number[]): LocatedNode | null =>
  nodeAtPath(state, path);

export const findNodeById = (state: DocState, nodeId: string): LocatedNode | null =>
  nodeById(state.doc, nodeId, null, -1, []);

export const resolveContainer = (state: DocState, parent: DocParentRef): LocatedNode => {
  if (parent === "doc") {
    return { node: state.doc, parent: null, index: -1, path: [] };
  }
  if (!isPlainObject(parent)) {
    fail({ reason: "invalid_arguments", pointer: "/parent", expected: "doc or node reference" });
  }
  const located = locateNode(state, parent);
  if (contentOf(located.node) === null) {
    fail({
      reason: "invalid_arguments",
      pointer: "/parent",
      nodeId: located.nodeId,
      expected: "container node with content array",
    });
  }
  return located;
};

export const resolveDestination = (state: DocState, destination: DocDestination): ResolvedDestination => {
  if (!isPlainObject(destination)) {
    fail({ reason: "invalid_arguments", pointer: "/destination", expected: "destination object" });
  }
  if ("parent" in destination) {
    const container = resolveContainer(state, destination.parent as DocParentRef);
    const content = contentOf(container.node);
    if (content === null) {
      return fail({ reason: "invalid_arguments", pointer: "/destination/parent" });
    }
    const index = (destination as { index?: unknown }).index;
    if (!Number.isSafeInteger(index) || (index as number) < 0 || (index as number) > content.length) {
      return fail({
        reason: "position_out_of_bounds",
        pointer: "/destination/index",
        detail: { index, length: content.length },
      });
    }
    return {
      container: container.node,
      containerPath: container.path,
      ...(container.nodeId === undefined ? {} : { containerNodeId: container.nodeId }),
      index: index as number,
    };
  }
  if ("before" in destination || "after" in destination) {
    const before = "before" in destination;
    const siblingRef = (before ? destination.before : (destination as { after: unknown }).after) as DocNodeRef;
    const sibling = locateNode(state, siblingRef);
    if (sibling.parent === null) {
      return fail({ reason: "invalid_move", pointer: "/destination", detail: { reason: "root" } });
    }
    const parent = sibling.parent;
    const content = contentOf(parent);
    if (content === null) {
      return fail({ reason: "invalid_arguments", pointer: "/destination" });
    }
    const index = before ? sibling.index : sibling.index + 1;
    const parentPath = sibling.path.slice(0, -1);
    const parentNodeId = nodeIdOf(parent);
    return {
      container: parent,
      containerPath: parentPath,
      ...(parentNodeId === undefined ? {} : { containerNodeId: parentNodeId }),
      index,
    };
  }
  return fail({ reason: "invalid_arguments", pointer: "/destination", expected: "parent, before or after" });
};

export const parentReferenceOf = (state: DocState, containerPath: readonly number[]): DocParentRef => {
  if (containerPath.length === 0) return "doc";
  const parent = findNodeByPath(state, containerPath);
  if (parent === null) {
    return fail({ reason: "node_not_found", pointer: "/parent", detail: { path: containerPath } });
  }
  const nodeId = nodeIdOf(parent.node);
  if (nodeId === undefined) {
    return { path: [...containerPath] };
  }
  return { nodeId };
};

export const collectSubtreeNodeIds = (node: unknown): string[] => {
  const found: string[] = [];
  if (typeof node !== "object" || node === null) return found;
  const candidate = node as DocAnyNode;
  const foundId = nodeIdOf(candidate);
  if (foundId !== undefined) found.push(foundId);
  const content = contentOf(candidate);
  if (content !== null) {
    for (const child of content) found.push(...collectSubtreeNodeIds(child));
  }
  return found;
};

export const indexStateNodes = (state: DocState): StateNodeLocation[] => {
  const found: StateNodeLocation[] = [];
  const visit = (node: unknown, path: number[]): void => {
    if (typeof node !== "object" || node === null) return;
    const candidate = node as DocAnyNode;
    const nodeId = nodeIdOf(candidate);
    if (nodeId !== undefined) {
      found.push({ nodeId, path: [...path], pointer: pointerOfNodePath(path, "/attrs/nodeId") });
    }
    const content = contentOf(candidate);
    if (content === null) return;
    for (let index = 0; index < content.length; index += 1) {
      visit(content[index], [...path, index]);
    }
  };
  visit(state.doc, []);
  return found;
};

export const stateNodeIdSet = (state: DocState): Set<string> =>
  new Set(indexStateNodes(state).map((entry) => entry.nodeId));

export const pointerForNodeId = (state: DocState, nodeId: string): string => {
  const found = indexStateNodes(state).find((entry) => entry.nodeId === nodeId);
  return found?.pointer ?? "";
};

export const isTextBlockNode = (node: DocAnyNode): node is DocTextBlockNode =>
  node.type === "paragraph" || node.type === "heading";

export const textOfInlineContent = (content: readonly unknown[]): string => {
  let text = "";
  for (const child of content) {
    if (typeof child !== "object" || child === null) continue;
    const candidate = child as DocInsertableNode;
    if (candidate.type === "text") {
      text += (candidate as { text: string }).text;
      continue;
    }
    text += "\uFFFC";
  }
  return text;
};

export const textOfNode = (node: DocAnyNode): string => {
  if (isTextBlockNode(node)) return textOfInlineContent(contentOf(node) ?? []);
  if (node.type === "codeBlock") {
    const content = contentOf(node) ?? [];
    const first = content[0];
    if (typeof first !== "object" || first === null) return "";
    const text = (first as { text?: unknown }).text;
    return typeof text === "string" ? text : "";
  }
  return "";
};

export const docNodeText = (node: DocAnyNode): string => textOfNode(node);

export const isLowSurrogate = (code: number): boolean => code >= 0xdc00 && code <= 0xdfff;

export const isHighSurrogate = (code: number): boolean => code >= 0xd800 && code <= 0xdbff;

export const isTextBoundary = (text: string, offset: number): boolean => {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > text.length) return false;
  if (offset === 0 || offset === text.length) return true;
  return !(isHighSurrogate(text.charCodeAt(offset - 1)) && isLowSurrogate(text.charCodeAt(offset)));
};

export const validateStateOrThrow = (
  input: unknown,
  options: { tabId?: string; limits?: Partial<DocLimits> },
): DocState => {
  const validation = validateDocState(input, {
    ...(options.limits === undefined ? {} : { limits: options.limits }),
    ...(options.tabId === undefined ? {} : { tabId: options.tabId }),
  });
  if (!validation.ok) {
    return fail({
      code: validation.error.code === "unsupported_document_version" ? "unsupported_document_version" : "doc_invalid",
      reason: validation.error.reason,
      pointer: validation.error.pointer,
      ...(validation.error.nodeId === undefined ? {} : { nodeId: validation.error.nodeId }),
      ...(validation.error.expected === undefined ? {} : { expected: validation.error.expected }),
      ...(validation.error.detail === undefined ? {} : { detail: validation.error.detail }),
      validation: validation.error,
    });
  }
  return validation.value;
};

export const cloneInsertableNode = <T extends DocInsertableNode>(node: T): T => cloneJson(node);

export const documentContentOf = (state: DocState): unknown[] => {
  const content = contentOf(state.doc as DocDocument);
  if (content === null) return fail({ reason: "invalid_arguments", pointer: "/doc/content" });
  return content;
};
