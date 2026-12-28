import type { DocApplyToolInput } from "@artiflow/contracts/doc-operations";
import { canonicalJsonValue, DOC_FORMAT_VERSION, DOC_SCHEMA_VERSION } from "@artiflow/domain/doc";
import type { DocDocumentOperation } from "@artiflow/domain/doc-operations";
import { sha256HexOfUtf8 } from "@artiflow/domain/sha256";

import type { DocApplyOutcome, DocToolCaller } from "@artiflow/domain/doc-handlers";
import type { DocApplyPorts } from "./port.ts";
import { prepareDocTabOperations } from "./prepare.ts";
import { failureRefusal } from "./refusals.ts";

export async function docApplyOf(
  ports: DocApplyPorts,
  input: DocApplyToolInput & { caller: DocToolCaller },
): Promise<DocApplyOutcome> {
  const tabId = input.tabId ?? "main";
  const transport = ports.writeTransport;
  if (transport === undefined)
    return {
      ok: false,
      refusal: {
        error: "unavailable",
        message: "doc_write_transport_required",
        artifactId: input.artifactId,
        tabId,
      },
    };
  if (input.caller.userId.length === 0)
    return {
      ok: false,
      refusal: {
        error: "invalid_token",
        message: "the access token carries no subject claim",
        artifactId: input.artifactId,
        tabId,
      },
    };
  if (!input.caller.scopes.includes("artifacts:write"))
    return {
      ok: false,
      refusal: {
        error: "insufficient_scope",
        message: 'WWW-Authenticate: Bearer error="insufficient_scope", scope="artifacts:write"',
        artifactId: input.artifactId,
        tabId,
        scope: "artifacts:write",
      },
    };
  const toolInputDigest = sha256HexOfUtf8(
    canonicalJsonValue({
      artifactId: input.artifactId,
      tabId,
      baseSeq: input.baseSeq,
      idempotencyKey: input.idempotencyKey,
      ops: input.ops,
    }),
  );
  const replay = await transport.replay({
    artifactId: input.artifactId,
    tabId,
    baseSeq: input.baseSeq,
    requestKey: input.idempotencyKey,
    toolInputDigest,
    caller: input.caller,
  });
  if (!replay.ok) return { ok: false, refusal: failureRefusal(replay, input.artifactId, tabId) };
  if (replay.value !== null)
    return {
      ok: true,
      value: {
        artifactId: input.artifactId,
        tabId,
        formatVersion: DOC_FORMAT_VERSION,
        schemaVersion: DOC_SCHEMA_VERSION,
        baseSeq: input.baseSeq,
        requestKey: input.idempotencyKey,
        replayed: true,
        appliedOps: replay.value.appliedOps ?? 0,
        tabs: replay.value.tabs.map((tab) => ({ tabId: tab.tabId, seq: tab.seq, digest: tab.digest })),
        affectedTabIds: [...replay.value.affectedTabIds],
        documentDigest: replay.value.documentDigest,
        losses: [],
      },
    };
  const draft = await transport.readForWrite({
    artifactId: input.artifactId,
    tabId,
    caller: input.caller,
  });
  if (!draft.ok) return { ok: false, refusal: failureRefusal(draft, input.artifactId, tabId) };
  if (draft.value.seq !== input.baseSeq)
    return {
      ok: false,
      refusal: {
        error: "concurrent_edit",
        message: "concurrent_edit",
        artifactId: input.artifactId,
        tabId,
        currentSeq: draft.value.seq,
        baseSeq: input.baseSeq,
      },
    };
  const prepared = prepareDocTabOperations(draft.value.state, {
    artifactId: input.artifactId,
    tabId,
    ops: input.ops,
    requestKey: input.idempotencyKey,
  });
  if (!prepared.ok) return prepared;
  const operations: DocDocumentOperation[] = [
    {
      kind: "tab_batch",
      tabId,
      baseSeq: input.baseSeq,
      operations: prepared.value.operations,
    },
  ];
  const written = await transport.write({
    artifactId: input.artifactId,
    tabId,
    baseSeq: input.baseSeq,
    requestKey: input.idempotencyKey,
    toolInputDigest,
    appliedOps: prepared.value.operations.length,
    operations,
    caller: input.caller,
  });
  if (!written.ok) return { ok: false, refusal: failureRefusal(written, input.artifactId, tabId) };
  return {
    ok: true,
    value: {
      artifactId: input.artifactId,
      tabId,
      formatVersion: DOC_FORMAT_VERSION,
      schemaVersion: DOC_SCHEMA_VERSION,
      baseSeq: input.baseSeq,
      requestKey: input.idempotencyKey,
      replayed: written.value.replayed,
      appliedOps: written.value.appliedOps ?? prepared.value.operations.length,
      tabs: written.value.tabs.map((tab) => ({ tabId: tab.tabId, seq: tab.seq, digest: tab.digest })),
      affectedTabIds: [...written.value.affectedTabIds],
      documentDigest: written.value.documentDigest,
      losses: prepared.value.losses,
    },
  };
}
