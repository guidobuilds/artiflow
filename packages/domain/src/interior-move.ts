import { interiorEditNodeIdIsValid } from "./interior-edit.ts";
import {
  INTERIOR_MAX_DEPTH,
  interiorPathIdOf,
  interiorPathOf,
  type InteriorNode,
  type InteriorSnapshot,
} from "./interior-protocol.ts";

export const INTERIOR_MOVE_MAX_INDEX = 10_000;
export const INTERIOR_DROP_EDGE_RATIO = 0.25;

export const INTERIOR_GUARDED_PARENT_TAGS: readonly string[] = ["input", "textarea", "select", "optgroup", "option"];

export type InteriorDropPlacement = "before" | "after" | "inside";

export type InteriorGuardedTags = Readonly<Record<string, true>>;

export type InteriorMoveRequest = {
  readonly nodeId: string;
  readonly parentId: string;
  readonly index: number;
};

export type InteriorMoveFailure =
  | "invalid-node"
  | "invalid-parent"
  | "invalid-index"
  | "same-node"
  | "cycle"
  | "too-deep"
  | "guarded"
  | "missing-node"
  | "unchanged";

export type InteriorMoveResolution =
  | { readonly ok: true; readonly request: InteriorMoveRequest }
  | { readonly ok: false; readonly failure: InteriorMoveFailure };

