import { DOC_NODE_ID_PATTERN, type DocState } from "@artiflow/domain/doc";
import { applyDocOperations, type DocTabOperation } from "@artiflow/domain/doc-operations";

export type DocProvenanceSegment = {
  roots: string[];
  length: number;
};

export type DocProvenance = {
  version: 1;
  nodes: Record<string, DocProvenanceSegment[]>;
};

type LooseNode = Record<string, unknown> & { type?: unknown; content?: unknown };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const emptyDocProvenance = (): DocProvenance => ({ version: 1, nodes: {} });

export const rootsKey = (roots: readonly string[]): string => [...roots].sort().join(",");

const UNOWNED_ROOT = "unowned";
const isProvenanceRoot = (value: unknown): value is string =>
  typeof value === "string" && (value === UNOWNED_ROOT || DOC_NODE_ID_PATTERN.test(value));
const unownedSegments = (): DocProvenanceSegment[] => [{ roots: [UNOWNED_ROOT], length: 0 }];

const collapseSegments = (segments: readonly DocProvenanceSegment[]): DocProvenanceSegment[] => {
  const out: DocProvenanceSegment[] = [];
  let unowned = false;
  for (const segment of segments) {
    if (!Number.isSafeInteger(segment.length) || segment.length < 0) continue;
    const roots = [...new Set(segment.roots)];
    if (roots.length === 0) continue;
    if (segment.length === 0) {
      if (roots.includes(UNOWNED_ROOT)) unowned = true;
      continue;
    }
    const previous = out[out.length - 1];
    if (previous !== undefined && rootsKey(previous.roots) === rootsKey(roots)) {
      previous.length += segment.length;
      continue;
    }
    out.push({ roots, length: segment.length });
  }
  if (out.length === 0 && unowned) return unownedSegments();
  return out;
};

export function normalizeDocProvenance(value: unknown): DocProvenance {
  if (!isRecord(value) || value.version !== 1 || !isRecord(value.nodes)) return emptyDocProvenance();
  const nodes: Record<string, DocProvenanceSegment[]> = {};
  for (const [nodeId, raw] of Object.entries(value.nodes)) {
    if (!DOC_NODE_ID_PATTERN.test(nodeId) || !Array.isArray(raw)) continue;
    const segments: DocProvenanceSegment[] = [];
    for (const candidate of raw) {
      if (!isRecord(candidate) || !Array.isArray(candidate.roots)) continue;
      if (typeof candidate.length !== "number" || !Number.isSafeInteger(candidate.length) || candidate.length < 0)
        continue;
      const roots = candidate.roots.filter(isProvenanceRoot);
      if (roots.length === 0) continue;
      if (candidate.length === 0 && !roots.includes(UNOWNED_ROOT)) continue;
      segments.push({ roots: [...new Set(roots)].sort(), length: candidate.length });
    }
    const collapsed = collapseSegments(segments);
    if (collapsed.length > 0) nodes[nodeId] = collapsed;
  }
  return { version: 1, nodes };
}

const nodeIdOf = (node: unknown): string | null => {
  if (!isRecord(node) || !isRecord(node.attrs)) return null;
  return typeof node.attrs.nodeId === "string" ? node.attrs.nodeId : null;
};

const findNode = (state: DocState, nodeId: string): LooseNode | null => {
  const visit = (node: unknown): LooseNode | null => {
    if (!isRecord(node)) return null;
    if (nodeIdOf(node) === nodeId) return node as LooseNode;
    if (!Array.isArray(node.content)) return null;
    for (const child of node.content) {
      const found = visit(child);
      if (found !== null) return found;
    }
    return null;
  };
  return visit(state.doc);
};

