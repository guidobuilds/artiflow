import { canonicalJsonValue, DOC_V2_NODE_ID_PATTERN, type DocV2State } from "./doc-v2.ts";
import type { DocV2Anchor, DocV2AnchorChange, DocV2AnchorMap, DocV2AnchorTarget } from "./doc-v2-operations-types.ts";
import {
  fail,
  findNodeById,
  isPlainObject,
  isTextBlockNode,
  isTextBoundary,
  textOfNode,
} from "./doc-v2-operations-tree.ts";

const cloneAnchor = (anchor: DocV2Anchor): DocV2Anchor => JSON.parse(JSON.stringify(anchor)) as DocV2Anchor;

const validateTarget = (state: DocV2State, target: unknown, pointer: string): DocV2AnchorTarget => {
  if (!isPlainObject(target)) {
    return fail({ reason: "invalid_anchor", pointer, expected: "anchor target object" });
  }
  const kind = target.kind;
  if (kind !== "node" && kind !== "text") {
    return fail({ reason: "invalid_anchor", pointer: `${pointer}/kind`, expected: "node or text" });
  }
  const nodeId = target.nodeId;
  if (typeof nodeId !== "string" || !DOC_V2_NODE_ID_PATTERN.test(nodeId)) {
    return fail({
      reason: "invalid_anchor",
      pointer: `${pointer}/nodeId`,
      expected: "n_ followed by 32 lowercase hex characters",
    });
  }
  const located = findNodeById(state, nodeId);
  if (located === null) {
    return fail({
      reason: "invalid_anchor",
      pointer: `${pointer}/nodeId`,
      nodeId,
      detail: { anchorTargetMissing: true },
    });
  }
  if (kind === "node") return { kind: "node", nodeId };
  if (!isTextBlockNode(located.node)) {
    return fail({
      reason: "invalid_anchor",
      pointer: `${pointer}/nodeId`,
      nodeId,
      detail: { textAnchorOn: located.node.type },
    });
  }
  const start = target.start;
  const end = target.end;
  const text = textOfNode(located.node);
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    (start as number) < 0 ||
    (end as number) < 0 ||
    (start as number) >= (end as number) ||
    (end as number) > text.length
  ) {
    return fail({
      reason: "invalid_anchor",
      pointer: `${pointer}/start`,
      nodeId,
      detail: { start, end, textLength: text.length },
    });
  }
  if (!isTextBoundary(text, start as number) || !isTextBoundary(text, end as number)) {
    return fail({
      reason: "invalid_anchor",
      pointer: `${pointer}/start`,
      nodeId,
      detail: { start, end, unicodeBoundary: false },
    });
  }
  return { kind: "text", nodeId, start: start as number, end: end as number };
};

export const validateAnchors = (
  anchors: readonly DocV2Anchor[],
  state: DocV2State,
  options: {
    tabId?: string;
    reason?: "invalid_anchor" | "anchor_unmappable";
    pointerBase?: string;
  } = {},
): DocV2Anchor[] => {
  if (!Array.isArray(anchors)) {
    return fail({
      reason: options.reason ?? "invalid_anchor",
      pointer: options.pointerBase ?? "/anchors",
      expected: "array of anchors",
    });
  }
  const reason = options.reason ?? "invalid_anchor";
  const base = options.pointerBase ?? "/anchors";
  const seen = new Set<string>();
  const result: DocV2Anchor[] = [];
  for (let index = 0; index < anchors.length; index += 1) {
    const pointer = `${base}/${index}`;
    const raw = anchors[index];
    if (!isPlainObject(raw)) {
      return fail({ reason, pointer, expected: "anchor object" });
    }
    const record = raw as Record<string, unknown>;
    if (typeof record.id !== "string" || record.id.length === 0 || record.id.length > 256) {
      return fail({ reason, pointer: `${pointer}/id`, expected: "non-empty anchor id" });
    }
    if (seen.has(record.id)) {
      return fail({
        reason: "duplicate_anchor_id",
        pointer: `${pointer}/id`,
        detail: { anchorId: record.id },
      });
    }
    seen.add(record.id);
    if (record.type !== "comment" && record.type !== "suggestion") {
      return fail({
        reason,
        pointer: `${pointer}/type`,
        expected: "comment or suggestion",
      });
    }
    if (typeof record.tabId !== "string" || record.tabId.length === 0) {
      return fail({ reason, pointer: `${pointer}/tabId`, expected: "non-empty tab id" });
    }
    if (options.tabId !== undefined && record.tabId !== options.tabId) {
      return fail({
        reason,
        pointer: `${pointer}/tabId`,
        detail: { expectedTabId: options.tabId, actual: record.tabId },
      });
    }
    if (record.resolved !== undefined && typeof record.resolved !== "boolean") {
      return fail({ reason, pointer: `${pointer}/resolved`, expected: "boolean" });
    }
    const target = validateTarget(state, record.target, `${pointer}/target`);
    const validated = JSON.parse(JSON.stringify(record)) as DocV2Anchor;
    result.push({ ...validated, id: record.id, type: record.type, tabId: record.tabId, target });
  }
  return result;
};

