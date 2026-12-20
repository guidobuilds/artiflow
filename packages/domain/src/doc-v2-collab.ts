import {
  DOC_V2_FORMAT_VERSION,
  DOC_V2_KIND,
  DOC_V2_SCHEMA_VERSION,
  canonicalJsonValue,
  generateUniqueDocV2NodeId,
  validateDocV2State,
  type DocV2State,
  type DocV2ValidationError,
} from "./doc-v2.ts";
import { cloneJson } from "./doc-v2-operations-tree.ts";

type LooseRecord = Record<string, unknown>;
type LooseNode = LooseRecord & { type: string; attrs?: LooseRecord; content?: LooseNode[] };

type NodeResult = { remote: LooseNode | null; local: LooseNode | null };

type MergeContext = {
  parentNodeId: string | null;
  baseIndex: number;
  localIndex: number;
  remoteIndex: number;
};

export type DocV2CollabConflict = {
  nodeId: string;
  kind: "text" | "node";
  blockType: string | null;
  base: LooseNode | null;
  local: LooseNode | null;
  remote: LooseNode | null;
  baseText: string;
  localText: string;
  remoteText: string;
  parentNodeId: string | null;
  baseIndex: number;
  localIndex: number | null;
  remoteIndex: number | null;
};

export type DocV2CollabMergeValue = {
  remotePreference: DocV2State;
  localPreference: DocV2State;
  conflicts: DocV2CollabConflict[];
};

export type DocV2CollabMergeResult =
  { ok: true; value: DocV2CollabMergeValue } | { ok: false; reason: string; pointer: string };

export type DocV2ConflictResolutionResult =
  { ok: true; value: DocV2State } | { ok: false; reason: string; pointer: string };

export type DocV2ConflictStripResult =
  | { ok: true; value: { syncState: DocV2State; conflicts: DocV2CollabConflict[] } }
  | { ok: false; reason: string; pointer: string };

const isRecord = (value: unknown): value is LooseRecord =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const nodeIdOf = (node: unknown): string | undefined => {
  if (!isRecord(node) || !isRecord(node.attrs)) return undefined;
  return typeof node.attrs.nodeId === "string" ? node.attrs.nodeId : undefined;
};

const contentOf = (node: LooseNode): LooseNode[] => (Array.isArray(node.content) ? (node.content as LooseNode[]) : []);

const same = (left: unknown, right: unknown): boolean => canonicalJsonValue(left) === canonicalJsonValue(right);

const sortedMarks = (marks: unknown): unknown[] => {
  if (!Array.isArray(marks)) return [];
  const order = ["bold", "italic", "underline", "strike", "highlight", "subscript", "superscript", "code", "link"];
  return [...marks]
    .filter((mark): mark is Record<string, unknown> => isRecord(mark) && typeof mark.type === "string")
    .sort((left, right) => order.indexOf(String(left.type)) - order.indexOf(String(right.type)))
    .map((mark) => {
      if (mark.type !== "link" || !isRecord(mark.attrs)) return { type: mark.type };
      return { type: "link", attrs: { href: mark.attrs.href, title: mark.attrs.title ?? null } };
    });
};

const normalizeNode = (node: unknown): LooseRecord => {
  if (!isRecord(node)) return {};
  const copy: LooseRecord = { ...node };
  if (copy.type === "text") {
    const marks = sortedMarks(copy.marks);
    if (marks.length === 0) delete copy.marks;
    else copy.marks = marks;
    return copy;
  }
  if (Array.isArray(copy.content)) {
    const children = copy.content.map((child) => normalizeNode(child));
    if (copy.type === "paragraph" || copy.type === "heading") {
      const merged: unknown[] = [];
      for (const child of children) {
        if (!isRecord(child) || child.type !== "text" || typeof child.text !== "string") {
          merged.push(child);
          continue;
        }
        const previous = merged[merged.length - 1];
        if (
          isRecord(previous) &&
          previous.type === "text" &&
          typeof previous.text === "string" &&
          same(previous.marks ?? [], child.marks ?? [])
        ) {
          previous.text = `${previous.text}${child.text}`;
          continue;
        }
        merged.push(child);
      }
      copy.content = merged;
    } else {
      copy.content = children;
    }
  }
  return copy;
};