const findLocatedNode = (
  state: DocState,
  nodeId: string,
): { node: LooseNode; parent: LooseNode | null; index: number } | null => {
  const visit = (
    node: LooseNode,
    parent: LooseNode | null,
    index: number,
  ): {
    node: LooseNode;
    parent: LooseNode | null;
    index: number;
  } | null => {
    if (nodeIdOf(node) === nodeId) return { node, parent, index };
    if (!Array.isArray(node.content)) return null;
    for (let childIndex = 0; childIndex < node.content.length; childIndex += 1) {
      const child = node.content[childIndex];
      if (!isRecord(child)) continue;
      const found = visit(child as LooseNode, node, childIndex);
      if (found !== null) return found;
    }
    return null;
  };
  return visit(state.doc as LooseNode, null, -1);
};

type LocatedProvenanceNode = { node: LooseNode; parent: LooseNode | null; index: number };

const resolveLocatedNode = (state: DocState, ref: unknown): LocatedProvenanceNode | null => {
  if (!isRecord(ref)) return null;
  if (typeof ref.nodeId === "string") return findLocatedNode(state, ref.nodeId);
  if (!Array.isArray(ref.path) || ref.path.length === 0) return null;
  if (ref.path.some((entry) => !Number.isSafeInteger(entry) || (entry as number) < 0)) return null;
  let current: unknown = state.doc;
  let parent: LooseNode | null = null;
  let index = -1;
  for (const entry of ref.path as number[]) {
    if (!isRecord(current) || !Array.isArray(current.content)) return null;
    parent = current as LooseNode;
    index = entry;
    current = current.content[entry];
    if (!isRecord(current)) return null;
  }
  return { node: current as LooseNode, parent, index };
};

const resolveDestinationParent = (state: DocState, destination: unknown): LooseNode | null => {
  if (!isRecord(destination)) return null;
  if ("parent" in destination) {
    const parent = destination.parent;
    if (parent === "doc") return state.doc as LooseNode;
    const parentId = resolveNodeId(state, parent);
    return parentId === null ? null : findNode(state, parentId);
  }
  if ("before" in destination || "after" in destination) {
    const sibling = resolveLocatedNode(state, "before" in destination ? destination.before : destination.after);
    return sibling?.parent ?? null;
  }
  return null;
};

const resolveNodeId = (state: DocState, ref: unknown): string | null => {
  if (!isRecord(ref)) return null;
  if (typeof ref.nodeId === "string") return ref.nodeId;
  if (!Array.isArray(ref.path) || ref.path.length === 0) return null;
  if (ref.path.some((entry) => !Number.isSafeInteger(entry) || (entry as number) < 0)) return null;
  let current: unknown = state.doc;
  for (const index of ref.path as number[]) {
    if (!isRecord(current) || !Array.isArray(current.content)) return null;
    current = current.content[index];
  }
  return nodeIdOf(current);
};

const inlineProjectionLength = (content: unknown): number => {
  if (!Array.isArray(content)) return 0;
  let total = 0;
  for (const child of content) {
    if (!isRecord(child)) continue;
    if (child.type === "text" && typeof child.text === "string") total += child.text.length;
    else total += 1;
  }
  return total;
};

const unitLengthOf = (node: unknown): number => {
  if (!isRecord(node)) return 0;
  if (node.type === "paragraph" || node.type === "heading") return inlineProjectionLength(node.content);
  if (node.type === "codeBlock") {
    const content = Array.isArray(node.content) ? node.content : [];
    return content.map((child) => (isRecord(child) && typeof child.text === "string" ? child.text : "")).join("")
      .length;
  }
  return Array.isArray(node.content) ? node.content.length : 0;
};

const defaultSegment = (nodeId: string, length: number): DocProvenanceSegment[] => [{ roots: [nodeId], length }];

const segmentsFor = (
  nodes: Readonly<Record<string, DocProvenanceSegment[]>>,
  node: LooseNode | null,
  nodeId: string,
): DocProvenanceSegment[] => {
  const length = node === null ? 0 : unitLengthOf(node);
  const stored = nodes[nodeId];
  if (stored === undefined || stored.length === 0) return defaultSegment(nodeId, length);
  const total = stored.reduce((sum, segment) => sum + segment.length, 0);
  if (total === length) return stored.map((segment) => ({ roots: [...segment.roots], length: segment.length }));
  const roots = [...new Set(stored.flatMap((segment) => segment.roots))].sort();
  if (length === 0) return [{ roots, length: 0 }];
  return [{ roots, length }];
};