export const buildAnchorMap = (anchors: readonly DocV2Anchor[]): DocV2AnchorMap => {
  const grouped = new Map<string, string[]>();
  for (const anchor of anchors) {
    const nodeId = anchor.target.nodeId;
    const ids = grouped.get(nodeId);
    if (ids === undefined) grouped.set(nodeId, [anchor.id]);
    else ids.push(anchor.id);
  }
  const map: DocV2AnchorMap = {};
  for (const nodeId of [...grouped.keys()].sort()) {
    map[nodeId] = [...(grouped.get(nodeId) as string[])].sort();
  }
  return map;
};

const canonicalAnchor = (anchor: DocV2Anchor): string => canonicalJsonValue(anchor);

export const diffAnchors = (before: readonly DocV2Anchor[], after: readonly DocV2Anchor[]): DocV2AnchorChange => {
  const beforeById = new Map(before.map((anchor) => [anchor.id, anchor]));
  const afterById = new Map(after.map((anchor) => [anchor.id, anchor]));
  const added: DocV2Anchor[] = [];
  const removed: DocV2Anchor[] = [];
  const updated: { id: string; before: DocV2Anchor; after: DocV2Anchor }[] = [];
  for (const [id, anchor] of afterById) {
    const previous = beforeById.get(id);
    if (previous === undefined) added.push(cloneAnchor(anchor));
    else if (canonicalAnchor(previous) !== canonicalAnchor(anchor)) {
      updated.push({ id, before: cloneAnchor(previous), after: cloneAnchor(anchor) });
    }
  }
  for (const [id, anchor] of beforeById) {
    if (!afterById.has(id)) removed.push(cloneAnchor(anchor));
  }
  return { added, updated, removed };
};

export const removeAnchorsForNodes = (
  anchors: readonly DocV2Anchor[],
  removedNodeIds: ReadonlySet<string>,
): { remaining: DocV2Anchor[]; removed: DocV2Anchor[] } => {
  const remaining: DocV2Anchor[] = [];
  const removed: DocV2Anchor[] = [];
  for (const anchor of anchors) {
    if (removedNodeIds.has(anchor.target.nodeId)) removed.push(cloneAnchor(anchor));
    else remaining.push(anchor);
  }
  return { remaining, removed };
};

export const migrateAnchorsForMove = (
  sourceAnchors: readonly DocV2Anchor[],
  targetAnchors: readonly DocV2Anchor[],
  movedNodeIds: ReadonlySet<string>,
  targetTabId: string,
): { source: DocV2Anchor[]; target: DocV2Anchor[] } => {
  const targetIds = new Set(targetAnchors.map((anchor) => anchor.id));
  const source: DocV2Anchor[] = [];
  const target = [...targetAnchors];
  for (const anchor of sourceAnchors) {
    if (!movedNodeIds.has(anchor.target.nodeId)) {
      source.push(anchor);
      continue;
    }
    if (targetIds.has(anchor.id)) {
      return fail({
        reason: "duplicate_anchor_id",
        pointer: "/anchors",
        detail: { anchorId: anchor.id, targetTabId },
      });
    }
    targetIds.add(anchor.id);
    target.push({ ...cloneAnchor(anchor), tabId: targetTabId });
  }
  return { source, target };
};

export const remapAnchorsForSplit = (
  anchors: readonly DocV2Anchor[],
  input: { nodeId: string; newNodeId: string; splitOffset: number },
): DocV2Anchor[] => {
  const result: DocV2Anchor[] = [];
  for (let index = 0; index < anchors.length; index += 1) {
    const anchor = anchors[index] as DocV2Anchor;
    if (anchor.target.nodeId !== input.nodeId) {
      result.push(anchor);
      continue;
    }
    if (anchor.target.kind === "node") {
      result.push(anchor);
      continue;
    }
    const { start, end } = anchor.target;
    if (end <= input.splitOffset) {
      result.push(anchor);
      continue;
    }
    if (start >= input.splitOffset) {
      result.push({
        ...anchor,
        target: {
          kind: "text",
          nodeId: input.newNodeId,
          start: start - input.splitOffset,
          end: end - input.splitOffset,
        },
      });
      continue;
    }
    return fail({
      reason: "anchor_unmappable",
      pointer: `/anchors/${index}`,
      nodeId: input.nodeId,
      detail: { anchorId: anchor.id, start, end, splitOffset: input.splitOffset },
    });
  }
  return result;
};