const toLooseNode = (value: unknown): LooseNode => {
  if (!isRecord(value) || typeof value.type !== "string") throw new Error("invalid doc-v2 node");
  const node: LooseNode = { type: value.type };
  if (isRecord(value.attrs)) node.attrs = cloneJson(value.attrs);
  if (Array.isArray(value.content)) {
    node.content = value.content.map((child) => {
      if (!isRecord(child) || typeof child.type !== "string") throw new Error("invalid doc-v2 child node");
      return toLooseNode(child);
    });
  }
  if (typeof value.text === "string") node.text = value.text;
  if (Array.isArray(value.marks)) node.marks = cloneJson(value.marks);
  return node;
};

const toLooseDoc = (doc: DocV2State["doc"]): LooseNode => ({
  type: "doc",
  attrs: { schemaVersion: doc.attrs.schemaVersion },
  content: doc.content.map((child) => toLooseNode(child)),
});

export const docV2NodesEqual = (left: unknown, right: unknown): boolean =>
  same(normalizeNode(left), normalizeNode(right));

const nodeText = (node: unknown): string => {
  if (!isRecord(node)) return "";
  if (node.type === "text") return typeof node.text === "string" ? node.text : "";
  if (node.type === "hardBreak") return "\n";
  if (node.type === "mathInline" || node.type === "internalRef") {
    if (node.type === "mathInline" && isRecord(node.attrs)) return String(node.attrs.source ?? "");
    if (node.type === "internalRef" && isRecord(node.attrs)) return String(node.attrs.label ?? "");
    return "";
  }
  if (node.type === "date") {
    if (!isRecord(node.attrs)) return "";
    const start = String(node.attrs.start ?? "");
    const end = typeof node.attrs.end === "string" ? node.attrs.end : null;
    return end === null || end === start ? start : `${start} – ${end}`;
  }
  if (node.type === "mention") return isRecord(node.attrs) ? String(node.attrs.label ?? "") : "";
  if (node.type === "localSelect") {
    if (!isRecord(node.attrs) || !Array.isArray(node.attrs.values)) return "";
    return node.attrs.values.map((value) => String(value)).join(", ");
  }
  if (node.type === "codeBlock") {
    const content = Array.isArray(node.content) ? node.content : [];
    return content.map((child) => (isRecord(child) && typeof child.text === "string" ? child.text : "")).join("");
  }
  if (Array.isArray(node.content)) return node.content.map((child) => nodeText(child)).join("");
  if (isRecord(node.attrs) && typeof node.attrs.source === "string") return node.attrs.source;
  return "";
};

const nodeAttrs = (node: LooseNode): LooseRecord =>
  isRecord(node.attrs) ? (cloneJson(node.attrs) as LooseRecord) : {};

const attrsEqual = (left: LooseNode, right: LooseNode): boolean => same(nodeAttrs(left), nodeAttrs(right));

const CONTAINER_TYPES = new Set([
  "doc",
  "blockquote",
  "callout",
  "toggle",
  "bulletList",
  "orderedList",
  "listItem",
  "taskList",
  "taskItem",
  "table",
  "tableRow",
  "tableCell",
  "tableHeader",
]);

const TEXT_BLOCK_TYPES = new Set(["paragraph", "heading"]);

const defaultRandomBytes = (length: number): Uint8Array => {
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  return bytes;
};

const mintTaken = (states: readonly DocV2State[], randomBytes?: (length: number) => Uint8Array): (() => string) => {
  const taken = new Set<string>();
  const visit = (node: unknown): void => {
    if (!isRecord(node)) return;
    const id = nodeIdOf(node);
    if (id !== undefined) taken.add(id);
    if (Array.isArray(node.content)) for (const child of node.content) visit(child);
  };
  for (const state of states) visit(state.doc);
  return (): string => {
    const candidate = generateUniqueDocV2NodeId(taken, randomBytes ?? defaultRandomBytes);
    taken.add(candidate);
    return candidate;
  };
};

