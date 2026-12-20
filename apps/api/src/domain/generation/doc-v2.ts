import { createHash } from "node:crypto";

import {
  DOC_V2_FORMAT_VERSION,
  DOC_V2_KIND,
  DOC_V2_SCHEMA_VERSION,
  canonicalJsonValue,
  createDocV2SubtreeGuard,
  generateDocV2NodeId,
  validateDocV2State,
  type DocV2BlockNode,
  type DocV2Document,
  type DocV2InlineNode,
  type DocV2State,
} from "@artiflow/domain/doc-v2";
import { normalizeDocV2ForCompare } from "@artiflow/domain/doc-v2-editor";
import { applyDocV2Operations, type DocV2TabOperation } from "@artiflow/domain/doc-v2-operations";

import type { GenerationStore } from "./store.ts";
import {
  generationFailure,
  generationOk,
  isShareableDocV2,
  type GenerationFailure,
  type GenerationReservation,
  type GenerationReservationRequest,
  type GenerationResult,
  type GenerationSessionRecord,
  type ShareableDocV2,
} from "./model.ts";

export const DOC_V2_PENDING_MARKER = "[!pending]";
export const DOC_V2_RESERVATION_GUARD_VERSION = 1;

const HEADING_LEVEL_DEFAULT = 2;

export const isDocV2GenerationSession = (session: GenerationSessionRecord): boolean =>
  session.kind === "markdown" && isShareableDocV2(session.shareable);

export const docV2OfSession = (session: GenerationSessionRecord): DocV2State | null => {
  if (!isShareableDocV2(session.shareable)) return null;
  return {
    formatVersion: DOC_V2_FORMAT_VERSION,
    kind: DOC_V2_KIND,
    doc: clone(session.shareable.doc),
  };
};

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const pendingText = (label: string): string => `${DOC_V2_PENDING_MARKER} ${label}`;

const textInline = (text: string): DocV2InlineNode[] => [{ type: "text", text }];

const paragraph = (nodeId: string, text: string): DocV2BlockNode => ({
  type: "paragraph",
  attrs: { nodeId },
  content: text.length === 0 ? [] : textInline(text),
});

const heading = (nodeId: string, level: number, text: string, titleLink = false): DocV2BlockNode => ({
  type: "heading",
  attrs: { nodeId, level, ...(titleLink ? { titleLink: true } : {}) },
  content: textInline(text),
});

const mintIn = (taken: Set<string>, mintNodeId?: () => string): string => {
  for (let attempt = 0; attempt < 10_000; attempt += 1) {
    const candidate = mintNodeId === undefined ? generateDocV2NodeId() : mintNodeId();
    if (!/^n_[0-9a-f]{32}$/.test(candidate)) throw new Error("invalid doc-v2 node id");
    if (taken.has(candidate)) continue;
    taken.add(candidate);
    return candidate;
  }
  throw new Error("doc-v2 node id space exhausted");
};

export function docV2PlaceholderNode(
  entry: GenerationReservationRequest,
  rootId: string,
  taken: Set<string>,
  mintNodeId?: () => string,
): DocV2BlockNode {
  const label = pendingText(entry.label);
  const type = entry.type ?? "paragraph";
  if (type === "paragraph") return paragraph(rootId, label);
  if (type === "heading") return heading(rootId, entry.level ?? HEADING_LEVEL_DEFAULT, label);
  if (type === "blockquote") {
    return {
      type: "blockquote",
      attrs: { nodeId: rootId },
      content: [paragraph(mintIn(taken, mintNodeId), label)],
    };
  }
  if (type === "bulletList" || type === "orderedList") {
    const item = {
      type: "listItem" as const,
      attrs: { nodeId: mintIn(taken, mintNodeId) },
      content: [paragraph(mintIn(taken, mintNodeId), label)],
    };
    return type === "bulletList"
      ? { type: "bulletList", attrs: { nodeId: rootId }, content: [item] }
      : { type: "orderedList", attrs: { nodeId: rootId, start: 1 }, content: [item] };
  }
  if (type === "taskList") {
    return {
      type: "taskList",
      attrs: { nodeId: rootId },
      content: [
        {
          type: "taskItem",
          attrs: { nodeId: mintIn(taken, mintNodeId), checked: false },
          content: [paragraph(mintIn(taken, mintNodeId), label)],
        },
      ],
    };
  }
  if (type === "codeBlock") {
    return {
      type: "codeBlock",
      attrs: { nodeId: rootId, language: null },
      content: [{ type: "text", text: label }],
    };
  }
  if (type === "mermaidBlock" || type === "mathBlock") {
    return { type, attrs: { nodeId: rootId, source: label } };
  }
  if (type === "table") {
    return {
      type: "table",
      attrs: {
        nodeId: rootId,
        columns: [{ key: "text", label: "Text", type: "text", formula: null }],
      },
      content: [
        {
          type: "tableRow",
          attrs: { nodeId: mintIn(taken, mintNodeId) },
          content: [
            {
              type: "tableHeader",
              attrs: { nodeId: mintIn(taken, mintNodeId) },
              content: [paragraph(mintIn(taken, mintNodeId), label)],
            },
          ],
        },
      ],
    };
  }
  throw new Error(`unsupported reservation type: ${type}`);
}

