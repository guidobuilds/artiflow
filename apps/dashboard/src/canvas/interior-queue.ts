import type { ArtboardOp } from "@artiflow/domain/artboard-edits";
import {
  artboardAttributeOf,
  parseArtboardDocument,
  splitStyleDeclarations,
  type ArtboardElement,
  type ArtboardItem,
} from "@artiflow/domain/artboard-markup";
import { frameHtmlOf, type SceneFrame } from "@artiflow/domain/scene";

export const artboardHtmlDigestOf = (frame: SceneFrame | null): string | undefined => {
  const value =
    (frame as { htmlDigest?: unknown } | null)?.htmlDigest ??
    (frame as { overrides?: { htmlDigest?: unknown } } | null)?.overrides?.htmlDigest;
  return typeof value === "string" && value !== "" ? value : undefined;
};

export const interiorFrameWritable = (frame: SceneFrame | null): frame is SceneFrame =>
  frame !== null && frameHtmlOf(frame) !== null;

export const interiorWriteDigestOf = (written: string | null, bound: string | null): string | null => written ?? bound;

export const INTERIOR_STRUCTURAL_OPS: readonly string[] = ["insert", "duplicate", "remove", "move"];

export const interiorStructural = (ops: readonly ArtboardOp[]): boolean =>
  ops.some((op) => INTERIOR_STRUCTURAL_OPS.includes(op.kind));

export type InteriorWrittenFrame = { readonly from: string; readonly to: string };