const sameRoots = (roots: readonly string[], nodeId: string): boolean => roots.length === 1 && roots[0] === nodeId;

const setNodeSegments = (
  nodes: Record<string, DocProvenanceSegment[]>,
  nodeId: string,
  segments: readonly DocProvenanceSegment[],
): void => {
  const collapsed = collapseSegments(segments);
  if (collapsed.length === 0) {
    delete nodes[nodeId];
    return;
  }
  if (collapsed.length === 1 && collapsed[0]!.length > 0 && sameRoots(collapsed[0]!.roots, nodeId)) {
    delete nodes[nodeId];
    return;
  }
  nodes[nodeId] = collapsed;
};

const splitSegments = (
  segments: readonly DocProvenanceSegment[],
  leftLength: number,
): { left: DocProvenanceSegment[]; right: DocProvenanceSegment[] } => {
  const left: DocProvenanceSegment[] = [];
  const right: DocProvenanceSegment[] = [];
  let remaining = leftLength;
  for (const segment of segments) {
    if (remaining <= 0) {
      right.push({ roots: [...segment.roots], length: segment.length });
      continue;
    }
    if (remaining >= segment.length) {
      left.push({ roots: [...segment.roots], length: segment.length });
      remaining -= segment.length;
      continue;
    }
    left.push({ roots: [...segment.roots], length: remaining });
    right.push({ roots: [...segment.roots], length: segment.length - remaining });
    remaining = 0;
  }
  return { left: collapseSegments(left), right: collapseSegments(right) };
};

const splitPartSegments = (
  segments: readonly DocProvenanceSegment[],
  length: number,
  fallbackRoot: string,
): DocProvenanceSegment[] => {
  if (length === 0) return unownedSegments();
  const total = segments.reduce((sum, segment) => sum + segment.length, 0);
  if (segments.length > 0 && total === length) {
    return segments.map((segment) => ({ roots: [...segment.roots], length: segment.length }));
  }
  const roots = segments.length > 0 ? segments.flatMap((segment) => segment.roots) : [fallbackRoot];
  const distinct = [...new Set(roots)].sort();
  return [{ roots: distinct.length > 0 ? distinct : [fallbackRoot], length }];
};

const recomputeNodeSegments = (
  nodes: Record<string, DocProvenanceSegment[]>,
  beforeNode: LooseNode,
  afterNode: LooseNode,
  nodeId: string,
): void => {
  const previous = segmentsFor(nodes, beforeNode, nodeId);
  const distinct = [...new Set(previous.flatMap((segment) => segment.roots))].sort();
  const unowned = distinct.includes(UNOWNED_ROOT);
  const roots = distinct.length === 0 ? [nodeId] : distinct;
  const length = unitLengthOf(afterNode);
  setNodeSegments(nodes, nodeId, length === 0 ? (unowned ? unownedSegments() : []) : [{ roots, length }]);
};

