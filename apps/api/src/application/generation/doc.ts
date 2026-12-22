import { createHash } from "node:crypto";

import {
  DOC_FORMAT_VERSION,
  DOC_KIND,
  DOC_SCHEMA_VERSION,
  canonicalJsonValue,
  createDocSubtreeGuard,
  generateDocNodeId,
  validateDocState,
  type DocBlockNode,
  type DocDocument,
  type DocInlineNode,
  type DocState,
} from "@artiflow/domain/doc";
import { normalizeDocForCompare } from "@artiflow/domain/doc-editor";
import { applyDocOperations, type DocTabOperation } from "@artiflow/domain/doc-operations";

import type { GenerationStore } from "./store.ts";
import {
  generationFailure,
  generationOk,
  isShareableDoc,
  type GenerationFailure,
  type GenerationReservation,
  type GenerationReservationRequest,
  type GenerationResult,
  type GenerationSessionRecord,
  type ShareableDoc,
} from "./model.ts";

export const DOC_PENDING_MARKER = "[!pending]";
export const DOC_RESERVATION_GUARD_VERSION = 1;

const HEADING_LEVEL_DEFAULT = 2;

export const isDocGenerationSession = (session: GenerationSessionRecord): boolean =>
  session.kind === "doc" && isShareableDoc(session.shareable);

export const docOfSession = (session: GenerationSessionRecord): DocState | null => {
  if (!isShareableDoc(session.shareable)) return null;
  return {
    formatVersion: DOC_FORMAT_VERSION,
    kind: DOC_KIND,
    doc: clone(session.shareable.doc),
  };
};

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const pendingText = (label: string): string => `${DOC_PENDING_MARKER} ${label}`;

const textInline = (text: string): DocInlineNode[] => [{ type: "text", text }];

const paragraph = (nodeId: string, text: string): DocBlockNode => ({
  type: "paragraph",
  attrs: { nodeId },
  content: text.length === 0 ? [] : textInline(text),
});

const heading = (nodeId: string, level: number, text: string, titleLink = false): DocBlockNode => ({
  type: "heading",
  attrs: { nodeId, level, ...(titleLink ? { titleLink: true } : {}) },
  content: textInline(text),
});

const mintIn = (taken: Set<string>, mintNodeId?: () => string): string => {
  for (let attempt = 0; attempt < 10_000; attempt += 1) {
    const candidate = mintNodeId === undefined ? generateDocNodeId() : mintNodeId();
    if (!/^n_[0-9a-f]{32}$/.test(candidate)) throw new Error("invalid doc node id");
    if (taken.has(candidate)) continue;
    taken.add(candidate);
    return candidate;
  }
  throw new Error("doc node id space exhausted");
};

