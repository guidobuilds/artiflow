import {
  DOC_V2_SYNC_PROTOCOL_VERSION,
  docV2SyncOutboxSchema,
  type DocV2SyncActor,
  type DocV2SyncBase,
  type DocV2SyncOutboxEntry,
  type DocV2SyncRequest,
} from "@artiflow/contracts/document-sync";
import type * as Y from "yjs";

import { canonicalDocV2, docV2Digest, validateDocV2State, type DocV2State } from "./doc-v2.ts";

export const DOC_V2_YJS_FIELD = "doc-v2";
export const DOC_V2_YJS_STATE_KEY = "state";
export const DOC_V2_YJS_SEQ_KEY = "seq";
export const DOC_V2_YJS_DIGEST_KEY = "digest";

export type DocV2YState = {
  state: DocV2State;
  seq: number;
  digest: string;
};

export type DocV2YStateRead =
  | { ok: true; value: DocV2YState }
  | { ok: false; reason: "y_state_missing" | "y_state_invalid" | "y_state_version_mismatch" };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function writeDocV2YState(doc: Y.Doc, value: DocV2YState, origin: unknown): void {
  const map = doc.getMap<unknown>(DOC_V2_YJS_FIELD);
  doc.transact(() => {
    map.set(DOC_V2_YJS_STATE_KEY, canonicalDocV2(value.state));
    map.set(DOC_V2_YJS_SEQ_KEY, value.seq);
    map.set(DOC_V2_YJS_DIGEST_KEY, value.digest);
  }, origin);
}

export function readDocV2YState(doc: Y.Doc): DocV2YStateRead {
  const map = doc.getMap<unknown>(DOC_V2_YJS_FIELD);
  const raw = map.get(DOC_V2_YJS_STATE_KEY);
  if (typeof raw !== "string") return { ok: false, reason: "y_state_missing" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, reason: "y_state_invalid" };
  }
  const validation = validateDocV2State(parsed);
  if (!validation.ok) {
    return {
      ok: false,
      reason: validation.error.code === "unsupported_document_version" ? "y_state_version_mismatch" : "y_state_invalid",
    };
  }
  const seq = map.get(DOC_V2_YJS_SEQ_KEY);
  if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 0) {
    return { ok: false, reason: "y_state_invalid" };
  }
  const storedDigest = map.get(DOC_V2_YJS_DIGEST_KEY);
  const digest = docV2Digest(validation.value);
  if (typeof storedDigest === "string" && storedDigest !== digest) {
    return { ok: false, reason: "y_state_invalid" };
  }
  return { ok: true, value: { state: validation.value, seq, digest } };
}

export type DocV2OperationBasesResult = { ok: true; bases: DocV2SyncBase[] } | { ok: false; reason: string };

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

export function docV2OperationBases(operations: readonly unknown[]): DocV2OperationBasesResult {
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

export function docV2BasesMatch(declared: readonly DocV2SyncBase[], derived: readonly DocV2SyncBase[]): boolean {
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

export function parseDocV2SyncOutbox(raw: unknown): DocV2SyncOutboxEntry[] {
  const parsed = docV2SyncOutboxSchema.safeParse(raw);
  return parsed.success ? parsed.data : [];
}

export function makeDocV2SyncedRequest(input: {
  requestKey: string;
  artifactId: string;
  tabId: string;
  actor: DocV2SyncActor;
  operations: readonly unknown[];
  bases: readonly DocV2SyncBase[];
}): DocV2SyncRequest {
  return {
    type: "request",
    protocolVersion: DOC_V2_SYNC_PROTOCOL_VERSION,
    requestKey: input.requestKey,
    artifactId: input.artifactId,
    tabId: input.tabId,
    actor: input.actor,
    bases: input.bases.map((base) => ({ tabId: base.tabId, seq: base.seq })),
    operations: [...input.operations],
  };
}
