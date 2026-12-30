import {
  HIDDEN_INTERIOR_LOCATOR,
  isInteriorAnchor,
  type ArtboardIdentity,
  type InteriorPointAnchor,
} from "./comment-anchors.ts";
import { interiorDigestOf } from "../html/interior-edit.ts";
import type { InteriorNode, InteriorSnapshot } from "../html/interior-protocol.ts";

export const INTERIOR_ANCHOR_GEOMETRY_STYLE =
  /^(?:width|height|min-width|max-width|min-height|max-height|margin|margin-top|margin-right|margin-bottom|margin-left)$/i;

export const INTERIOR_ANCHOR_IGNORED_STYLE = /^(?:box-shadow|font-weight|text-align)$/i;

const contentInlineOf = (inline: string): string =>
  inline
    .split(";")
    .map((declaration) => declaration.trim())
    .filter((declaration) => declaration !== "")
    .filter((declaration) => !INTERIOR_ANCHOR_GEOMETRY_STYLE.test(declaration.split(":")[0]?.trim() ?? ""))
    .join(";");

export function interiorNodeDigestOf(node: InteriorNode): string {
  const styles = Object.entries(node.styles ?? {})
    .filter(([name]) => !INTERIOR_ANCHOR_GEOMETRY_STYLE.test(name) && !INTERIOR_ANCHOR_IGNORED_STYLE.test(name))
    .map(([name, value]) => [name, String(value)])
    .sort((left, right) => left[0]!.localeCompare(right[0]!));
  return interiorDigestOf(JSON.stringify([node.tag, node.role, node.text, contentInlineOf(node.inline), styles]));
}

export const interiorNodesOf = (snapshot: InteriorSnapshot): InteriorNode[] => {
  const nodes: InteriorNode[] = [];
  const walk = (node: InteriorNode): void => {
    nodes.push(node);
    for (const child of node.children) walk(child);
  };
  walk(snapshot.root);
  return nodes;
};

export function interiorNodeOf(snapshot: InteriorSnapshot, nodeId: string): InteriorNode | null {
  if (nodeId === HIDDEN_INTERIOR_LOCATOR) return null;
  const walk = (node: InteriorNode): InteriorNode | null => {
    if (node.id === nodeId) return node;
    for (const child of node.children) {
      const found = walk(child);
      if (found !== null) return found;
    }
    return null;
  };
  return walk(snapshot.root);
}

export const interiorNodesWithDigestOf = (snapshot: InteriorSnapshot, digest: string): InteriorNode[] =>
  interiorNodesOf(snapshot).filter((node) => interiorNodeDigestOf(node) === digest);

const containsPoint = (node: InteriorNode, point: { readonly x: number; readonly y: number }): boolean =>
  node.box.width > 0 &&
  node.box.height > 0 &&
  point.x >= node.box.x &&
  point.x <= node.box.x + node.box.width &&
  point.y >= node.box.y &&
  point.y <= node.box.y + node.box.height;

export function interiorNodeAtPointOf(
  snapshot: InteriorSnapshot,
  point: { readonly x: number; readonly y: number },
): InteriorNode | null {
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return null;
  const walk = (node: InteriorNode): InteriorNode | null => {
    if (!containsPoint(node, point)) return null;
    for (const child of node.children) {
      const found = walk(child);
      if (found !== null) return found;
    }
    return node;
  };
  return walk(snapshot.root);
}

const clampedRatio = (value: number, start: number, size: number): number => {
  if (!(size > 0) || !Number.isFinite(value) || !Number.isFinite(start)) return 0.5;
  const ratio = (value - start) / size;
  return Math.round(Math.min(1, Math.max(0, ratio)) * 10_000) / 10_000;
};

export function interiorAnchorAtPointOf({
  frameId,
  node,
  point,
}: {
  frameId: string;
  node: InteriorNode;
  point: { readonly x: number; readonly y: number } | null;
}): InteriorPointAnchor | null {
  if (frameId === "" || node.id === "") return null;
  return {
    kind: "interior-point",
    frameId,
    nodeId: node.id,
    tag: node.tag,
    digest: interiorNodeDigestOf(node),
    point:
      point === null
        ? { x: 0.5, y: 0.5 }
        : {
            x: clampedRatio(point.x, node.box.x, node.box.width),
            y: clampedRatio(point.y, node.box.y, node.box.height),
          },
  };
}

export type InteriorAnchorStatus = "anchored" | "moved" | "target_changed" | "detached";

const tagMatches = (anchor: InteriorPointAnchor, node: InteriorNode): boolean =>
  typeof anchor.tag !== "string" || anchor.tag === "" || anchor.tag.toLowerCase() === node.tag.toLowerCase();