const validateState = (
  content: LooseNode[],
  tabId: string | undefined,
): { ok: true; value: DocV2State } | { ok: false; reason: string; pointer: string } => {
  const validated = validateDocV2State(
    {
      formatVersion: DOC_V2_FORMAT_VERSION,
      kind: DOC_V2_KIND,
      doc: { type: "doc", attrs: { schemaVersion: DOC_V2_SCHEMA_VERSION }, content },
    },
    tabId === undefined ? {} : { tabId },
  );
  if (!validated.ok) {
    const error: DocV2ValidationError = validated.error;
    return { ok: false, reason: error.reason, pointer: error.pointer };
  }
  return { ok: true, value: validated.value };
};

type LocatedNode = { parent: LooseNode; parentId: string | null; index: number; node: LooseNode };

export const findDocV2NodeById = (state: DocV2State, nodeId: string): LocatedNode | null => {
  const root = toLooseDoc(state.doc);
  const visit = (node: LooseNode, parent: LooseNode, parentId: string | null, index: number): LocatedNode | null => {
    if (nodeIdOf(node) === nodeId) return { parent, parentId, index, node };
    const children = contentOf(node);
    for (let childIndex = 0; childIndex < children.length; childIndex += 1) {
      const child = children[childIndex] as LooseNode;
      const found = visit(child, node, nodeIdOf(node) ?? parentId, childIndex);
      if (found !== null) return found;
    }
    return null;
  };
  const children = contentOf(root);
  for (let index = 0; index < children.length; index += 1) {
    const found = visit(children[index] as LooseNode, root, null, index);
    if (found !== null) return found;
  }
  return null;
};

const childMaps = (node: LooseNode): Map<string, LooseNode> => {
  const map = new Map<string, LooseNode>();
  for (const child of contentOf(node)) {
    const id = nodeIdOf(child);
    if (id !== undefined) map.set(id, child);
  }
  return map;
};

const childIds = (node: LooseNode): string[] => {
  const ids: string[] = [];
  for (const child of contentOf(node)) {
    const id = nodeIdOf(child);
    if (id !== undefined) ids.push(id);
  }
  return ids;
};

const relativeOrderChanged = (baseIds: readonly string[], sideIds: readonly string[]): boolean => {
  const baseSet = new Set(baseIds);
  const filteredBase = baseIds.filter((id) => sideIds.includes(id));
  const filteredSide = sideIds.filter((id) => baseSet.has(id));
  return filteredBase.length !== filteredSide.length || filteredBase.some((id, index) => id !== filteredSide[index]);
};

const mergeOrder = (
  baseIds: readonly string[],
  localIds: readonly string[],
  remoteIds: readonly string[],
  presentIds: ReadonlySet<string>,
): string[] => {
  const localReordered = relativeOrderChanged(baseIds, localIds);
  const remoteReordered = relativeOrderChanged(baseIds, remoteIds);
  const primary = localReordered && !remoteReordered ? localIds : remoteIds;
  const secondary = localReordered && !remoteReordered ? remoteIds : localIds;
  const ordered: string[] = [];
  for (const id of primary) {
    if (presentIds.has(id) && !ordered.includes(id)) ordered.push(id);
  }
  for (let index = 0; index < secondary.length; index += 1) {
    const id = secondary[index] as string;
    if (!presentIds.has(id) || ordered.includes(id)) continue;
    let insertAt = -1;
    for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
      const position = ordered.indexOf(secondary[cursor] as string);
      if (position >= 0) {
        insertAt = position + 1;
        break;
      }
    }
    if (insertAt < 0) {
      for (let cursor = index + 1; cursor < secondary.length; cursor += 1) {
        const position = ordered.indexOf(secondary[cursor] as string);
        if (position >= 0) {
          insertAt = position;
          break;
        }
      }
    }
    if (insertAt < 0) insertAt = ordered.length;
    ordered.splice(insertAt, 0, id);
  }
  return ordered;
};