export function buildDocV2ProgressiveState(input: {
  title: string;
  outline: readonly GenerationReservationRequest[];
  mintNodeId?: () => string;
}): GenerationResult<{ state: DocV2State; reservations: readonly GenerationReservation[] }> {
  const taken = new Set<string>();
  const mint = (): string => mintIn(taken, input.mintNodeId);
  const content: DocV2BlockNode[] = [heading(mint(), 1, input.title, true)];
  const reservations: GenerationReservation[] = [];
  for (const entry of input.outline) {
    const reservationId = mint();
    const node = docV2PlaceholderNode(entry, reservationId, taken, input.mintNodeId);
    content.push(node);
    reservations.push({
      id: reservationId,
      label: entry.label,
      state: "pending",
      ...(entry.type === undefined ? {} : { type: entry.type }),
      ...(entry.level === undefined ? {} : { level: entry.level }),
    });
  }
  if (input.outline.length === 0) content.push(paragraph(mint(), ""));
  const validated = validateDocV2State({
    formatVersion: DOC_V2_FORMAT_VERSION,
    kind: DOC_V2_KIND,
    doc: { type: "doc", attrs: { schemaVersion: DOC_V2_SCHEMA_VERSION }, content },
  });
  if (!validated.ok) return generationFailure("validation", validated.error.reason);
  const state = validated.value;
  const withGuards: GenerationReservation[] = [];
  for (const reservation of reservations) {
    const guard = subtreeDigestOf(state, reservation.id);
    if (guard === null) return generationFailure("error", "reservation_placeholder_missing");
    withGuards.push({ ...reservation, guard });
  }
  return generationOk({ state, reservations: withGuards });
}

export function subtreeDigestOf(state: DocV2State, nodeId: string): string | null {
  const validated = validateDocV2State(normalizeDocV2ForCompare(state));
  const guard = createDocV2SubtreeGuard(validated.ok ? validated.value : state, nodeId);
  return guard.ok ? guard.value.digest : null;
}

export function nodeExistsInDocV2(state: DocV2State, nodeId: string): boolean {
  return subtreeDigestOf(state, nodeId) !== null;
}

export const deterministicNodeId = (seed: string): string =>
  `n_${createHash("sha256").update(seed, "utf8").digest("hex").slice(0, 32)}`;

export const inFlightReservationIds = async (
  store: Pick<GenerationStore, "listInFlightBatches">,
  sessionId: string,
): Promise<Set<string>> => {
  const batches = (await store.listInFlightBatches?.(sessionId)) ?? [];
  const ids = new Set<string>();
  const addIds = (value: unknown): void => {
    if (!Array.isArray(value)) return;
    for (const entry of value) if (typeof entry === "string") ids.add(entry);
  };
  for (const batch of batches) {
    const result = batch.result;
    if (typeof result !== "object" || result === null) continue;
    const record = result as Record<string, unknown>;
    if (typeof record.plan === "object" && record.plan !== null)
      addIds((record.plan as Record<string, unknown>).reservationIds);
    if (typeof record.delivery === "object" && record.delivery !== null)
      addIds((record.delivery as Record<string, unknown>).completedReservationIds);
  }
  return ids;
};

export const docV2GenerationRequestKey = (sessionId: string, operation: string, key: string): string =>
  `gen2-${createHash("sha256").update(`${sessionId}:${operation}:${key}`, "utf8").digest("hex").slice(0, 24)}`;

export function docV2PlaceholderStateForEntry(input: {
  entry: GenerationReservationRequest;
  reservationId: string;
  taken: ReadonlySet<string>;
  mintNodeId?: () => string;
}): GenerationResult<{ node: DocV2BlockNode; guard: string }> {
  const taken = new Set(input.taken);
  const mint = (): string => mintIn(taken, input.mintNodeId);
  const node = docV2PlaceholderNode(input.entry, input.reservationId, taken, input.mintNodeId);
  const validated = validateDocV2State({
    formatVersion: DOC_V2_FORMAT_VERSION,
    kind: DOC_V2_KIND,
    doc: {
      type: "doc",
      attrs: { schemaVersion: DOC_V2_SCHEMA_VERSION },
      content: [heading(mint(), 1, "Doc"), node],
    },
  });
  if (!validated.ok) return generationFailure("validation", validated.error.reason);
  const guard = subtreeDigestOf(validated.value, input.reservationId);
  if (guard === null) return generationFailure("error", "reservation_placeholder_missing");
  return generationOk({ node, guard });
}