export const interiorChunksOf = (ops: readonly ArtboardOp[]): (readonly ArtboardOp[])[] => {
  const chunks: ArtboardOp[][] = [];
  let current: ArtboardOp[] = [];
  for (const op of ops) {
    if (INTERIOR_STRUCTURAL_OPS.includes(op.kind)) {
      if (current.length > 0) chunks.push(current);
      chunks.push([op]);
      current = [];
      continue;
    }
    current.push(op);
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
};

export const interiorSuppressedOf = (
  entry: InteriorWrittenFrame | undefined,
  revisionId: string | undefined,
): boolean => entry !== undefined && revisionId !== undefined && entry.from === revisionId;

export const interiorPinnedOf = (
  previous: InteriorWrittenFrame | undefined,
  sceneRevisionId: string,
  to: string,
): InteriorWrittenFrame => ({ from: previous?.from ?? sceneRevisionId, to });

export type InteriorWriteOutcomeKind = "saved" | "conflict" | "dropped";

export type InteriorWriteFailureInfo = {
  readonly code: string | null;
  readonly frameId: string;
};

export type InteriorDroppedReason = "conflict" | "refused" | "removed" | "reset";

export type InteriorBatch = {
  readonly frameId: string;
  ops: readonly ArtboardOp[];
  fallback: readonly ArtboardOp[] | null;
  opId: string;
  baseSeq: number;
  baseDigest: string;
  from: string;
  name?: string;
  retain?: boolean;
  baseOverride?: boolean;
  baseHtml?: string | null;
  restores?: string;
  recorded?: boolean;
  lineageEpoch?: number;
  fixedBase?: boolean;
};

export type InteriorBatchSettled = {
  readonly opId: string;
  readonly frameId: string;
  readonly ops: readonly ArtboardOp[];
  readonly baseDigest: string;
  readonly source: string | null;
} & (
  | { readonly result: "saved"; readonly htmlDigest: string; readonly removed: unknown }
  | { readonly result: "dropped"; readonly reason: InteriorDroppedReason }
);

export type InteriorPendingSlot = {
  groupId: string;
  opId: string;
  frameId: string;
  ops: readonly ArtboardOp[];
  baseDigest: string;
  state: "pending" | "saved" | "dropped";
  sourceAtDrop?: string | null;
  refused?: boolean;
  reason?: InteriorDroppedReason;
};

export type InteriorPendingGroup = {
  readonly id: string;
  readonly slots: Set<InteriorPendingSlot>;
  readonly settle: (value: boolean) => void;
  readonly resolveOutcome: (value: InteriorWriteOutcomeKind) => void;
  readonly resolveDigest: (value: string | null) => void;
  readonly resolveBaseDigest?: (value: string | null) => void;
  readonly resolveFailure?: (info: InteriorWriteFailureInfo) => void;
  baseDigestResolved?: boolean;
  failureResolved?: boolean;
  settled: boolean;
  saved: boolean;
  conflict: boolean;
  confirmedDigest: string | null;
  building: boolean;
  cancelled: boolean;
};

export type InteriorLineage = Map<string, Map<string, string>>;

export const interiorRemovedBatches = (input: {
  readonly failed: InteriorBatch;
  readonly batches: readonly InteriorBatch[];
  readonly removed: (nodeId: string) => boolean;
}): ReadonlySet<string> => {
  const { failed, batches, removed } = input;
  const dropped = new Set<string>();
  const queued = [failed, ...batches.filter((batch) => batch.opId !== failed.opId)];
  for (const batch of queued) {
    if (batch.frameId !== failed.frameId) continue;
    if (batch.ops.every((op) => "nodeId" in op && removed(op.nodeId))) dropped.add(batch.opId);
    if (interiorStructural(batch.ops)) break;
  }
  return dropped;
};

export const resolveInteriorLineage = (
  records: ReadonlyMap<string, string> | undefined,
  base: string,
  localKnown: string,
): string | null => {
  if (base === localKnown) return base;
  if (records === undefined) return null;
  let current = base;
  const visited = new Set<string>([base]);
  while (current !== localKnown) {
    const next = records.get(current);
    if (next === undefined) return null;
    if (visited.has(next)) return null;
    visited.add(next);
    current = next;
  }
  return current;
};

export const interiorEditedNodeIdsOf = (ops: readonly ArtboardOp[]): ReadonlySet<string> => {
  const nodeIds = new Set<string>();
  for (const op of ops) {
    if (op.kind === "patch" || op.kind === "content" || op.kind === "tag") nodeIds.add(op.nodeId);
  }
  return nodeIds;
};

const declarationPartsOf = (raw: string): { readonly name: string; readonly value: string }[] | null => {
  const parts = splitStyleDeclarations(raw);
  const declarations: { readonly name: string; readonly value: string }[] = [];
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index] ?? "";
    if (part.trim() === "") {
      if (index === parts.length - 1) continue;
      return null;
    }
    let cursor = 0;
    while (cursor < part.length && /\s/.test(part[cursor] ?? "")) cursor += 1;
    const nameStart = cursor;
    while (cursor < part.length && /[-\w]/.test(part[cursor] ?? "")) cursor += 1;
    if (cursor === nameStart) return null;
    const name = part.slice(nameStart, cursor);
    while (cursor < part.length && /\s/.test(part[cursor] ?? "")) cursor += 1;
    if (part[cursor] !== ":") return null;
    cursor += 1;
    while (cursor < part.length && /\s/.test(part[cursor] ?? "")) cursor += 1;
    const value = normalizeCssValue(part.slice(cursor));
    declarations.push({ name, value });
  }
  return declarations;
};