const mergeNode = (
  baseNode: LooseNode | null,
  localNode: LooseNode | null,
  remoteNode: LooseNode | null,
  context: MergeContext,
  conflicts: DocV2CollabConflict[],
): NodeResult => {
  const localSameBase =
    baseNode === null ? localNode === null : localNode !== null && docV2NodesEqual(localNode, baseNode);
  const remoteSameBase =
    baseNode === null ? remoteNode === null : remoteNode !== null && docV2NodesEqual(remoteNode, baseNode);
  if (
    (localNode === null && remoteNode === null) ||
    (localNode !== null && remoteNode !== null && docV2NodesEqual(localNode, remoteNode))
  ) {
    const clone = remoteNode === null ? null : (cloneJson(remoteNode) as LooseNode);
    return { remote: clone, local: clone === null ? null : (cloneJson(clone) as LooseNode) };
  }
  if (localSameBase) {
    const clone = remoteNode === null ? null : (cloneJson(remoteNode) as LooseNode);
    return { remote: clone, local: clone === null ? null : (cloneJson(clone) as LooseNode) };
  }
  if (remoteSameBase) {
    const clone = localNode === null ? null : (cloneJson(localNode) as LooseNode);
    return { remote: clone === null ? null : (cloneJson(clone) as LooseNode), local: clone };
  }
  const identity = nodeIdOf(localNode) ?? nodeIdOf(remoteNode) ?? nodeIdOf(baseNode);
  if (identity === undefined) throw new Error("doc-v2 node identity missing");
  const recordConflict = (kind: "text" | "node"): NodeResult => {
    const baseClone = baseNode === null ? null : (cloneJson(baseNode) as LooseNode);
    const localClone = localNode === null ? null : (cloneJson(localNode) as LooseNode);
    const remoteClone = remoteNode === null ? null : (cloneJson(remoteNode) as LooseNode);
    conflicts.push({
      nodeId: identity,
      kind,
      blockType: (localNode ?? remoteNode ?? baseNode)?.type ?? null,
      base: baseClone,
      local: localClone,
      remote: remoteClone,
      baseText: nodeText(baseClone),
      localText: nodeText(localClone),
      remoteText: nodeText(remoteClone),
      parentNodeId: context.parentNodeId,
      baseIndex: context.baseIndex,
      localIndex: context.localIndex < 0 ? null : context.localIndex,
      remoteIndex: context.remoteIndex < 0 ? null : context.remoteIndex,
    });
    return { remote: remoteClone, local: localClone };
  };
  if (localNode === null || remoteNode === null) return recordConflict("node");
  if (localNode.type !== remoteNode.type) return recordConflict("node");
  if (TEXT_BLOCK_TYPES.has(localNode.type)) return recordConflict("text");
  if (!CONTAINER_TYPES.has(localNode.type)) return recordConflict("node");
  if (baseNode !== null && !CONTAINER_TYPES.has(baseNode.type)) return recordConflict("node");
  const localAttrs = nodeAttrs(localNode);
  const remoteAttrs = nodeAttrs(remoteNode);
  let mergedAttrs: LooseRecord;
  if (attrsEqual(localNode, remoteNode)) mergedAttrs = localAttrs;
  else if (baseNode !== null && attrsEqual(localNode, baseNode)) mergedAttrs = remoteAttrs;
  else if (baseNode !== null && attrsEqual(remoteNode, baseNode)) mergedAttrs = localAttrs;
  else return recordConflict("node");
  const baseChildren = baseNode === null ? [] : contentOf(baseNode);
  const localChildren = contentOf(localNode);
  const remoteChildren = contentOf(remoteNode);
  const baseMap = childMaps({ ...baseNode, type: baseNode?.type ?? localNode.type, content: baseChildren });
  const localMap = childMaps({ ...localNode, content: localChildren });
  const remoteMap = childMaps({ ...remoteNode, content: remoteChildren });
  const ids = new Set<string>([...baseMap.keys(), ...localMap.keys(), ...remoteMap.keys()]);
  const results = new Map<string, NodeResult>();
  const present = new Set<string>();
  const childConflicts: DocV2CollabConflict[] = [];
  for (const id of ids) {
    const baseChild = baseMap.get(id) ?? null;
    const localChild = localMap.get(id) ?? null;
    const remoteChild = remoteMap.get(id) ?? null;
    const childContext: MergeContext = {
      parentNodeId: identity,
      baseIndex: baseChild === null ? -1 : baseChildren.findIndex((child) => nodeIdOf(child) === id),
      localIndex: localChild === null ? -1 : localChildren.findIndex((child) => nodeIdOf(child) === id),
      remoteIndex: remoteChild === null ? -1 : remoteChildren.findIndex((child) => nodeIdOf(child) === id),
    };
    const result = mergeNode(baseChild, localChild, remoteChild, childContext, childConflicts);
    if (result.remote !== null || result.local !== null) present.add(id);
    results.set(id, result);
  }
  const order = mergeOrder(
    childIds({ ...baseNode, type: baseNode?.type ?? localNode.type, content: baseChildren }),
    childIds({ ...localNode, content: localChildren }),
    childIds({ ...remoteNode, content: remoteChildren }),
    present,
  );
  for (const conflict of childConflicts) conflicts.push(conflict);
  const remotePrefChildren: LooseNode[] = [];
  const localPrefChildren: LooseNode[] = [];
  for (const id of order) {
    const result = results.get(id);
    if (result === undefined) continue;
    if (result.remote !== null) remotePrefChildren.push(result.remote);
    if (result.local !== null) localPrefChildren.push(result.local);
  }
  const remoteCopy = cloneJson(remoteNode) as LooseNode;
  remoteCopy.attrs = cloneJson(mergedAttrs) as LooseRecord;
  remoteCopy.content = remotePrefChildren;
  const localCopy = cloneJson(localNode) as LooseNode;
  localCopy.attrs = cloneJson(mergedAttrs) as LooseRecord;
  localCopy.content = localPrefChildren;
  return { remote: remoteCopy, local: localCopy };
};