export function docPlaceholderNode(
  entry: GenerationReservationRequest,
  rootId: string,
  taken: Set<string>,
  mintNodeId?: () => string,
): DocBlockNode {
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

export function buildDocProgressiveState(input: {
  title: string;
  outline: readonly GenerationReservationRequest[];
  mintNodeId?: () => string;
}): GenerationResult<{ state: DocState; reservations: readonly GenerationReservation[] }> {
  const taken = new Set<string>();
  const mint = (): string => mintIn(taken, input.mintNodeId);
  const content: DocBlockNode[] = [heading(mint(), 1, input.title, true)];
  const reservations: GenerationReservation[] = [];
  for (const entry of input.outline) {
    const reservationId = mint();
    const node = docPlaceholderNode(entry, reservationId, taken, input.mintNodeId);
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
  const validated = validateDocState({
    formatVersion: DOC_FORMAT_VERSION,
    kind: DOC_KIND,
    doc: { type: "doc", attrs: { schemaVersion: DOC_SCHEMA_VERSION }, content },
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

export function subtreeDigestOf(state: DocState, nodeId: string): string | null {
  const validated = validateDocState(normalizeDocForCompare(state));
  const guard = createDocSubtreeGuard(validated.ok ? validated.value : state, nodeId);
  return guard.ok ? guard.value.digest : null;
}

export function nodeExistsInDoc(state: DocState, nodeId: string): boolean {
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

export const docGenerationRequestKey = (sessionId: string, operation: string, key: string): string =>
  `gen2-${createHash("sha256").update(`${sessionId}:${operation}:${key}`, "utf8").digest("hex").slice(0, 24)}`;

export function docPlaceholderStateForEntry(input: {
  entry: GenerationReservationRequest;
  reservationId: string;
  taken: ReadonlySet<string>;
  mintNodeId?: () => string;
}): GenerationResult<{ node: DocBlockNode; guard: string }> {
  const taken = new Set(input.taken);
  const mint = (): string => mintIn(taken, input.mintNodeId);
  const node = docPlaceholderNode(input.entry, input.reservationId, taken, input.mintNodeId);
  const validated = validateDocState({
    formatVersion: DOC_FORMAT_VERSION,
    kind: DOC_KIND,
    doc: {
      type: "doc",
      attrs: { schemaVersion: DOC_SCHEMA_VERSION },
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

const pruneNode = (node: DocBlockNode, excluded: ReadonlySet<string>, root: boolean): DocBlockNode | null => {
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
        const pruned = pruneNode(child as DocBlockNode, excluded, false);
        if (pruned !== null) next.push(pruned);
      } else {
        next.push(child);
      }
    }
    copy.content = next;
  }
  return copy as DocBlockNode;
};

export function projectDocShareable(input: {
  state: DocState;
  reservations: readonly { id: string; state: GenerationReservation["state"]; guard?: string }[];
}): GenerationResult<ShareableDoc> {
  const excluded = new Set<string>();
  for (const reservation of input.reservations) {
    if (reservation.state === "completed") continue;
    const digest = subtreeDigestOf(input.state, reservation.id);
    const humanOwned = digest !== null && reservation.guard !== undefined && digest !== reservation.guard;
    if (!humanOwned) excluded.add(reservation.id);
  }
  const content: DocBlockNode[] = [];
  for (const node of input.state.doc.content) {
    const pruned = pruneNode(node, excluded, true);
    if (pruned !== null) content.push(pruned);
  }
  const candidate: DocDocument = {
    type: "doc",
    attrs: { schemaVersion: DOC_SCHEMA_VERSION },
    content,
  };
  const validated = validateDocState({
    formatVersion: DOC_FORMAT_VERSION,
    kind: DOC_KIND,
    doc: candidate,
  });
  if (!validated.ok) return generationFailure("validation", validated.error.reason);
  return generationOk({
    formatVersion: DOC_FORMAT_VERSION,
    doc: validated.value.doc,
  });
}

export function pruneShareableDocState(
  shareable: ShareableDoc,
  reservations: readonly { id: string; state: GenerationReservation["state"]; guard?: string }[],
): ShareableDoc {
  const state: DocState = {
    formatVersion: DOC_FORMAT_VERSION,
    kind: DOC_KIND,
    doc: shareable.doc,
  };
  const projected = projectDocShareable({ state, reservations });
  return projected.ok ? projected.value : shareable;
}

export function docStateOfDocument(doc: DocDocument): GenerationResult<DocState> {
  const validated = validateDocState({
    formatVersion: DOC_FORMAT_VERSION,
    kind: DOC_KIND,
    doc,
  });
  if (!validated.ok) return generationFailure("validation", validated.error.reason);
  return generationOk(validated.value);
}

export function applyDocTabOperationsForGeneration(
  state: DocState,
  operations: readonly DocTabOperation[],
  options: { tabId?: string } = {},
): GenerationResult<DocState> {
  if (operations.length === 0) return generationOk(state);
  const applied = applyDocOperations(state, operations, options);
  if (!applied.ok) return generationFailure("operation_rejected", applied.error.reason);
  return generationOk(applied.value.state);
}

export function docGenerationPayloadDigest(value: unknown): string {
  return createHash("sha256").update(canonicalJsonValue(value), "utf8").digest("hex");
}

export type DocShareableProjectionFailure = GenerationFailure;