export const remapAnchorsForMerge = (
  anchors: readonly DocV2Anchor[],
  input: {
    survivorId: string;
    removedId: string;
    survivorShift: number;
    removedShift: number;
    textMerge: boolean;
  },
): DocV2Anchor[] => {
  const result: DocV2Anchor[] = [];
  for (let index = 0; index < anchors.length; index += 1) {
    const anchor = anchors[index] as DocV2Anchor;
    const target = anchor.target;
    if (target.nodeId === input.removedId) {
      if (target.kind === "node") {
        result.push({ ...anchor, target: { kind: "node", nodeId: input.survivorId } });
        continue;
      }
      if (!input.textMerge) {
        return fail({
          reason: "anchor_unmappable",
          pointer: `/anchors/${index}`,
          nodeId: input.removedId,
          detail: { anchorId: anchor.id, reason: "text_anchor_without_text_merge" },
        });
      }
      result.push({
        ...anchor,
        target: {
          kind: "text",
          nodeId: input.survivorId,
          start: target.start + input.removedShift,
          end: target.end + input.removedShift,
        },
      });
      continue;
    }
    if (target.nodeId === input.survivorId && target.kind === "text" && input.survivorShift !== 0) {
      result.push({
        ...anchor,
        target: {
          kind: "text",
          nodeId: input.survivorId,
          start: target.start + input.survivorShift,
          end: target.end + input.survivorShift,
        },
      });
      continue;
    }
    result.push(anchor);
  }
  return result;
};

const boundaryBefore = (text: string, position: number): number => {
  let cursor = 0;
  let last = 0;
  while (cursor < text.length && cursor < position) {
    const code = text.codePointAt(cursor) ?? 0;
    cursor += code > 0xffff ? 2 : 1;
    last = cursor;
  }
  return last;
};

const boundaryAfter = (text: string, position: number): number => {
  let cursor = 0;
  while (cursor < text.length && cursor < position) {
    const code = text.codePointAt(cursor) ?? 0;
    cursor += code > 0xffff ? 2 : 1;
  }
  return cursor;
};

export const preserveAnchorsForRestore = (
  anchors: readonly DocV2Anchor[],
  state: DocV2State,
): DocV2Anchor[] => {
  const result: DocV2Anchor[] = [];
  for (const anchor of anchors) {
    const located = findNodeById(state, anchor.target.nodeId);
    if (located === null) continue;
    const cloned = cloneAnchor(anchor);
    if (cloned.target.kind === "node") {
      result.push(cloned);
      continue;
    }
    const target = cloned.target;
    const node = located.node;
    if (!isTextBlockNode(node)) {
      result.push({ ...cloned, target: { kind: "node", nodeId: target.nodeId } });
      continue;
    }
    const text = textOfNode(node);
    if (
      target.start >= 0 &&
      target.end > target.start &&
      target.end <= text.length &&
      isTextBoundary(text, target.start) &&
      isTextBoundary(text, target.end)
    ) {
      result.push(cloned);
      continue;
    }
    if (text.length === 0) {
      result.push({ ...cloned, target: { kind: "node", nodeId: target.nodeId } });
      continue;
    }
    let start = boundaryBefore(text, Math.min(Math.max(target.start, 0), text.length));
    let end = boundaryAfter(text, Math.min(Math.max(target.end, 0), text.length));
    if (end <= start) {
      end = boundaryAfter(text, Math.min(start + 1, text.length));
      if (end <= start) start = boundaryBefore(text, Math.max(end - 1, 0));
    }
    if (start >= 0 && end > start && end <= text.length) {
      result.push({ ...cloned, target: { kind: "text", nodeId: target.nodeId, start, end } });
    } else {
      result.push({ ...cloned, target: { kind: "node", nodeId: target.nodeId } });
    }
  }
  return result;
};

export const remapAnchorsForRange = (
  anchors: readonly DocV2Anchor[],
  input: { nodeId: string; start: number; end: number; delta: number },
): DocV2Anchor[] => {
  const result: DocV2Anchor[] = [];
  for (let index = 0; index < anchors.length; index += 1) {
    const anchor = anchors[index] as DocV2Anchor;
    if (anchor.target.nodeId !== input.nodeId || anchor.target.kind === "node") {
      result.push(anchor);
      continue;
    }
    const { start, end } = anchor.target;
    if (end <= input.start) {
      result.push(anchor);
      continue;
    }
    if (start >= input.end) {
      result.push({
        ...anchor,
        target: {
          kind: "text",
          nodeId: input.nodeId,
          start: start + input.delta,
          end: end + input.delta,
        },
      });
      continue;
    }
    return fail({
      reason: "anchor_unmappable",
      pointer: `/anchors/${index}`,
      nodeId: input.nodeId,
      detail: { anchorId: anchor.id, start, end, rangeStart: input.start, rangeEnd: input.end },
    });
  }
  return result;
};

export const assertAnchorIdsUniqueAcrossTabs = (
  tabs: readonly { tabId: string; anchors: readonly DocV2Anchor[] }[],
): void => {
  const seen = new Map<string, string>();
  for (const tab of tabs) {
    for (const anchor of tab.anchors) {
      const owner = seen.get(anchor.id);
      if (owner !== undefined) {
        fail({
          reason: "duplicate_anchor_id",
          pointer: "/anchors",
          tabId: tab.tabId,
          detail: { anchorId: anchor.id, firstTabId: owner, secondTabId: tab.tabId },
        });
      }
      seen.set(anchor.id, tab.tabId);
    }
  }
};