export function mergeDocV2States(input: {
  base: DocV2State;
  local: DocV2State;
  remote: DocV2State;
  tabId?: string;
}): DocV2CollabMergeResult {
  const baseValid = validateDocV2State(input.base, input.tabId === undefined ? {} : { tabId: input.tabId });
  if (!baseValid.ok) return { ok: false, reason: baseValid.error.reason, pointer: baseValid.error.pointer };
  const localValid = validateDocV2State(input.local, input.tabId === undefined ? {} : { tabId: input.tabId });
  if (!localValid.ok) return { ok: false, reason: localValid.error.reason, pointer: localValid.error.pointer };
  const remoteValid = validateDocV2State(input.remote, input.tabId === undefined ? {} : { tabId: input.tabId });
  if (!remoteValid.ok) return { ok: false, reason: remoteValid.error.reason, pointer: remoteValid.error.pointer };
  const baseDoc = toLooseDoc(baseValid.value.doc);
  const localDoc = toLooseDoc(localValid.value.doc);
  const remoteDoc = toLooseDoc(remoteValid.value.doc);
  const conflicts: DocV2CollabConflict[] = [];
  const baseChildren = contentOf(baseDoc);
  const localChildren = contentOf(localDoc);
  const remoteChildren = contentOf(remoteDoc);
  const baseMap = childMaps(baseDoc);
  const localMap = childMaps(localDoc);
  const remoteMap = childMaps(remoteDoc);
  const ids = new Set<string>([...baseMap.keys(), ...localMap.keys(), ...remoteMap.keys()]);
  const results = new Map<string, NodeResult>();
  const present = new Set<string>();
  for (const id of ids) {
    const baseChild = baseMap.get(id) ?? null;
    const localChild = localMap.get(id) ?? null;
    const remoteChild = remoteMap.get(id) ?? null;
    const result = mergeNode(
      baseChild,
      localChild,
      remoteChild,
      {
        parentNodeId: null,
        baseIndex: baseChild === null ? -1 : baseChildren.findIndex((child) => nodeIdOf(child) === id),
        localIndex: localChild === null ? -1 : localChildren.findIndex((child) => nodeIdOf(child) === id),
        remoteIndex: remoteChild === null ? -1 : remoteChildren.findIndex((child) => nodeIdOf(child) === id),
      },
      conflicts,
    );
    if (result.remote !== null || result.local !== null) present.add(id);
    results.set(id, result);
  }
  const order = mergeOrder(childIds(baseDoc), childIds(localDoc), childIds(remoteDoc), present);
  const remoteContent: LooseNode[] = [];
  const localContent: LooseNode[] = [];
  for (const id of order) {
    const result = results.get(id);
    if (result === undefined) continue;
    if (result.remote !== null) remoteContent.push(result.remote);
    if (result.local !== null) localContent.push(result.local);
  }
  const remoteState = validateState(remoteContent, input.tabId);
  if (!remoteState.ok) return remoteState;
  const localState = validateState(localContent, input.tabId);
  if (!localState.ok) return localState;
  return {
    ok: true,
    value: {
      remotePreference: remoteState.value,
      localPreference: localState.value,
      conflicts,
    },
  };
}