const deterministicEmptyParagraphId = (reservationId: string): string =>
  deterministicNodeId(`shareable-pending:${reservationId}`);

const pruneNode = (node: DocV2BlockNode, excluded: ReadonlySet<string>, root: boolean): DocV2BlockNode | null => {
  const copy = clone(node) as Record<string, unknown>;
  const attrs = typeof copy.attrs === "object" && copy.attrs !== null ? (copy.attrs as Record<string, unknown>) : {};
  const nodeId = typeof attrs.nodeId === "string" ? attrs.nodeId : null;
  if (nodeId !== null && excluded.has(nodeId)) {
    if (root) return null;
    return {
      type: "paragraph",
      attrs: { nodeId: deterministicEmptyParagraphId(nodeId) },
      content: [],
    };
  }
  if (Array.isArray(copy.content)) {
    const next: unknown[] = [];
    for (const child of copy.content) {
      if (typeof child !== "object" || child === null) {
        next.push(child);
        continue;
      }
      const childRecord = child as Record<string, unknown>;
      if (
        typeof childRecord.type === "string" &&
        !["text", "hardBreak", "mathInline", "internalRef"].includes(childRecord.type)
      ) {
        const pruned = pruneNode(child as DocV2BlockNode, excluded, false);
        if (pruned !== null) next.push(pruned);
      } else {
        next.push(child);
      }
    }
    copy.content = next;
  }
  return copy as DocV2BlockNode;
};

export function projectDocV2Shareable(input: {
  state: DocV2State;
  reservations: readonly { id: string; state: GenerationReservation["state"]; guard?: string }[];
}): GenerationResult<ShareableDocV2> {
  const excluded = new Set<string>();
  for (const reservation of input.reservations) {
    if (reservation.state === "completed") continue;
    const digest = subtreeDigestOf(input.state, reservation.id);
    const humanOwned = digest !== null && reservation.guard !== undefined && digest !== reservation.guard;
    if (!humanOwned) excluded.add(reservation.id);
  }
  const content: DocV2BlockNode[] = [];
  for (const node of input.state.doc.content) {
    const pruned = pruneNode(node, excluded, true);
    if (pruned !== null) content.push(pruned);
  }
  const candidate: DocV2Document = {
    type: "doc",
    attrs: { schemaVersion: DOC_V2_SCHEMA_VERSION },
    content,
  };
  const validated = validateDocV2State({
    formatVersion: DOC_V2_FORMAT_VERSION,
    kind: DOC_V2_KIND,
    doc: candidate,
  });
  if (!validated.ok) return generationFailure("validation", validated.error.reason);
  return generationOk({
    formatVersion: DOC_V2_FORMAT_VERSION,
    doc: validated.value.doc,
  });
}

export function pruneShareableDocV2State(
  shareable: ShareableDocV2,
  reservations: readonly { id: string; state: GenerationReservation["state"]; guard?: string }[],
): ShareableDocV2 {
  const state: DocV2State = {
    formatVersion: DOC_V2_FORMAT_VERSION,
    kind: DOC_V2_KIND,
    doc: shareable.doc,
  };
  const projected = projectDocV2Shareable({ state, reservations });
  return projected.ok ? projected.value : shareable;
}

export function docV2StateOfDocument(doc: DocV2Document): GenerationResult<DocV2State> {
  const validated = validateDocV2State({
    formatVersion: DOC_V2_FORMAT_VERSION,
    kind: DOC_V2_KIND,
    doc,
  });
  if (!validated.ok) return generationFailure("validation", validated.error.reason);
  return generationOk(validated.value);
}

export function applyDocV2TabOperationsForGeneration(
  state: DocV2State,
  operations: readonly DocV2TabOperation[],
  options: { tabId?: string } = {},
): GenerationResult<DocV2State> {
  if (operations.length === 0) return generationOk(state);
  const applied = applyDocV2Operations(state, operations, options);
  if (!applied.ok) return generationFailure("operation_rejected", applied.error.reason);
  return generationOk(applied.value.state);
}

export function docV2GenerationPayloadDigest(value: unknown): string {
  return createHash("sha256").update(canonicalJsonValue(value), "utf8").digest("hex");
}

export type DocV2ShareableProjectionFailure = GenerationFailure;