export type InteriorDropTarget = {
  readonly pointer: { readonly x: number; readonly y: number };
  readonly box: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  readonly container: boolean;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

export const interiorMoveIndexIsValid = (value: unknown): value is number =>
  isCount(value) && value <= INTERIOR_MOVE_MAX_INDEX;

const interiorIsRoot = (id: string): boolean => id === "0";

export const interiorDropPlacementOf = (target: InteriorDropTarget): InteriorDropPlacement => {
  const { pointer, box } = target;
  const ratio = box.height > 0 ? (pointer.y - box.y) / box.height : 0.5;
  const clamped = Math.min(1, Math.max(0, ratio));
  if (!target.container) return clamped < 0.5 ? "before" : "after";
  if (clamped < INTERIOR_DROP_EDGE_RATIO) return "before";
  if (clamped > 1 - INTERIOR_DROP_EDGE_RATIO) return "after";
  return "inside";
};

export const interiorGuardedTagsOf = (
  tags: readonly string[] = INTERIOR_GUARDED_PARENT_TAGS,
): InteriorGuardedTags => Object.fromEntries(tags.map((tag) => [tag.toLowerCase(), true as const]));

const GUARDED = interiorGuardedTagsOf();

export const interiorNodeOf = (root: InteriorNode, id: string): InteriorNode | null => {
  const path = interiorPathOf(id);
  if (path === null) return null;
  let current: InteriorNode | null = root;
  for (const index of path) {
    const next: InteriorNode | undefined = current.children[index];
    if (next === undefined) return null;
    current = next;
  }
  return current;
};

export const interiorParentIdOf = (id: string): string | null => {
  const path = interiorPathOf(id);
  if (path === null || path.length === 0) return null;
  return interiorPathIdOf(path.slice(0, -1));
};

export const interiorSubtreeHeightOf = (node: InteriorNode): number =>
  node.children.length === 0 ? 1 : 1 + Math.max(...node.children.map(interiorSubtreeHeightOf));

export const interiorNodeAcceptsChildrenOf = (node: InteriorNode): boolean =>
  node.children.length > 0 || node.role === "row" || node.role === "column";

export const interiorNodeIsGuardedOf = (node: InteriorNode, guarded: InteriorGuardedTags = GUARDED): boolean =>
  guarded[node.tag.toLowerCase()] === true;

const guardedOnPathOf = (
  root: InteriorNode,
  id: string,
  guarded: InteriorGuardedTags,
): boolean => {
  const path = interiorPathOf(id);
  if (path === null) return false;
  let current: InteriorNode | null = root;
  if (interiorNodeIsGuardedOf(current, guarded)) return true;
  for (const index of path) {
    const next: InteriorNode | undefined = current.children[index];
    if (next === undefined) return false;
    if (interiorNodeIsGuardedOf(next, guarded)) return true;
    current = next;
  }
  return false;
};

export const interiorMoveFailureOf = (move: unknown): InteriorMoveFailure | null => {
  if (!isRecord(move)) return "invalid-node";
  const nodeId = move.nodeId;
  if (!interiorEditNodeIdIsValid(nodeId) || interiorIsRoot(nodeId)) return "invalid-node";
  if (!interiorEditNodeIdIsValid(move.parentId)) return "invalid-parent";
  if (!interiorMoveIndexIsValid(move.index)) return "invalid-index";
  if (move.nodeId === move.parentId) return "same-node";
  return null;
};

export type InteriorMoveTargetInput = {
  readonly snapshot: InteriorSnapshot;
  readonly nodeId: string;
  readonly targetId: string;
  readonly placement: InteriorDropPlacement;
  readonly guarded?: InteriorGuardedTags;
};

export const interiorMoveTargetOf = (input: InteriorMoveTargetInput): InteriorMoveResolution => {
  const guarded = input.guarded ?? GUARDED;
  const root = input.snapshot.root;
  const node = interiorNodeOf(root, input.nodeId);
  if (node === null || interiorIsRoot(input.nodeId)) return { ok: false, failure: "invalid-node" };
  const target = interiorNodeOf(root, input.targetId);
  if (target === null) return { ok: false, failure: "missing-node" };
  if (input.targetId === input.nodeId) return { ok: false, failure: "same-node" };
  const targetPath = interiorPathOf(input.targetId) ?? [];
  const nodePath = interiorPathOf(input.nodeId) ?? [];
  if (targetPath.length > nodePath.length && interiorPathIdOf(targetPath.slice(0, nodePath.length)) === input.nodeId) {
    return { ok: false, failure: "cycle" };
  }
  const placement: InteriorDropPlacement =
    input.placement === "inside" && !interiorNodeAcceptsChildrenOf(target) ? "after" : input.placement;
  const parentId = placement === "inside" ? input.targetId : interiorParentIdOf(input.targetId);
  if (parentId === null) return { ok: false, failure: "invalid-parent" };
  if (parentId === input.nodeId) return { ok: false, failure: "cycle" };
  const parent = interiorNodeOf(root, parentId);
  if (parent === null) return { ok: false, failure: "missing-node" };
  if (guardedOnPathOf(root, parentId, guarded)) return { ok: false, failure: "guarded" };
  const parentDepth = (interiorPathOf(parentId) ?? []).length + 1;
  if (parentDepth + interiorSubtreeHeightOf(node) > INTERIOR_MAX_DEPTH) return { ok: false, failure: "too-deep" };
  const siblings = parent.children;
  const rawIndex = placement === "inside" ? siblings.length : siblings.indexOf(target) + (placement === "after" ? 1 : 0);
  if (rawIndex < 0) return { ok: false, failure: "missing-node" };
  const oldParentId = interiorParentIdOf(input.nodeId);
  const oldPath = interiorPathOf(input.nodeId) ?? [];
  const oldIndex = oldPath.length === 0 ? -1 : (oldPath[oldPath.length - 1] ?? -1);
  const index = oldParentId === parentId && oldIndex >= 0 && oldIndex < rawIndex ? rawIndex - 1 : rawIndex;
  if (oldParentId === parentId && index === oldIndex) return { ok: false, failure: "unchanged" };
  const request = { nodeId: input.nodeId, parentId, index };
  const failure = interiorMoveFailureOf(request);
  if (failure !== null) return { ok: false, failure };
  return { ok: true, request };
};

export const interiorSiblingMoveOf = (input: {
  readonly snapshot: InteriorSnapshot;
  readonly nodeId: string;
  readonly delta: number;
}): InteriorMoveResolution => {
  const path = interiorPathOf(input.nodeId);
  if (path === null || path.length === 0) return { ok: false, failure: "invalid-node" };
  const parentId = interiorPathIdOf(path.slice(0, -1));
  const parent = interiorNodeOf(input.snapshot.root, parentId);
  if (parent === null) return { ok: false, failure: "missing-node" };
  const index = path[path.length - 1] ?? -1;
  const next = index + Math.trunc(input.delta);
  if (next < 0 || next > parent.children.length - 1 || !Number.isSafeInteger(next)) {
    return { ok: false, failure: "unchanged" };
  }
  const request = { nodeId: input.nodeId, parentId, index: next };
  const failure = interiorMoveFailureOf(request);
  if (failure !== null) return { ok: false, failure };
  return { ok: true, request };
};

export const interiorMovedPathOf = (parentId: string, index: number): string =>
  parentId === "0" ? interiorPathIdOf([index]) : `${parentId}/${index}`;