const insertAtParent = (root: LooseNode, parentNodeId: string | null, index: number, node: LooseNode): void => {
  let parent: LooseNode = root;
  if (parentNodeId !== null) {
    const found = findDocV2NodeInRoot(root, parentNodeId);
    if (found === null) throw new Error("conflict_parent_missing");
    parent = found.node;
  }
  if (!Array.isArray(parent.content)) parent.content = [];
  const content = parent.content as LooseNode[];
  const clamped = Math.max(0, Math.min(content.length, index));
  content.splice(clamped, 0, node);
};

const removeById = (root: LooseNode, nodeId: string): boolean => {
  const found = findDocV2NodeInRoot(root, nodeId);
  if (found === null) return false;
  const content = contentOf(found.parent);
  content.splice(found.index, 1);
  found.parent.content = content;
  return true;
};

const findDocV2NodeInRoot = (
  root: LooseNode,
  nodeId: string,
): { parent: LooseNode; parentId: string | null; index: number; node: LooseNode } | null => {
  const visit = (node: LooseNode, parentId: string | null, index: number, parent: LooseNode): LocatedNode | null => {
    if (nodeIdOf(node) === nodeId) return { parent, parentId, index, node };
    const children = contentOf(node);
    for (let childIndex = 0; childIndex < children.length; childIndex += 1) {
      const child = children[childIndex] as LooseNode;
      const found = visit(child, nodeIdOf(node) ?? parentId, childIndex, node);
      if (found !== null) return found;
    }
    return null;
  };
  const children = contentOf(root);
  for (let index = 0; index < children.length; index += 1) {
    const child = children[index] as LooseNode;
    const found = visit(child, null, index, root);
    if (found !== null) return found;
  }
  return null;
};

const remapCopy = (node: LooseNode, mint: () => string): LooseNode => {
  const map = new Map<string, string>();
  const clone = cloneJson(node) as LooseNode;
  const assign = (current: LooseNode): void => {
    const id = nodeIdOf(current);
    if (id !== undefined) {
      const next = mint();
      map.set(id, next);
      current.attrs = { ...nodeAttrs(current), nodeId: next };
    }
    for (const child of contentOf(current)) assign(child);
  };
  assign(clone);
  const rewrite = (current: LooseNode): void => {
    if (current.type === "internalRef" && isRecord(current.attrs)) {
      const target = current.attrs.targetNodeId;
      if (typeof target === "string" && map.has(target)) current.attrs.targetNodeId = map.get(target);
    }
    for (const child of contentOf(current)) rewrite(child);
  };
  rewrite(clone);
  return clone;
};

export function resolveDocV2ConflictsKeepBoth(input: {
  state: DocV2State;
  conflicts: readonly DocV2CollabConflict[];
  tabId?: string;
  mintNodeId?: () => string;
}): DocV2ConflictResolutionResult {
  const validated = validateDocV2State(input.state, input.tabId === undefined ? {} : { tabId: input.tabId });
  if (!validated.ok) return { ok: false, reason: validated.error.reason, pointer: validated.error.pointer };
  const root = toLooseDoc(validated.value.doc);
  const mint = input.mintNodeId ?? mintTaken([input.state]);
  for (const conflict of input.conflicts) {
    if (conflict.local === null) continue;
    const localCopy = remapCopy(conflict.local, mint);
    const remoteLocated = findDocV2NodeInRoot(root, conflict.nodeId);
    if (remoteLocated !== null) {
      const content = contentOf(remoteLocated.parent);
      content.splice(remoteLocated.index + 1, 0, localCopy);
      remoteLocated.parent.content = content;
      continue;
    }
    const index = conflict.remoteIndex ?? conflict.baseIndex;
    insertAtParent(root, conflict.parentNodeId, Math.max(0, index), localCopy);
  }
  const result = validateState(contentOf(root), input.tabId);
  return result.ok ? { ok: true, value: result.value } : result;
}