const applyOperationProvenance = (
  nodes: Record<string, DocProvenanceSegment[]>,
  before: DocState,
  after: DocState,
  op: DocTabOperation,
): void => {
  if (op.op === "split_node") {
    const targetId = resolveNodeId(before, op.target);
    if (targetId === null) return;
    const targetBefore = findNode(before, targetId);
    const targetAfter = findNode(after, targetId);
    const createdAfter = findNode(after, op.newNodeId);
    if (targetBefore === null) return;
    const previous = segmentsFor(nodes, targetBefore, targetId);
    const leftLength = targetAfter === null ? 0 : unitLengthOf(targetAfter);
    const rightLength = createdAfter === null ? 0 : unitLengthOf(createdAfter);
    const parts = splitSegments(previous, leftLength);
    setNodeSegments(nodes, targetId, splitPartSegments(parts.left, leftLength, targetId));
    setNodeSegments(nodes, op.newNodeId, splitPartSegments(parts.right, rightLength, op.newNodeId));
    return;
  }
  if (op.op === "merge_nodes") {
    const targetId = resolveNodeId(before, op.target);
    if (targetId === null) return;
    const located = findLocatedNode(before, targetId);
    if (located === null || located.parent === null || !Array.isArray(located.parent.content)) return;
    const otherIndex = located.index + (op.direction === "next" ? 1 : -1);
    const otherRaw = located.parent.content[otherIndex];
    const otherId = nodeIdOf(otherRaw);
    if (otherId === null || !isRecord(otherRaw)) return;
    const targetSegments = segmentsFor(nodes, located.node, targetId);
    const otherSegments = segmentsFor(nodes, otherRaw as LooseNode, otherId);
    const merged =
      op.direction === "next" ? [...targetSegments, ...otherSegments] : [...otherSegments, ...targetSegments];
    const mergedLength = unitLengthOf(findNode(after, targetId));
    if (mergedLength === 0) {
      const unowned = merged.some((segment) => segment.roots.includes(UNOWNED_ROOT));
      setNodeSegments(nodes, targetId, unowned ? unownedSegments() : []);
      return;
    }
    setNodeSegments(nodes, targetId, merged);
    return;
  }
  if (op.op === "move_node") {
    const sourceLocated = resolveLocatedNode(before, op.node);
    if (sourceLocated === null || sourceLocated.parent === null) return;
    const destinationParent = resolveDestinationParent(before, op.destination);
    if (destinationParent === null) return;
    const sourceParent = sourceLocated.parent;
    const sourceParentId = nodeIdOf(sourceParent);
    const destinationParentId = nodeIdOf(destinationParent);
    if (sourceParentId === null || destinationParentId === null) return;
    if (sourceParentId === destinationParentId) {
      if (sourceParent.type !== "paragraph" && sourceParent.type !== "heading") return;
      const parentAfter = findNode(after, sourceParentId);
      if (parentAfter === null) return;
      recomputeNodeSegments(nodes, sourceParent, parentAfter, sourceParentId);
      return;
    }
    if (sourceParent.type === "paragraph" || sourceParent.type === "heading") {
      const sourceAfter = findNode(after, sourceParentId);
      if (sourceAfter !== null) recomputeNodeSegments(nodes, sourceParent, sourceAfter, sourceParentId);
    }
    if (destinationParent.type === "paragraph" || destinationParent.type === "heading") {
      const destinationAfter = findNode(after, destinationParentId);
      if (destinationAfter !== null) {
        recomputeNodeSegments(nodes, destinationParent, destinationAfter, destinationParentId);
      }
    }
    return;
  }
  if (op.op === "delete_node") {
    const locatedBefore = resolveLocatedNode(before, op.node);
    if (locatedBefore === null || locatedBefore.parent === null) return;
    const parentType = locatedBefore.parent.type;
    if (parentType !== "paragraph" && parentType !== "heading") return;
    const parentId = nodeIdOf(locatedBefore.parent);
    if (parentId === null) return;
    const parentAfter = findNode(after, parentId);
    if (parentAfter === null) return;
    recomputeNodeSegments(nodes, locatedBefore.parent, parentAfter, parentId);
    return;
  }
  if (op.op === "replace_node" || op.op === "replace_range") {
    const targetId = op.op === "replace_range" ? resolveNodeId(before, op.target) : resolveNodeId(before, op.node);
    if (targetId === null) return;
    const targetBefore = findNode(before, targetId);
    const targetAfter = findNode(after, targetId);
    if (targetBefore === null || targetAfter === null) return;
    recomputeNodeSegments(nodes, targetBefore, targetAfter, targetId);
  }
};

export function updateDocProvenance(input: {
  provenance: DocProvenance;
  state: DocState;
  tabId?: string;
  operations: readonly DocTabOperation[];
}): DocProvenance {
  const base = normalizeDocProvenance(input.provenance);
  const nodes: Record<string, DocProvenanceSegment[]> = {};
  for (const [nodeId, segments] of Object.entries(base.nodes)) {
    nodes[nodeId] = segments.map((segment) => ({ roots: [...segment.roots], length: segment.length }));
  }
  let working = input.state;
  for (const op of input.operations) {
    const applied = applyDocOperations(working, [op], input.tabId === undefined ? {} : { tabId: input.tabId });
    if (!applied.ok) break;
    applyOperationProvenance(nodes, working, applied.value.state, op);
    working = applied.value.state;
  }
  return normalizeDocProvenance({ version: 1, nodes });
}

