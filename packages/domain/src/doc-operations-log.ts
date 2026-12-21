import { canonicalJsonValue } from "./doc.ts";
import { sha256HexOfUtf8 } from "./sha256.ts";
import type {
  DocLogEntry,
  DocLogEntryRole,
  DocOperationLogPayload,
  DocTabOperation,
} from "./doc-operations-types.ts";

export const DOC_OPERATION_FORMAT = "doc";
export const DOC_OPERATION_SCHEMA_VERSION = 1;
export const DOC_IDEMPOTENCY_PREFIX = "doc2";
export const DOC_TRANSACTION_PREFIX = "doc2-tx";

export const sha256Hex = (text: string): string => sha256HexOfUtf8(text);

export const makeOperationPayload = (ops: readonly DocTabOperation[]): DocOperationLogPayload => ({
  opFormat: DOC_OPERATION_FORMAT,
  schemaVersion: DOC_OPERATION_SCHEMA_VERSION,
  ops,
});

export const payloadDigestOf = (payload: DocOperationLogPayload): string => sha256Hex(canonicalJsonValue(payload));

export const idempotencyKeyOf = (input: {
  artifactId: string;
  tabId: string;
  baseSeq: number;
  payloadDigest: string;
}): string => `${DOC_IDEMPOTENCY_PREFIX}:${input.artifactId}:${input.tabId}:${input.baseSeq}:${input.payloadDigest}`;

export const transactionIdOf = (input: { artifactId: string; intervention: unknown }): string =>
  `${DOC_TRANSACTION_PREFIX}:${input.artifactId}:${sha256Hex(canonicalJsonValue(input.intervention))}`;

export const buildLogEntry = (input: {
  artifactId: string;
  tabId: string;
  role: DocLogEntryRole;
  baseSeq: number;
  seq: number;
  stateDigest: string;
  ops: readonly DocTabOperation[];
  transactionId?: string;
}): DocLogEntry => {
  const payload = makeOperationPayload(input.ops);
  const payloadDigest = payloadDigestOf(payload);
  const idempotencyKey = idempotencyKeyOf({
    artifactId: input.artifactId,
    tabId: input.tabId,
    baseSeq: input.baseSeq,
    payloadDigest,
  });
  return {
    artifactId: input.artifactId,
    tabId: input.tabId,
    role: input.role,
    baseSeq: input.baseSeq,
    seq: input.seq,
    payloadDigest,
    stateDigest: input.stateDigest,
    idempotencyKey,
    transactionId:
      input.transactionId ??
      transactionIdOf({
        artifactId: input.artifactId,
        intervention: { tabId: input.tabId, baseSeq: input.baseSeq, ops: input.ops },
      }),
    payload,
  };
};

export const documentDigestOf = (tabs: readonly { tabId: string; digest: string }[]): string => {
  const sorted = [...tabs]
    .sort((left, right) => (left.tabId < right.tabId ? -1 : left.tabId > right.tabId ? 1 : 0))
    .map((tab) => ({ tabId: tab.tabId, digest: tab.digest }));
  return sha256Hex(canonicalJsonValue(sorted));
};