const overlayConflicts = (
  state: DocV2State,
  conflicts: readonly DocV2CollabConflict[],
  tabId: string | undefined,
): { ok: true; value: DocV2State } | { ok: false; reason: string; pointer: string } => {
  const root = toLooseDoc(state.doc);
  for (const conflict of conflicts) {
    const existing = findDocV2NodeInRoot(root, conflict.nodeId);
    if (conflict.local === null) {
      if (existing !== null) removeById(root, conflict.nodeId);
      continue;
    }
    if (existing !== null) {
      existing.parent.content = contentOf(existing.parent).map((child, index) =>
        index === existing.index ? (cloneJson(conflict.local) as LooseNode) : child,
      );
      continue;
    }
    insertAtParent(
      root,
      conflict.parentNodeId,
      Math.max(0, conflict.remoteIndex ?? conflict.baseIndex),
      cloneJson(conflict.local) as LooseNode,
    );
  }
  return validateState(contentOf(root), tabId);
};

export function applyDocV2ConflictDrafts(input: {
  state: DocV2State;
  conflicts: readonly DocV2CollabConflict[];
  tabId?: string;
}): DocV2ConflictResolutionResult {
  return overlayConflicts(input.state, input.conflicts, input.tabId);
}

export function stripDocV2ConflictDrafts(input: {
  editorState: DocV2State;
  syncState: DocV2State;
  conflicts: readonly DocV2CollabConflict[];
  tabId?: string;
}): DocV2ConflictStripResult {
  const editorValid = validateDocV2State(input.editorState, input.tabId === undefined ? {} : { tabId: input.tabId });
  if (!editorValid.ok) return { ok: false, reason: editorValid.error.reason, pointer: editorValid.error.pointer };
  const syncValid = validateDocV2State(input.syncState, input.tabId === undefined ? {} : { tabId: input.tabId });
  if (!syncValid.ok) return { ok: false, reason: syncValid.error.reason, pointer: syncValid.error.pointer };
  const root = toLooseDoc(editorValid.value.doc);
  const updatedConflicts: DocV2CollabConflict[] = [];
  for (const conflict of input.conflicts) {
    const inEditor = findDocV2NodeInRoot(root, conflict.nodeId);
    const localNode = inEditor === null ? null : (cloneJson(inEditor.node) as LooseNode);
    const remoteInSync = findDocV2NodeInRoot(toLooseDoc(syncValid.value.doc), conflict.nodeId);
    const updated: DocV2CollabConflict = {
      ...conflict,
      local: localNode,
      localText: nodeText(localNode),
      remote: remoteInSync === null ? null : (cloneJson(remoteInSync.node) as LooseNode),
      remoteText: nodeText(remoteInSync?.node ?? null),
      remoteIndex: remoteInSync === null ? null : remoteInSync.index,
      localIndex: inEditor === null ? null : inEditor.index,
    };
    updatedConflicts.push(updated);
    if (remoteInSync === null) {
      if (inEditor !== null) removeById(root, conflict.nodeId);
      continue;
    }
    const remoteNode = cloneJson(remoteInSync.node) as LooseNode;
    if (inEditor !== null) {
      inEditor.parent.content = contentOf(inEditor.parent).map((child, index) =>
        index === inEditor.index ? remoteNode : child,
      );
      continue;
    }
    insertAtParent(root, conflict.parentNodeId, Math.max(0, remoteInSync.index), remoteNode);
  }
  const result = validateState(contentOf(root), input.tabId);
  if (!result.ok) return result;
  return { ok: true, value: { syncState: result.value, conflicts: updatedConflicts } };
}

export function extractDocV2BlockText(node: unknown): string {
  return nodeText(node);
}