const normalizeCssValue = (raw: string): string => {
  let result = "";
  let cursor = 0;
  let pendingSpace = false;
  const flushSpace = (next: string): void => {
    if (!pendingSpace) return;
    pendingSpace = false;
    if (result === "" || next === "") return;
    const previous = result[result.length - 1] ?? "";
    if (/[-\w%#.)]/.test(previous) && !/[,:;/()]/.test(next)) result += " ";
  };
  while (cursor < raw.length) {
    const character = raw[cursor] ?? "";
    if (character === '"' || character === "'") {
      flushSpace(character);
      const quote = character;
      result += character;
      cursor += 1;
      while (cursor < raw.length) {
        const inside = raw[cursor] ?? "";
        result += inside;
        cursor += 1;
        if (inside === "\\") {
          if (cursor < raw.length) {
            result += raw[cursor] ?? "";
            cursor += 1;
          }
          continue;
        }
        if (inside === quote) break;
      }
      continue;
    }
    const url = /^url\s*\(/i.exec(raw.slice(cursor));
    if (url !== null) {
      flushSpace("u");
      const start = cursor;
      cursor += url[0].length;
      let depth = 1;
      let quote: string | null = null;
      while (cursor < raw.length && depth > 0) {
        const inside = raw[cursor] ?? "";
        if (quote !== null) {
          if (inside === "\\") cursor += 1;
          else if (inside === quote) quote = null;
        } else if (inside === '"' || inside === "'") quote = inside;
        else if (inside === "(") depth += 1;
        else if (inside === ")") depth -= 1;
        cursor += 1;
      }
      result += raw.slice(start, cursor);
      continue;
    }
    if (/\s/.test(character)) {
      pendingSpace = true;
      cursor += 1;
      continue;
    }
    flushSpace(character);
    result += character;
    cursor += 1;
  }
  return result;
};

const stylesEquivalent = (left: string, right: string): boolean => {
  const leftParts = declarationPartsOf(left);
  const rightParts = declarationPartsOf(right);
  if (leftParts === null || rightParts === null) return false;
  if (leftParts.length !== rightParts.length) return false;
  for (let index = 0; index < leftParts.length; index += 1) {
    const a = leftParts[index];
    const b = rightParts[index];
    if (a === undefined || b === undefined) return false;
    if (a.name !== b.name || a.value !== b.value) return false;
  }
  return true;
};

const sameItem = (left: ArtboardItem, right: ArtboardItem, editedNodeIds: ReadonlySet<string>): boolean => {
  if (left.kind !== right.kind) return false;
  if (left.kind === "element") {
    if (right.kind !== "element") return false;
    return sameElement(left, right, editedNodeIds);
  }
  if (right.kind === "element") return false;
  return left.raw === right.raw;
};

const sameElement = (left: ArtboardElement, right: ArtboardElement, editedNodeIds: ReadonlySet<string>): boolean => {
  if (left.tag !== right.tag || left.rawName !== right.rawName) return false;
  if (left.selfClosing !== right.selfClosing) return false;
  if (left.attributes.length !== right.attributes.length) return false;
  for (let index = 0; index < left.attributes.length; index += 1) {
    const a = left.attributes[index];
    const b = right.attributes[index];
    if (a === undefined || b === undefined) return false;
    if (a.name !== b.name || a.rawName !== b.rawName || a.quote !== b.quote) return false;
    if (a.name === "style" && editedNodeIds.has(left.path)) {
      if (!stylesEquivalent(a.value, b.value)) return false;
      continue;
    }
    if (a.value !== b.value) return false;
  }
  if (left.children.length !== right.children.length) return false;
  for (let index = 0; index < left.children.length; index += 1) {
    const a = left.children[index];
    const b = right.children[index];
    if (a === undefined || b === undefined) return false;
    if (!sameItem(a, b, editedNodeIds)) return false;
  }
  const leftStyle = artboardAttributeOf(left, "style");
  const rightStyle = artboardAttributeOf(right, "style");
  if ((leftStyle === null) !== (rightStyle === null)) return false;
  return true;
};

export const artboardHtmlsEquivalent = (
  leftHtml: string,
  rightHtml: string,
  editedNodeIds: ReadonlySet<string>,
): boolean => {
  if (leftHtml === rightHtml) return true;
  const left = parseArtboardDocument(leftHtml);
  const right = parseArtboardDocument(rightHtml);
  if (left.items.length !== right.items.length) return false;
  for (let index = 0; index < left.items.length; index += 1) {
    const a = left.items[index];
    const b = right.items[index];
    if (a === undefined || b === undefined) return false;
    if (!sameItem(a, b, editedNodeIds)) return false;
  }
  return true;
};