export function docProvenanceRootsOf(provenance: DocProvenance | undefined, nodeId: string): string[] {
  const stored = provenance?.nodes[nodeId];
  if (stored !== undefined && stored.length > 0) {
    const roots = [...new Set(stored.flatMap((segment) => segment.roots))].sort();
    if (roots.length > 0) return roots;
  }
  return [nodeId];
}

export type DocProvenanceIssueReason =
  "invalid_container" | "invalid_segment" | "invalid_root" | "empty_owned_segment" | "length_mismatch" | "unknown_node";

export type DocProvenanceIssue = {
  reason: DocProvenanceIssueReason;
  nodeId?: string;
  detail?: Record<string, unknown>;
};

export type DocProvenanceReview = {
  needsReview: boolean;
  publishable: boolean;
  issues: DocProvenanceIssue[];
  sanitized: DocProvenance;
  recalculated: DocProvenance;
};

export function reviewDocProvenance(input: { state: DocState; provenance: unknown }): DocProvenanceReview {
  const issues: DocProvenanceIssue[] = [];
  const raw = input.provenance;
  if (isRecord(raw) && Object.keys(raw).length === 0) {
    return {
      needsReview: false,
      publishable: true,
      issues,
      sanitized: emptyDocProvenance(),
      recalculated: emptyDocProvenance(),
    };
  }
  if (!isRecord(raw) || raw.version !== 1 || !isRecord(raw.nodes)) {
    issues.push({ reason: "invalid_container" });
  } else {
    for (const [nodeId, rawSegments] of Object.entries(raw.nodes)) {
      if (!DOC_NODE_ID_PATTERN.test(nodeId)) {
        issues.push({ reason: "invalid_segment", nodeId, detail: { invalidNodeId: true } });
        continue;
      }
      const node = findNode(input.state, nodeId);
      if (node === null) issues.push({ reason: "unknown_node", nodeId });
      if (!Array.isArray(rawSegments)) {
        issues.push({ reason: "invalid_segment", nodeId, detail: { expected: "array" } });
        continue;
      }
      let total = 0;
      let segmentsValid = true;
      for (const candidate of rawSegments) {
        if (
          !isRecord(candidate) ||
          !Array.isArray(candidate.roots) ||
          typeof candidate.length !== "number" ||
          !Number.isSafeInteger(candidate.length) ||
          candidate.length < 0
        ) {
          issues.push({ reason: "invalid_segment", nodeId });
          segmentsValid = false;
          continue;
        }
        const rawRoots = candidate.roots;
        const roots = rawRoots.filter(isProvenanceRoot);
        if (roots.length !== rawRoots.length) {
          issues.push({ reason: "invalid_root", nodeId });
          segmentsValid = false;
        }
        if (roots.length === 0) {
          issues.push({ reason: "invalid_segment", nodeId, detail: { emptyRoots: true } });
          segmentsValid = false;
          continue;
        }
        if (candidate.length === 0 && roots.some((root) => root !== UNOWNED_ROOT)) {
          issues.push({
            reason: "empty_owned_segment",
            nodeId,
            detail: { roots },
          });
        }
        total += candidate.length;
      }
      if (segmentsValid && node !== null) {
        const length = unitLengthOf(node);
        if (total !== length) {
          issues.push({ reason: "length_mismatch", nodeId, detail: { expected: length, actual: total } });
        }
      }
    }
  }
  const needsReview = issues.length > 0;
  return {
    needsReview,
    publishable: !needsReview,
    issues,
    sanitized: normalizeDocProvenance(input.provenance),
    recalculated: emptyDocProvenance(),
  };
}
