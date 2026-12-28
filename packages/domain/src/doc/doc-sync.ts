import {
  DOC_SYNC_PROTOCOL_VERSION,
  docSyncOutboxSchema,
  type DocSyncActor,
  type DocSyncBase,
  type DocSyncOutboxEntry,
  type DocSyncRequest,
} from "@artiflow/contracts/document-sync";
import type * as Y from "yjs";

import { canonicalDoc, docDigest, validateDocState, type DocState } from "./doc.ts";

export const DOC_YJS_FIELD = "doc";
export const DOC_YJS_STATE_KEY = "state";
export const DOC_YJS_SEQ_KEY = "seq";
export const DOC_YJS_DIGEST_KEY = "digest";

export type DocYState = {
  state: DocState;
  seq: number;
  digest: string;
};

export type DocYStateRead =
  | { ok: true; value: DocYState }
  | { ok: false; reason: "y_state_missing" | "y_state_invalid" | "y_state_version_mismatch" };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function writeDocYState(doc: Y.Doc, value: DocYState, origin: unknown): void {
  const map = doc.getMap<unknown>(DOC_YJS_FIELD);
  doc.transact(() => {
    map.set(DOC_YJS_STATE_KEY, canonicalDoc(value.state));
    map.set(DOC_YJS_SEQ_KEY, value.seq);
    map.set(DOC_YJS_DIGEST_KEY, value.digest);
  }, origin);
}

export function readDocYState(doc: Y.Doc): DocYStateRead {
  const map = doc.getMap<unknown>(DOC_YJS_FIELD);
  const raw = map.get(DOC_YJS_STATE_KEY);
  if (typeof raw !== "string") return { ok: false, reason: "y_state_missing" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, reason: "y_state_invalid" };
  }
  const validation = validateDocState(parsed);
  if (!validation.ok) {
    return {
      ok: false,
      reason: validation.error.code === "unsupported_document_version" ? "y_state_version_mismatch" : "y_state_invalid",
    };
  }
  const seq = map.get(DOC_YJS_SEQ_KEY);
  if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 0) {
    return { ok: false, reason: "y_state_invalid" };
  }
  const storedDigest = map.get(DOC_YJS_DIGEST_KEY);
  const digest = docDigest(validation.value);
  if (typeof storedDigest === "string" && storedDigest !== digest) {
    return { ok: false, reason: "y_state_invalid" };
  }
  return { ok: true, value: { state: validation.value, seq, digest } };
}

export type DocOperationBasesResult = { ok: true; bases: DocSyncBase[] } | { ok: false; reason: string };

const baseOfSide = (
  value: unknown,
  pointer: string,
  bases: Map<string, number>,
): { ok: true } | { ok: false; reason: string } => {
  if (!isRecord(value)) return { ok: false, reason: `invalid_operation_base:${pointer}` };
  const tabId = value.tabId;
  const baseSeq = value.baseSeq;
  if (typeof tabId !== "string" || tabId.length === 0) {
    return { ok: false, reason: `invalid_operation_tab:${pointer}` };
  }
  if (typeof baseSeq !== "number" || !Number.isSafeInteger(baseSeq) || baseSeq < 0) {
    return { ok: false, reason: `invalid_operation_base_seq:${pointer}` };
  }
  if (!bases.has(tabId)) bases.set(tabId, baseSeq);
  return { ok: true };
};

export function docOperationBases(operations: readonly unknown[]): DocOperationBasesResult {
  if (!Array.isArray(operations) || operations.length === 0) {
    return { ok: false, reason: "operations_required" };
  }
  const bases = new Map<string, number>();
  for (let index = 0; index < operations.length; index += 1) {
    const raw = operations[index];
    if (!isRecord(raw) || typeof raw.kind !== "string") {
      return { ok: false, reason: `invalid_operation:${index}` };
    }
    if (raw.kind === "tab_batch") {
      const parent = { tabId: raw.tabId, baseSeq: raw.baseSeq };
      const side = baseOfSide(parent, `/operations/${index}`, bases);
      if (!side.ok) return side;
      if (!Array.isArray(raw.operations) || raw.operations.length === 0) {
        return { ok: false, reason: `invalid_operation_operations:${index}` };
      }
      continue;
    }
    if (raw.kind === "move_between_tabs" || raw.kind === "copy_between_tabs") {
      const source = baseOfSide(raw.source, `/operations/${index}/source`, bases);
      if (!source.ok) return source;
      const target = baseOfSide(raw.target, `/operations/${index}/target`, bases);
      if (!target.ok) return target;
      continue;
    }
    return { ok: false, reason: `unknown_operation_kind:${index}` };
  }
  const sorted = [...bases.entries()]
    .map(([tabId, seq]) => ({ tabId, seq }))
    .sort((left, right) => (left.tabId < right.tabId ? -1 : left.tabId > right.tabId ? 1 : 0));
  return { ok: true, bases: sorted };
}

export function docBasesMatch(declared: readonly DocSyncBase[], derived: readonly DocSyncBase[]): boolean {
  if (declared.length !== derived.length) return false;
  const sortedDeclared = [...declared].sort((left, right) =>
    left.tabId < right.tabId ? -1 : left.tabId > right.tabId ? 1 : left.seq - right.seq,
  );
  const sortedDerived = [...derived].sort((left, right) =>
    left.tabId < right.tabId ? -1 : left.tabId > right.tabId ? 1 : left.seq - right.seq,
  );
  return sortedDeclared.every(
    (entry, index) => entry.tabId === sortedDerived[index]?.tabId && entry.seq === sortedDerived[index]?.seq,
  );
}

export function parseDocSyncOutbox(raw: unknown): DocSyncOutboxEntry[] {
  const parsed = docSyncOutboxSchema.safeParse(raw);
  return parsed.success ? parsed.data : [];
}

export function makeDocSyncedRequest(input: {
  requestKey: string;
  artifactId: string;
  tabId: string;
  actor: DocSyncActor;
  operations: readonly unknown[];
  bases: readonly DocSyncBase[];
}): DocSyncRequest {
  return {
    type: "request",
    protocolVersion: DOC_SYNC_PROTOCOL_VERSION,
    requestKey: input.requestKey,
    artifactId: input.artifactId,
    tabId: input.tabId,
    actor: input.actor,
    bases: input.bases.map((base) => ({ tabId: base.tabId, seq: base.seq })),
    operations: [...input.operations],
  };
}