export function interiorAnchorStatusOf(
  frameId: string,
  snapshot: InteriorSnapshot | null,
  anchor: InteriorPointAnchor,
): InteriorAnchorStatus {
  if (snapshot === null || anchor.frameId !== frameId || anchor.nodeId === HIDDEN_INTERIOR_LOCATOR) return "detached";
  const direct = interiorNodeOf(snapshot, anchor.nodeId);
  if (direct !== null && interiorNodeDigestOf(direct) === anchor.digest) return "anchored";
  if (interiorNodesWithDigestOf(snapshot, anchor.digest).length === 1) return "moved";
  if (direct === null || !tagMatches(anchor, direct)) return "detached";
  return "target_changed";
}

export function interiorAnchorNodeOf(
  frameId: string,
  snapshot: InteriorSnapshot | null,
  anchor: InteriorPointAnchor,
): InteriorNode | null {
  if (snapshot === null || anchor.frameId !== frameId || anchor.nodeId === HIDDEN_INTERIOR_LOCATOR) return null;
  const direct = interiorNodeOf(snapshot, anchor.nodeId);
  if (direct !== null && interiorNodeDigestOf(direct) === anchor.digest) return direct;
  const moved = interiorNodesWithDigestOf(snapshot, anchor.digest);
  if (moved.length === 1) return moved[0]!;
  if (direct === null || !tagMatches(anchor, direct)) return null;
  return direct;
}

export type InteriorAnchorPin = {
  readonly id: string;
  readonly number: number;
  readonly frameId: string;
  readonly nodeId: string;
  readonly left: number;
  readonly top: number;
  readonly changed: boolean;
};

export type InteriorAnchorNumbered = { readonly id: string; readonly number: number };

export type InteriorAnchorPlacement = {
  readonly pins: readonly InteriorAnchorPin[];
  readonly changed: readonly InteriorAnchorNumbered[];
};

export function interiorThreadPlacement(
  snapshot: InteriorSnapshot | null,
  frameId: string,
  threads: readonly { id: string; anchor?: unknown }[],
): InteriorAnchorPlacement {
  const pins: InteriorAnchorPin[] = [];
  const changed: InteriorAnchorNumbered[] = [];
  threads.forEach((thread, index) => {
    const anchor = isInteriorAnchor(thread.anchor) ? thread.anchor : null;
    if (anchor === null || anchor.frameId !== frameId) return;
    const number = index + 1;
    const status = interiorAnchorStatusOf(frameId, snapshot, anchor);
    if (status === "detached") return;
    const node = interiorAnchorNodeOf(frameId, snapshot, anchor);
    if (node === null) return;
    if (status === "target_changed") changed.push({ id: thread.id, number });
    pins.push({
      id: thread.id,
      number,
      frameId,
      nodeId: node.id,
      left: node.box.x + anchor.point.x * node.box.width,
      top: node.box.y + anchor.point.y * node.box.height,
      changed: status === "target_changed",
    });
  });
  return { pins, changed };
}

export function interiorThreadsToResolve({
  snapshot,
  frameId,
  threads,
  confirmed,
}: {
  snapshot: InteriorSnapshot | null;
  frameId: string;
  threads: readonly { id: string; anchor?: unknown }[];
  confirmed: boolean;
}): string[] {
  if (!confirmed || snapshot === null || snapshot.truncated || snapshot.root.children.length === 0) return [];
  const resolve: string[] = [];
  for (const thread of threads) {
    const anchor = isInteriorAnchor(thread.anchor) ? thread.anchor : null;
    if (anchor === null || anchor.frameId !== frameId || anchor.nodeId === HIDDEN_INTERIOR_LOCATOR) continue;
    const direct = interiorNodeOf(snapshot, anchor.nodeId);
    if (direct !== null && tagMatches(anchor, direct)) continue;
    if (interiorNodesWithDigestOf(snapshot, anchor.digest).length > 0) continue;
    resolve.push(thread.id);
  }
  return resolve;
}

export type InteriorAnchorRefusalReason = "unknown_source";

export const interiorAnchorRefusalOf = (identity: ArtboardIdentity | undefined): InteriorAnchorRefusalReason | null =>
  identity === undefined ? "unknown_source" : null;

export const interiorAnchorNeedsRedactionOf = (
  identity: ArtboardIdentity | undefined,
  canReadSource: (sourceId: string) => boolean,
): boolean => {
  if (identity === undefined) return true;
  return identity.kind === "source" && !canReadSource(identity.artifactId);
};

export const interiorAnchorIsHidden = (anchor: InteriorPointAnchor): boolean =>
  anchor.nodeId === HIDDEN_INTERIOR_LOCATOR;
