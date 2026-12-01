import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { ARTIFACT_TOOL_NAMES, DOCUMENT_TOOL_NAMES } from "@artiflow/contracts/artifacts";
import { acceptsTextOperations } from "@artiflow/domain/kinds";
import { PENDING_MARKER } from "@artiflow/domain/document-blocks";
import type {
  McpBackend,
  McpDocumentApplied,
  McpDocumentApplyInput,
  McpDocumentCreateInput,
  McpDocumentCreated,
  McpDocumentState,
  McpDocumentText,
  McpResult,
} from "@artiflow/mcp-server/ports";

import { createArtifactTools } from "../apps/api/src/mcp/artifact-tools.ts";
import type { Storage } from "../apps/api/src/adapters/storage/client.ts";
import {
  applyOperations,
  applyOperationsAndFreeze,
  ensureBlocks,
  openDraft,
  publish,
  textAt,
  type ArtifactDocumentState,
  type BlockRecord,
  type DocumentStore,
  type DraftRecord,
  type OperationRecord,
  type SnapshotRecord,
} from "../apps/api/src/domain/documents/service.ts";

const NOW = new Date("2026-11-21T12:00:00.000Z");
const OWNER = "user-1";
const WRITE_SCOPES = ["artifacts:write", "artifacts:read"];
const CAPS = {
  maxArtifactBytes: 16_777_216,
  maxChunkBytes: 1_048_576,
  maxCommentBody: 2000,
  maxCommentQuote: 500,
};

type FakeRevision = SnapshotRecord & { id: string; revision: number };
type FakeOperation = OperationRecord & { id: string };
type FakeArtifact = {
  ownerId: string;
  title: string;
  kind: string;
  publishedSeq: number;
  currentRevisionId: string | null;
};

const digestOf = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

function fakeStorage(): Storage & { objects: Map<string, Uint8Array> } {
  const objects = new Map<string, Uint8Array>();
  const providerError = (status: number): Error =>
    Object.assign(new Error(`provider ${status}`), { $metadata: { httpStatusCode: status } });
  const client = {
    send: async (command: { constructor: { name: string }; input: Record<string, unknown> }): Promise<unknown> => {
      const name = command.constructor.name;
      const key = String(command.input.Key ?? "");
      const stored = objects.get(key);
      if (name === "HeadObjectCommand") {
        if (!stored) throw providerError(404);
        return { ContentLength: stored.length };
      }
      if (name === "PutObjectCommand") {
        objects.set(key, Uint8Array.from(command.input.Body as Uint8Array));
        return {};
      }
      if (name === "GetObjectCommand") {
        if (!stored) throw providerError(404);
        return {
          Body: (async function* (): AsyncIterable<Uint8Array> {
            yield stored;
          })(),
        };
      }
      throw new Error(`unexpected command ${name}`);
    },
  };
  return {
    client: client as unknown as Storage["client"],
    bucket: "test-bucket",
    checkBucket: async (): Promise<void> => undefined,
    destroy: (): void => undefined,
    objects,
  };
}

function fakeWorkspace() {
  const storage = fakeStorage();
  const artifacts = new Map<string, FakeArtifact>();
  const drafts = new Map<string, DraftRecord>();
  const blockRows = new Map<string, Map<string, BlockRecord>>();
  const rowsOf = (artifactId: string): Map<string, BlockRecord> => {
    const existing = blockRows.get(artifactId);
    if (existing) return existing;
    const created = new Map<string, BlockRecord>();
    blockRows.set(artifactId, created);
    return created;
  };
  const operations: FakeOperation[] = [];
  const revisions: FakeRevision[] = [];
  let tail: Promise<unknown> = Promise.resolve();
  const serial = <T>(run: () => Promise<T>): Promise<T> => {
    const next = tail.then(run, run);
    tail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };
  const store: DocumentStore = {
    async readArtifact(artifactId: string): Promise<ArtifactDocumentState | null> {
      const artifact = artifacts.get(artifactId);
      if (!artifact) return null;
      const mine = revisions.filter((row) => row.artifactId === artifactId);
      const current = mine.find((row) => row.id === artifact.currentRevisionId);
      return {
        artifactId,
        publishedSeq: artifact.publishedSeq,
        currentRevisionId: artifact.currentRevisionId,
        revisionCount: mine.length,
        latestSnapshot: current
          ? {
              storageKey: current.storageKey,
              sha256: current.sha256,
              formatVersion: current.formatVersion,
              createdAt: current.createdAt,
            }
          : null,
      };
    },
    async readDraft(artifactId: string): Promise<DraftRecord | null> {
      return drafts.get(artifactId) ?? null;
    },
    async insertDraftIfAbsent(record: DraftRecord): Promise<DraftRecord> {
      if (!drafts.has(record.artifactId)) drafts.set(record.artifactId, record);
      return drafts.get(record.artifactId) as DraftRecord;
    },
    async readOperation(artifactId: string, idempotencyKey: string): Promise<OperationRecord | null> {
      return operations.find((row) => row.artifactId === artifactId && row.idempotencyKey === idempotencyKey) ?? null;
    },
    async readBlocks(artifactId: string): Promise<BlockRecord[]> {
      return [...rowsOf(artifactId).values()];
    },
    insertBlocks: (input) =>
      serial(async () => {
        const rows = rowsOf(input.artifactId);
        if ([...rows.values()].some((row) => row.deletedAt === null)) return { inserted: false };
        if (drafts.get(input.artifactId)?.seq !== input.expectedSeq) return { inserted: false };
        for (const block of input.blocks) rows.set(block.blockId, block);
        return { inserted: true };
      }),
    async readSnapshotAtOrBefore(artifactId: string, seq: number) {
      const candidates = revisions
        .filter((row) => row.artifactId === artifactId && row.seqTo <= seq)
        .sort((left, right) => right.seqTo - left.seqTo || right.revision - left.revision);
      const row = candidates[0];
      return row
        ? { seqTo: row.seqTo, storageKey: row.storageKey, sha256: row.sha256, formatVersion: row.formatVersion }
        : null;
    },
    async readAppliedOperations(artifactId: string, afterSeq: number, toSeq: number): Promise<OperationRecord[]> {
      return operations
        .filter((row) => row.artifactId === artifactId && row.result === "applied")
        .filter((row) => row.seq > afterSeq && row.seq <= toSeq)
        .sort((left, right) => left.seq - right.seq);
    },
    commitOperation: (input) =>
      serial(async () => {
        if (operations.some((row) => row.idempotencyKey === input.operation.idempotencyKey))
          return { committed: false };
        if (
          input.draft &&
          operations.some(
            (row) =>
              row.artifactId === input.operation.artifactId &&
              row.result === "applied" &&
              row.seq === input.operation.seq,
          )
        )
          return { committed: false };
        operations.push({ ...input.operation, id: `op-${operations.length + 1}` });
        if (input.draft) drafts.set(input.draft.artifactId, input.draft);
        if (input.blocks !== undefined && input.blocks.length > 0) {
          const rows = rowsOf(input.operation.artifactId);
          for (const block of input.blocks) rows.set(block.blockId, block);
        }
        return { committed: true };
      }),
    commitSnapshot: (input) =>
      serial(async () => {
        const artifact = artifacts.get(input.revision.artifactId);
        if (!artifact) return { committed: false, revisionId: null, revisionNumber: null };
        if (
          artifact.publishedSeq !== input.expectedPublishedSeq ||
          (drafts.get(input.revision.artifactId)?.seq ?? 0) !== input.expectedDraftSeq
        )
          return { committed: false, revisionId: null, revisionNumber: null };
        const revisionNumber = revisions.filter((row) => row.artifactId === input.revision.artifactId).length + 1;
        const id = `revision-${revisions.length + 1}`;
        revisions.push({ ...input.revision, id, revision: revisionNumber });
        artifact.publishedSeq = input.revision.seqTo;
        artifact.currentRevisionId = id;
        return { committed: true, revisionId: id, revisionNumber };
      }),
  };
  const seed = (input: { ownerId: string; title: string; kind: string; text: string }): McpDocumentCreated => {
    const artifactId = `artifact-${artifacts.size + 1}`;
    const bytes = new TextEncoder().encode(input.text);
    const storageKey = `artifacts/${artifactId}-1`;
    storage.objects.set(storageKey, bytes);
    const revisionId = `revision-${revisions.length + 1}`;
    revisions.push({
      id: revisionId,
      revision: 1,
      artifactId,
      formatVersion: 1,
      seqFrom: 0,
      seqTo: 0,
      sizeBytes: bytes.length,
      sha256: digestOf(bytes),
      storageKey,
      blockIndex: null,
      createdAt: NOW,
    });
    artifacts.set(artifactId, {
      ownerId: input.ownerId,
      title: input.title,
      kind: input.kind,
      publishedSeq: 0,
      currentRevisionId: revisionId,
    });
    return {
      artifactId,
      revisionId,
      revisionNumber: 1,
      sizeBytes: bytes.length,
      observedSizeBytes: bytes.length,
      sha256: digestOf(bytes),
      seq: 0,
    };
  };
  const gate = async (ownerId: string, artifactId: string): Promise<McpResult<{ kind: string }>> => {
    const artifact = artifacts.get(artifactId);
    if (!artifact || artifact.ownerId !== ownerId)
      return { ok: false, kind: "not_found", reason: "artifact_not_visible_to_owner" };
    if (!acceptsTextOperations(artifact.kind))
      return {
        ok: false,
        kind: "wrong_kind",
        reason: "artifact_is_not_a_markdown_document",
        artifactKind: artifact.kind,
      };
    return { ok: true, value: { kind: artifact.kind } };
  };
  const backend: McpBackend = {
    caps: CAPS,
    documentCreate: async ({
      ownerId,
      title,
      kind,
      text,
    }: McpDocumentCreateInput): Promise<McpResult<McpDocumentCreated>> => {
      const body = text !== undefined && text.trim().length > 0 ? text : `# ${title}\n`;
      const created = seed({ ownerId, title, kind: kind ?? "markdown", text: body });
      const opened = await openDraft({ store, storage, artifactId: created.artifactId });
      if (!opened.ok) return { ok: false, kind: opened.kind, reason: opened.reason };
      return { ok: true, value: { ...created, seq: opened.value.seq } };
    },
    documentOpen: async (ownerId: string, artifactId: string): Promise<McpResult<McpDocumentState>> => {
      const gated = await gate(ownerId, artifactId);
      if (!gated.ok) return gated;
      const opened = await openDraft({ store, storage, artifactId });
      if (!opened.ok) return { ok: false, kind: opened.kind, reason: opened.reason };
      return {
        ok: true,
        value: { artifactId, kind: gated.value.kind, seq: opened.value.seq, text: opened.value.text },
      };
    },
    documentTextAt: async (ownerId: string, artifactId: string, seq: number): Promise<McpResult<McpDocumentText>> => {
      const gated = await gate(ownerId, artifactId);
      if (!gated.ok) return gated;
      const resolved = await textAt({ store, storage, artifactId, seq });
      if (!resolved.ok) return { ok: false, kind: resolved.kind, reason: resolved.reason };
      return { ok: true, value: { artifactId, seq: resolved.value.seq, text: resolved.value.text } };
    },
    documentBlocks: async (ownerId: string, artifactId: string) => {
      const gated = await gate(ownerId, artifactId);
      if (!gated.ok) return gated;
      const rows = await ensureBlocks({ store, artifactId });
      if (!rows.ok) return { ok: false, kind: rows.kind, reason: rows.reason };
      return {
        ok: true,
        value: rows.value.map((row) => ({
          blockId: row.blockId,
          kind: row.kind,
          ordinal: row.ordinal,
          line: row.line,
          endLine: row.endLine,
          hash: row.hash,
          seq: row.seq,
          rev: row.rev,
          intent: row.meta?.intent ?? null,
          deleted: row.deletedAt !== null,
        })),
      };
    },
    documentApply: async (input: McpDocumentApplyInput): Promise<McpResult<McpDocumentApplied>> => {
      const gated = await gate(input.ownerId, input.artifactId);
      if (!gated.ok) return gated;
      const applied = await applyOperationsAndFreeze({
        store,
        storage,
        artifactId: input.artifactId,
        authorKind: input.authorKind,
        authorId: input.authorId,
        baseSeq: input.baseSeq,
        idempotencyKey: input.idempotencyKey,
        ops: input.ops,
        now: NOW,
      });
      if (!applied.ok)
        return {
          ok: false,
          kind: applied.kind,
          reason: applied.reason,
          currentSeq: applied.currentSeq,
          opIndex: applied.opIndex,
          blockId: applied.blockId,
          currentHash: applied.currentHash,
          currentRev: applied.currentRev,
          nearest: applied.nearest,
        };
      return {
        ok: true,
        value: {
          artifactId: input.artifactId,
          seq: applied.value.seq,
          applied: applied.value.applied,
          replayed: applied.value.replayed,
          published: applied.value.published,
          revisionId: applied.value.revisionId,
          publishedSeq: applied.value.publishedSeq,
          publish: applied.value.publish,
          publishFailure: applied.value.publishFailure,
          blocks: applied.value.blocks,
          deletedBlocks: applied.value.deletedBlocks,
          notices: applied.value.notices,
        },
      };
    },
    documentPublish: async (ownerId: string, artifactId: string) => {
      const gated = await gate(ownerId, artifactId);
      if (!gated.ok) return gated;
      const frozen = await publish({ store, storage, artifactId, now: NOW });
      if (!frozen.ok) return { ok: false, kind: frozen.kind, reason: frozen.reason };
      const value = frozen.value;
      if (value.revisionId === null || value.revisionNumber === null || value.seqFrom === null)
        return { ok: false, kind: "nothing_to_publish", reason: "no_pending_operations" };
      return {
        ok: true,
        value: {
          artifactId,
          revisionId: value.revisionId,
          revisionNumber: value.revisionNumber,
          seqFrom: value.seqFrom,
          seqTo: value.publishedSeq,
        },
      };
    },
  } as unknown as McpBackend;
  return { backend, store, storage, artifacts, drafts, operations, revisions, blockRows, seed };
}

type ToolPayload = Record<string, unknown>;
type ToolResult = { isError?: boolean; content?: unknown; structuredContent?: unknown };

const connect = async (
  workspace: ReturnType<typeof fakeWorkspace>,
  scopes: string[] = WRITE_SCOPES,
): Promise<{
  callTool: (name: string, args: ToolPayload) => Promise<ToolResult>;
  names: string[];
  tools: { name: string; _meta?: { ui?: unknown } }[];
}> => {
  const server = createArtifactTools({
    backend: workspace.backend,
    requireScope: "artifacts:write",
    readScope: "artifacts:read",
  })({ userId: OWNER, scopes });
  const client = new Client({ name: "document-tools-test", version: "0.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(clientTransport), client.connect(serverTransport)]);
  const tools = (await client.listTools()).tools as unknown as { name: string; _meta?: { ui?: unknown } }[];
  return {
    callTool: (name, args) => client.callTool({ name, arguments: args }) as Promise<ToolResult>,
    names: tools.map((tool) => tool.name),
    tools,
  };
};

const payloadOf = (result: ToolResult): ToolPayload =>
  JSON.parse(((result.content ?? []) as { text?: string }[])[0]?.text ?? "{}") as ToolPayload;
const ok = (result: ToolResult): ToolPayload => {
  assert.equal(result.isError ?? false, false, JSON.stringify(payloadOf(result)));
  return payloadOf(result);
};
const refused = (result: ToolResult, error: string): ToolPayload => {
  assert.equal(result.isError, true, `expected a typed refusal, got ${JSON.stringify(payloadOf(result))}`);
  const payload = payloadOf(result);
  assert.equal(payload.error, error, JSON.stringify(payload));
  return payload;
};
const textOf = (workspace: ReturnType<typeof fakeWorkspace>, artifactId: string): string => {
  const draft = workspace.drafts.get(artifactId);
  if (!draft) return "";
  return (draft.state as { text: string }).text;
};
const seqOf = (workspace: ReturnType<typeof fakeWorkspace>, artifactId: string): number | undefined =>
  workspace.drafts.get(artifactId)?.seq;

const BIG_DOCUMENT = (): string => {
  const section = (index: number): string =>
    `## Section ${index}\n\n${Array.from({ length: 1000 }, (_, word) => `w${index}-${word}`).join(" ")}`;
  return ["# Big document", ...Array.from({ length: 20 }, (_, index) => section(index + 1))].join("\n\n");
};

test("document_create creates a document inside the product with no upload step", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(await callTool("document_create", { title: "Notes" }));
  assert.deepEqual(Object.keys(created).sort(), [
    "artifactId",
    "notices",
    "observedSizeBytes",
    "pending",
    "revisionId",
    "revisionNumber",
    "seq",
    "sha256",
    "sizeBytes",
  ]);
  assert.deepEqual(created.pending, [], "a create without an outline has no pending block");
  assert.deepEqual(created.notices, [], "and nothing to notice");
  assert.equal(created.seq, 0);
  assert.equal(created.revisionNumber, 1);
  assert.equal("createUpload" in workspace.backend, false, "the created document needs no staging upload");
  assert.equal(workspace.revisions.length, 1, "the initial text is the first published snapshot");
  assert.equal(workspace.operations.length, 0, "creation writes no operation row");
  assert.equal(textOf(workspace, String(created.artifactId)), "# Notes\n", "the title seeds the first heading");
  const outline = ok(await callTool("document_outline", { artifactId: created.artifactId }));
  const blocks = outline.blocks as ToolPayload[];
  assert.deepEqual(
    blocks.map((block) => [block.kind, block.line, block.level]),
    [["heading", 1, 1]],
    "the seeded document is one level-one heading",
  );
});

test("one replace_text on a twenty-thousand-word document appends one operation row and no snapshot object", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const text = BIG_DOCUMENT();
  assert.equal(text.split(" ").length > 20_000, true, "the fixture is over twenty thousand words");
  const created = ok(await callTool("document_create", { title: "Big", text }));
  const indexed = ok(await callTool("document_outline", { artifactId: created.artifactId })).blocks as ToolPayload[];
  assert.equal(indexed.length > 1, true, "the fixture indexes its blocks before the edit");
  const revisionsBefore = workspace.revisions.length;
  const objectsBefore = workspace.storage.objects.size;
  const applied = ok(
    await callTool("document_apply", {
      artifactId: created.artifactId,
      baseSeq: 0,
      idempotencyKey: "edit-1",
      ops: [{ op: "replace_text", find: "w1-1 ", replace: "w1-1 edited " }],
    }),
  );
  const { blocks, deletedBlocks, notices, ...fixed } = applied;
  assert.deepEqual(notices, [], "a text edit ends no pending block");
  assert.deepEqual(fixed, {
    artifactId: created.artifactId,
    baseSeq: 0,
    seq: 1,
    applied: 1,
    replayed: false,
    published: false,
    revisionId: null,
    publishedSeq: 0,
    publish: "pending",
    publishFailure: null,
  });
  assert.equal((blocks as ToolPayload[]).length, 1, "the rewritten paragraph is the one changed block");
  const retired = deletedBlocks as string[];
  assert.equal(
    retired.includes(String((blocks as ToolPayload[])[0]?.id)),
    false,
    "a block the batch changed is never also reported as retired",
  );
  assert.equal(workspace.operations.length, 1, "exactly one operation row");
  assert.equal(workspace.operations[0]?.seq, 1);
  assert.equal(workspace.revisions.length, revisionsBefore, "no new snapshot object");
  assert.equal(workspace.storage.objects.size, objectsBefore, "nothing reached storage again");
  assert.match(textOf(workspace, String(created.artifactId)), /w1-1 edited w1-2/);
});

test("document_apply below the threshold reports published false and writes no snapshot", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(await callTool("document_create", { title: "Notes", text: "# Notes\n" }));
  const artifactId = String(created.artifactId);
  const before = workspace.storage.objects.size;
  const first = ok(
    await callTool("document_apply", {
      artifactId,
      baseSeq: 0,
      idempotencyKey: "edit-1",
      ops: [{ op: "append_blocks", text: "first" }],
    }),
  );
  const second = ok(
    await callTool("document_apply", {
      artifactId,
      baseSeq: 1,
      idempotencyKey: "edit-2",
      ops: [{ op: "append_blocks", text: "second" }],
    }),
  );
  assert.deepEqual([first.published, first.revisionId], [false, null]);
  assert.deepEqual([second.published, second.revisionId], [false, null]);
  assert.equal(workspace.operations.length, 2, "one operation row per accepted write");
  assert.equal(workspace.revisions.length, 1, "no snapshot below the threshold");
  assert.equal(workspace.storage.objects.size, before, "no snapshot object is written");
  assert.equal(workspace.artifacts.get(artifactId)?.publishedSeq, 0, "the published pointer stays where it was");
});

test("the operation that crosses the freeze threshold publishes the edited text", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(await callTool("document_create", { title: "Notes", text: "# Notes\n" }));
  const artifactId = String(created.artifactId);
  for (let index = 1; index <= 99; index += 1) {
    const applied = ok(
      await callTool("document_apply", {
        artifactId,
        baseSeq: index - 1,
        idempotencyKey: `op-${index}`,
        ops: [{ op: "append_blocks", text: `- block ${index}` }],
      }),
    );
    assert.deepEqual([applied.published, applied.revisionId], [false, null], `operation ${index} is below`);
  }
  assert.equal(workspace.revisions.length, 1, "ninety-nine operations create no snapshot");
  const crossing = ok(
    await callTool("document_apply", {
      artifactId,
      baseSeq: 99,
      idempotencyKey: "op-100",
      ops: [{ op: "replace_text", find: "# Notes", replace: "# Notes edited" }],
    }),
  );
  assert.equal(crossing.published, true, "the hundredth operation freezes");
  assert.equal(typeof crossing.revisionId, "string");
  assert.equal(workspace.revisions.length, 2, "exactly one new snapshot");
  const snapshot = workspace.revisions[1] as FakeRevision;
  assert.equal(snapshot.id, crossing.revisionId);
  assert.deepEqual([snapshot.seqFrom, snapshot.seqTo, snapshot.formatVersion], [1, 100, 1]);
  assert.equal(snapshot.revision, 2);
  const bytes = workspace.storage.objects.get(snapshot.storageKey);
  assert.ok(bytes, "the snapshot reaches storage");
  const published = new TextDecoder().decode(bytes);
  assert.equal(published, textOf(workspace, artifactId), "the snapshot bytes are the canonical text");
  assert.match(published, /# Notes edited/, "the snapshot a viewer reads carries the edit");
  assert.equal(createHash("sha256").update(bytes).digest("hex"), snapshot.sha256);
  assert.equal(workspace.artifacts.get(artifactId)?.publishedSeq, 100, "publishedSeq moves with the snapshot");
  assert.equal(workspace.artifacts.get(artifactId)?.currentRevisionId, snapshot.id);
  assert.equal(workspace.operations.length, 100, "every operation still has its own row");
});

test("document_publish freezes below the threshold and refuses when nothing is pending", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(await callTool("document_create", { title: "Notes", text: "# Notes\n" }));
  const artifactId = String(created.artifactId);
  ok(
    await callTool("document_apply", {
      artifactId,
      baseSeq: 0,
      idempotencyKey: "edit-1",
      ops: [{ op: "replace_text", find: "# Notes", replace: "# Published" }],
    }),
  );
  ok(
    await callTool("document_apply", {
      artifactId,
      baseSeq: 1,
      idempotencyKey: "edit-2",
      ops: [{ op: "append_blocks", text: "tail" }],
    }),
  );
  assert.equal(workspace.revisions.length, 1, "two operations alone publish nothing");
  const published = ok(await callTool("document_publish", { artifactId }));
  assert.deepEqual(published, {
    artifactId,
    revisionId: (workspace.revisions[1] as FakeRevision).id,
    revisionNumber: 2,
    seqFrom: 1,
    seqTo: 2,
  });
  const bytes = workspace.storage.objects.get((workspace.revisions[1] as FakeRevision).storageKey);
  assert.ok(bytes, "the published snapshot reaches storage");
  assert.equal(new TextDecoder().decode(bytes), textOf(workspace, artifactId));
  assert.match(new TextDecoder().decode(bytes), /# Published/);
  assert.equal(workspace.artifacts.get(artifactId)?.publishedSeq, 2);
  const again = refused(await callTool("document_publish", { artifactId }), "nothing_to_publish");
  assert.equal(again.message, "no_pending_operations", "the empty publish names its reason");
  assert.equal(workspace.revisions.length, 2, "a refused publish writes no snapshot");
  assert.equal(workspace.operations.length, 2);
  assert.equal(workspace.storage.objects.size, 2, "a refused publish writes no object");
});

test("the six previously registered document tools keep the answers they already had", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const shape = (payload: ToolPayload): string[] => Object.keys(payload).sort();
  const created = ok(await callTool("document_create", { title: "Notes", text: "# Title\n\nparagraph\n" }));
  assert.deepEqual(shape(created), [
    "artifactId",
    "notices",
    "observedSizeBytes",
    "pending",
    "revisionId",
    "revisionNumber",
    "seq",
    "sha256",
    "sizeBytes",
  ]);
  assert.deepEqual(
    [created.pending, created.notices],
    [[], []],
    "a create with text and no outline reports no skeleton and nothing to notice",
  );
  const projection = ["artifactId", "blockCount", "blocks", "kind", "lineCount", "seq"];
  assert.deepEqual(shape(ok(await callTool("document_outline", { artifactId: created.artifactId }))), projection);
  assert.deepEqual(shape(ok(await callTool("document_read", { artifactId: created.artifactId }))), projection);
  assert.deepEqual(shape(ok(await callTool("document_query", { artifactId: created.artifactId, kind: "heading" }))), [
    "artifactId",
    "matchCount",
    "matches",
    "seq",
    "truncated",
  ]);
  assert.deepEqual(shape(ok(await callTool("document_diff", { artifactId: created.artifactId, fromSeq: 0 }))), [
    "artifactId",
    "changeCount",
    "changes",
    "fromSeq",
    "toSeq",
    "truncated",
  ]);
  assert.deepEqual(
    shape(
      ok(
        await callTool("document_apply", {
          artifactId: created.artifactId,
          baseSeq: 0,
          idempotencyKey: "shape",
          ops: [{ op: "append_blocks", text: "tail" }],
        }),
      ),
    ),
    [
      "applied",
      "artifactId",
      "baseSeq",
      "blocks",
      "deletedBlocks",
      "notices",
      "publish",
      "publishFailure",
      "published",
      "publishedSeq",
      "replayed",
      "revisionId",
      "seq",
    ],
    "document_apply keeps its fields and reports the publication state and the block delta",
  );
});

test("a windowed read returns only the requested blocks or range and a far smaller payload", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const text = BIG_DOCUMENT();
  const created = ok(await callTool("document_create", { title: "Big", text }));
  const outline = ok(await callTool("document_outline", { artifactId: created.artifactId }));
  const blocks = outline.blocks as ToolPayload[];
  assert.equal(outline.lineCount, text.split("\n").length);
  assert.equal(JSON.stringify(outline).includes("w1-1"), false, "the outline never carries the text");
  const target = blocks[4] as ToolPayload;
  const window = ok(await callTool("document_read", { artifactId: created.artifactId, blockIds: [target.id] }));
  const readBlocks = window.blocks as ToolPayload[];
  assert.equal(readBlocks.length, 1);
  assert.equal(readBlocks[0]?.id, target.id);
  assert.equal(readBlocks[0]?.line, target.line);
  assert.equal(text.includes(String(readBlocks[0]?.text)), true, "the read text is the run of source lines");
  assert.equal(JSON.stringify(window).length * 10 < text.length, true, "the payload is far smaller than the document");
  const range = ok(await callTool("document_read", { artifactId: created.artifactId, from: 1, to: 3 }));
  assert.deepEqual(range.lines, text.split("\n").slice(0, 3));
  assert.equal(range.from, 1);
  assert.equal(range.to, 3);
  const projection = ok(await callTool("document_read", { artifactId: created.artifactId }));
  assert.equal(projection.blocks instanceof Array, true, "the default answer is the outline projection");
  assert.equal(Object.keys(projection).includes("lines"), false);
  assert.equal(JSON.stringify(projection).length * 10 < text.length, true);
});

test("document_outline and document_query return ids that document_read accepts", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(
    await callTool("document_create", {
      title: "Notes",
      text: "# Title\n\nintro paragraph\n\n- first\n- second\n\n```\ncode()\n```\n\n| a | b |\n| --- | --- |",
    }),
  );
  const outline = ok(await callTool("document_outline", { artifactId: created.artifactId }));
  const blocks = outline.blocks as ToolPayload[];
  assert.deepEqual(
    blocks.map((block) => block.kind),
    ["heading", "paragraph", "list-item", "list-item", "code-fence", "table"],
  );
  assert.equal(blocks[0]?.level, 1, "headings carry their level");
  assert.equal(blocks[1]?.level, undefined, "paragraphs carry no level");
  const byText = ok(await callTool("document_query", { artifactId: created.artifactId, text: "second" }));
  const byKind = ok(await callTool("document_query", { artifactId: created.artifactId, kind: "heading" }));
  assert.deepEqual(
    (byText.matches as ToolPayload[]).map((match) => Object.keys(match).sort()),
    [["id", "kind", "line"]],
    "query answers with ids and line numbers only",
  );
  for (const id of [
    ...blocks.map((block) => block.id),
    ...(byText.matches as ToolPayload[]).map((m) => m.id),
    ...(byKind.matches as ToolPayload[]).map((m) => m.id),
  ]) {
    const read = ok(await callTool("document_read", { artifactId: created.artifactId, blockIds: [id] }));
    assert.equal((read.blocks as ToolPayload[])[0]?.id, id, `document_read accepts ${String(id)}`);
  }
});

const BLOCK_ID_RE = /^b_[0-9a-f]{8}$/;
const BLOCK_HASH_RE = /^[0-9a-f]{16}$/;
const GUIDE = "# Guide\n\nintro paragraph\n\n- first\n- second\n\nclosing paragraph\n";

test("document_outline answers a minted id, hash and rev per block, and two calls agree", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(await callTool("document_create", { title: "Guide", text: GUIDE }));
  const first = ok(await callTool("document_outline", { artifactId: created.artifactId }));
  const blocks = first.blocks as ToolPayload[];
  assert.deepEqual(
    blocks.map((block) => block.kind),
    ["heading", "paragraph", "list-item", "list-item", "paragraph"],
  );
  for (const block of blocks) {
    assert.match(String(block.id), BLOCK_ID_RE, "every id is a minted block id, never derived from the text");
    assert.match(String(block.hash), BLOCK_HASH_RE);
    assert.equal(block.rev, 0, "an unpublished draft answers the sequence that last touched it");
  }
  const second = ok(await callTool("document_outline", { artifactId: created.artifactId }));
  assert.deepEqual(second.blocks, first.blocks, "a second outline answers the same ids, hashes and revs");
});

test("editing one block keeps every other block id and changes only that block's hash", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(await callTool("document_create", { title: "Guide", text: GUIDE }));
  const before = (ok(await callTool("document_outline", { artifactId: created.artifactId })).blocks as ToolPayload[]);
  const edited = ok(
    await callTool("document_apply", {
      artifactId: created.artifactId,
      baseSeq: 0,
      idempotencyKey: "edit-one-paragraph",
      ops: [{ op: "replace_text", find: "intro paragraph", replace: "intro paragraph extended" }],
    }),
  );
  assert.equal(edited.applied, 1);
  const after = (ok(await callTool("document_outline", { artifactId: created.artifactId })).blocks as ToolPayload[]);
  assert.equal(after.length, before.length, "a text replacement inside a block adds no block");
  assert.equal(after[1]?.id, before[1]?.id, "the edited block survives the edit with its id");
  assert.notEqual(after[1]?.hash, before[1]?.hash, "its content hash is the new one");
  assert.equal(after[1]?.rev, 1, "the edit sequence is the revision that touched it");
  for (const index of [0, 2, 3, 4]) {
    assert.equal(after[index]?.id, before[index]?.id, `block ${index} keeps its id`);
    assert.equal(after[index]?.hash, before[index]?.hash, `block ${index} keeps its hash`);
    assert.equal(after[index]?.rev, 0, `block ${index} was not touched by the edit`);
  }
});

test("document_read answers the text of the block its stable id names", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(await callTool("document_create", { title: "Guide", text: GUIDE }));
  const blocks = ok(await callTool("document_outline", { artifactId: created.artifactId })).blocks as ToolPayload[];
  const target = blocks[4] as ToolPayload;
  assert.equal(target.kind, "paragraph");
  const window = ok(await callTool("document_read", { artifactId: created.artifactId, blockIds: [target.id] }));
  const read = (window.blocks as ToolPayload[])[0] as ToolPayload;
  assert.equal(read.id, target.id, "the answer names the id that was asked for");
  assert.deepEqual([read.line, read.endLine], [target.line, target.endLine]);
  assert.equal(read.text, "closing paragraph");
});

test("reading the id of a deleted block answers unknown_block with the nearest live blocks", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(await callTool("document_create", { title: "Guide", text: GUIDE }));
  const before = ok(await callTool("document_outline", { artifactId: created.artifactId })).blocks as ToolPayload[];
  const target = before[3] as ToolPayload;
  assert.equal(target.line, 6, "the fixture puts the second list item on line six");
  ok(
    await callTool("document_apply", {
      artifactId: created.artifactId,
      baseSeq: 0,
      idempotencyKey: "delete-one-list-item",
      ops: [
        {
          op: "delete_range",
          start: { line: 6, column: 1 },
          end: { line: 7, column: 1 },
        },
      ],
    }),
  );
  const after = ok(await callTool("document_outline", { artifactId: created.artifactId })).blocks as ToolPayload[];
  assert.equal(
    after.some((block) => block.id === target.id),
    false,
    "a deleted block leaves the live index",
  );
  const gone = refused(
    await callTool("document_read", { artifactId: created.artifactId, blockIds: [target.id] }),
    "unknown_block",
  );
  assert.equal(gone.blockId, target.id);
  assert.equal(gone.deleted, true, "the index still knows the id and reports it as deleted");
  const nearest = gone.nearest as ToolPayload[];
  assert.equal(nearest.length, 3, "three live neighbours at most");
  assert.equal(
    nearest.some((block) => block.id === target.id),
    false,
    "the deleted id is never offered as its own neighbour",
  );
  for (const block of nearest) {
    assert.equal(after.some((live) => live.id === block.id), true, "every neighbour is a live block");
    assert.deepEqual(Object.keys(block).sort(), ["id", "kind", "line"]);
  }
  const distances = nearest.map((block) => Math.abs(Number(block.line) - Number(target.line)));
  assert.deepEqual(distances, [...distances].sort((left, right) => left - right), "nearest is ordered by line distance");
});

test("an artifact with no block index gets one on its first document_outline", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(await callTool("document_create", { title: "Guide", text: GUIDE }));
  assert.equal(workspace.blockRows.size, 0, "neither creation nor openDraft writes the index");
  const outline = ok(await callTool("document_outline", { artifactId: created.artifactId }));
  const rows = workspace.blockRows.get(String(created.artifactId));
  assert.ok(rows, "the first outline mints the index");
  assert.equal(rows.size, (outline.blocks as ToolPayload[]).length, "one row per scanned block");
  for (const row of rows.values()) {
    assert.equal(row.seq, 0, "the rows carry the draft sequence that minted them");
    assert.equal(row.rev, 0);
    assert.equal(row.deletedAt, null);
  }
  const again = ok(await callTool("document_outline", { artifactId: created.artifactId }));
  assert.deepEqual(again.blocks, outline.blocks, "the backfilled index is the one the second outline reads");
  assert.equal(workspace.blockRows.get(String(created.artifactId))?.size, rows.size, "a second outline mints nothing");
});

test("an index that disagrees with the draft text refuses with both counts instead of wrong ids", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(await callTool("document_create", { title: "Guide", text: GUIDE }));
  const outline = ok(await callTool("document_outline", { artifactId: created.artifactId }));
  const rows = workspace.blockRows.get(String(created.artifactId));
  assert.ok(rows);
  rows.delete((rows.values().next().value as BlockRecord).blockId);
  const drifted = refused(
    await callTool("document_outline", { artifactId: created.artifactId }),
    "block_index_out_of_sync",
  );
  assert.equal(drifted.scannedBlocks, (outline.blocks as ToolPayload[]).length);
  assert.equal(drifted.indexedBlocks, rows.size);
  const read = refused(
    await callTool("document_read", { artifactId: created.artifactId, blockIds: ["b_00000000"] }),
    "block_index_out_of_sync",
  );
  assert.equal(read.scannedBlocks, drifted.scannedBlocks, "a read by id refuses on the same drift");
  const lines = ok(await callTool("document_read", { artifactId: created.artifactId, from: 1, to: 1 }));
  assert.deepEqual(lines.lines, ["# Guide"], "a line window needs no index and still answers");
});

test("a stale baseSeq is refused with the current sequence", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(await callTool("document_create", { title: "Notes" }));
  ok(
    await callTool("document_apply", {
      artifactId: created.artifactId,
      baseSeq: 0,
      idempotencyKey: "edit-1",
      ops: [{ op: "append_blocks", text: "## More" }],
    }),
  );
  const stale = refused(
    await callTool("document_apply", {
      artifactId: created.artifactId,
      baseSeq: 0,
      idempotencyKey: "edit-2",
      ops: [{ op: "append_blocks", text: "## Later" }],
    }),
    "concurrent_edit",
  );
  assert.equal(stale.currentSeq, 1);
  assert.equal(workspace.operations.length, 1, "a stale write appends no row");
  assert.equal(seqOf(workspace, String(created.artifactId)), 1);
});

test("replaying the same idempotencyKey applies exactly once", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(await callTool("document_create", { title: "Notes" }));
  const args = {
    artifactId: created.artifactId,
    baseSeq: 0,
    idempotencyKey: "same-key",
    ops: [{ op: "append_blocks", text: "## Once" }],
  };
  const first = ok(await callTool("document_apply", args));
  const replay = ok(await callTool("document_apply", args));
  assert.equal(first.replayed, false);
  assert.equal(replay.replayed, true);
  assert.equal(replay.seq, 1);
  assert.equal(workspace.operations.length, 1, "the replay appends no row");
  assert.equal(textOf(workspace, String(created.artifactId)).match(/## Once/g)?.length, 1, "applied exactly once");
});

test("a stale block guard refuses the whole batch and names the live block", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(
    await callTool("document_create", { title: "Notes", text: "# Title\n\nfirst paragraph\n\nsecond paragraph\n" }),
  );
  const artifactId = String(created.artifactId);
  const outline = ok(await callTool("document_outline", { artifactId }));
  const blocks = outline.blocks as ToolPayload[];
  const target = blocks[1] as ToolPayload;
  const before = textOf(workspace, artifactId);
  const failure = refused(
    await callTool("document_apply", {
      artifactId,
      baseSeq: 0,
      idempotencyKey: "stale-guard",
      ops: [
        { op: "replace_block", blockId: target.id, markdown: "new first", ifHash: "0".repeat(64) },
        { op: "append_blocks", text: "## Extra" },
      ],
    }),
    "invalid_operation",
  );
  assert.equal(failure.message, "stale_block", "the named reason travels");
  assert.equal(failure.opIndex, 0, "the blocked operation index is reported");
  assert.equal(failure.blockId, target.id);
  assert.equal(failure.currentHash, target.hash, "the caller learns the live hash");
  assert.equal(failure.currentRev, target.rev, "and the live revision");
  assert.equal(textOf(workspace, artifactId), before, "nothing was written, not even the later operation");
  assert.equal(seqOf(workspace, artifactId), 0, "the sequence is unchanged");

  const fresh = await callTool("document_apply", {
      artifactId,
      baseSeq: 0,
      idempotencyKey: "fresh-guard",
    ops: [{ op: "replace_block", blockId: target.id, markdown: "new first", ifHash: target.hash }],
  });
  assert.equal(fresh.isError ?? false, false, JSON.stringify(fresh));
  const after = ok(await callTool("document_outline", { artifactId }));
  const rows = after.blocks as ToolPayload[];
  assert.equal(rows[1]?.id, target.id, "replace_block keeps the id it rewrote");
  assert.notEqual(rows[1]?.rev, target.rev, "the rewritten block records the batch that changed it");
  assert.notEqual(rows[1]?.hash, target.hash, "and the hash of its new text");
  assert.equal(textOf(workspace, artifactId), "# Title\n\nnew first\n\nsecond paragraph\n");
});

const GUARDED_DOC = "# Title\n\nfirst paragraph\n\nsecond paragraph\n";

test("two fully guarded batches on different blocks both apply, the second with a stale baseSeq", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(await callTool("document_create", { title: "Notes", text: GUARDED_DOC }));
  const artifactId = String(created.artifactId);
  const before = ok(await callTool("document_outline", { artifactId })).blocks as ToolPayload[];
  const first = ok(
    await callTool("document_apply", {
      artifactId,
      baseSeq: 0,
      idempotencyKey: "agent-a",
      ops: [{ op: "replace_block", blockId: before[1]?.id, markdown: "first paragraph, edited by A", ifHash: before[1]?.hash }],
    }),
  );
  assert.equal(first.seq, 1);
  const second = ok(
    await callTool("document_apply", {
      artifactId,
      baseSeq: 0,
      idempotencyKey: "agent-b",
      ops: [
        { op: "replace_block", blockId: before[2]?.id, markdown: "second paragraph, edited by B", ifHash: before[2]?.hash },
      ],
    }),
  );
  assert.equal(second.seq, 2, "a fully guarded batch applies at the current sequence");
  assert.equal(
    textOf(workspace, artifactId),
    "# Title\n\nfirst paragraph, edited by A\n\nsecond paragraph, edited by B\n",
    "both guarded edits landed on their own block",
  );
  assert.equal(workspace.operations.length, 2, "each guarded batch appended one row");
});

test("the same stale baseSeq still refuses an unguarded batch and writes nothing", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(await callTool("document_create", { title: "Notes", text: GUARDED_DOC }));
  const artifactId = String(created.artifactId);
  const before = ok(await callTool("document_outline", { artifactId })).blocks as ToolPayload[];
  ok(
    await callTool("document_apply", {
      artifactId,
      baseSeq: 0,
      idempotencyKey: "agent-a",
      ops: [{ op: "replace_block", blockId: before[1]?.id, markdown: "edited by A", ifHash: before[1]?.hash }],
    }),
  );
  const text = textOf(workspace, artifactId);
  const unguarded = refused(
    await callTool("document_apply", {
      artifactId,
      baseSeq: 0,
      idempotencyKey: "agent-b-text-op",
      ops: [
        { op: "replace_block", blockId: before[2]?.id, markdown: "edited by B", ifHash: before[2]?.hash },
        { op: "append_blocks", text: "appended by B" },
      ],
    }),
    "concurrent_edit",
  );
  assert.equal(unguarded.currentSeq, 1, "the caller learns the live sequence");
  assert.equal(textOf(workspace, artifactId), text, "the unguarded batch wrote nothing");
  assert.equal(seqOf(workspace, artifactId), 1, "and advanced no sequence");
  const unguardedWithoutGuard = refused(
    await callTool("document_apply", {
      artifactId,
      baseSeq: 0,
      idempotencyKey: "agent-b-no-guard",
      ops: [{ op: "replace_block", blockId: before[2]?.id, markdown: "edited by B again" }],
    }),
    "concurrent_edit",
  );
  assert.equal(unguardedWithoutGuard.currentSeq, 1, "a block op without ifHash leaves the batch unguarded");
  assert.equal(textOf(workspace, artifactId), text, "still nothing written");
});

test("a fully guarded batch with a stale guard refuses and leaves the text and sequence untouched", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(await callTool("document_create", { title: "Notes", text: GUARDED_DOC }));
  const artifactId = String(created.artifactId);
  const before = ok(await callTool("document_outline", { artifactId })).blocks as ToolPayload[];
  ok(
    await callTool("document_apply", {
      artifactId,
      baseSeq: 0,
      idempotencyKey: "agent-a",
      ops: [{ op: "replace_block", blockId: before[1]?.id, markdown: "edited by A", ifHash: before[1]?.hash }],
    }),
  );
  const text = textOf(workspace, artifactId);
  const stale = refused(
    await callTool("document_apply", {
      artifactId,
      baseSeq: 0,
      idempotencyKey: "agent-b-stale-guard",
      ops: [
        { op: "replace_block", blockId: before[1]?.id, markdown: "edited by B", ifHash: before[1]?.hash },
        { op: "replace_block", blockId: before[2]?.id, markdown: "also edited by B", ifHash: before[2]?.hash },
      ],
    }),
    "invalid_operation",
  );
  assert.equal(stale.message, "stale_block", "the guard that no longer matches names its reason");
  assert.equal(stale.opIndex, 0);
  assert.equal(stale.blockId, before[1]?.id);
  assert.equal(textOf(workspace, artifactId), text, "one stale guard refuses the whole guarded batch");
  assert.equal(seqOf(workspace, artifactId), 1, "and writes no sequence");
});

test("the reply names exactly the blocks it changed or minted and the ids it retired", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(await callTool("document_create", { title: "Guide", text: GUIDE }));
  const artifactId = String(created.artifactId);
  const before = ok(await callTool("document_outline", { artifactId })).blocks as ToolPayload[];
  const edited = before[1] as ToolPayload;
  const retired = before[3] as ToolPayload;
  const applied = ok(
    await callTool("document_apply", {
      artifactId,
      baseSeq: 0,
      idempotencyKey: "delta-batch",
      ops: [
        { op: "replace_block", blockId: edited.id, markdown: "intro paragraph extended", ifHash: edited.hash },
        { op: "insert_blocks", afterBlockId: before[0]?.id, markdown: "a brand new note" },
        { op: "delete_block", blockId: retired.id, ifHash: retired.hash },
      ],
    }),
  );
  const changed = applied.blocks as ToolPayload[];
  assert.deepEqual(
    changed.map((block) => Object.keys(block).sort()),
    [
      ["endLine", "hash", "id", "line", "rev"],
      ["endLine", "hash", "id", "line", "rev"],
    ],
    "every changed block answers id, line, endLine, hash and rev",
  );
  const after = ok(await callTool("document_outline", { artifactId })).blocks as ToolPayload[];
  const afterById = new Map(after.map((block) => [String(block.id), block] as const));
  const changedIds = changed.map((block) => String(block.id)).sort();
  const minted = after.filter((block) => !before.some((row) => row.id === block.id));
  assert.equal(minted.length, 1, "the inserted block is the only minted one");
  assert.deepEqual(
    changedIds,
    [String(edited.id), String(minted[0]?.id)].sort(),
    "the reply lists the rewritten block and the minted one, and nothing else",
  );
  for (const block of changed) {
    const live = afterById.get(String(block.id));
    assert.ok(live, "a listed block is live after the batch");
    assert.deepEqual([block.line, block.endLine, block.hash, block.rev], [live.line, live.endLine, live.hash, live.rev]);
  }
  assert.deepEqual(applied.deletedBlocks, [retired.id], "the retired block id is reported");
  assert.equal(
    after.some((block) => block.id === retired.id),
    false,
    "a retired id is no longer live",
  );
  const nothing = ok(
    await callTool("document_apply", {
      artifactId,
      baseSeq: applied.seq,
      idempotencyKey: "no-op",
      ops: [
        {
          op: "replace_block",
          blockId: edited.id,
          markdown: "intro paragraph extended",
          ifHash: afterById.get(String(edited.id))?.hash,
        },
      ],
    }),
  );
  assert.deepEqual(nothing.blocks, [], "a batch that changes no block answers an empty blocks array");
  assert.deepEqual(nothing.deletedBlocks, [], "and no retired ids");
});

test("a batch with a failing operation reports its index and leaves the text and sequence unchanged", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(await callTool("document_create", { title: "Notes", text: "# Title\n\nkept\n" }));
  const before = textOf(workspace, String(created.artifactId));
  const failure = refused(
    await callTool("document_apply", {
      artifactId: created.artifactId,
      baseSeq: 0,
      idempotencyKey: "bad-batch",
      ops: [
        { op: "append_blocks", text: "## Extra" },
        { op: "replace_text", find: "absent", replace: "nothing" },
      ],
    }),
    "invalid_operation",
  );
  assert.equal(failure.opIndex, 1, "the failing operation index is reported");
  assert.equal(failure.message, "text_not_found", "the named reason travels");
  assert.equal(textOf(workspace, String(created.artifactId)), before, "the text is unchanged");
  assert.equal(seqOf(workspace, String(created.artifactId)), 0, "the sequence is unchanged");
  assert.equal(workspace.operations.length, 1, "the refused batch appends its rejected row");
  assert.equal(workspace.operations[0]?.result, "rejected");
  const outline = ok(await callTool("document_outline", { artifactId: created.artifactId }));
  assert.equal(outline.seq, 0, "the tool still reports the unchanged sequence");
  assert.equal((outline.blocks as ToolPayload[]).length, 2, "no partial application");
});

test("document_diff reports a change made through the service by another author", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(
    await callTool("document_create", { title: "Notes", text: "# Title\n\nfirst paragraph\n\nsecond paragraph\n" }),
  );
  const artifactId = String(created.artifactId);
  ok(
    await callTool("document_apply", {
      artifactId,
      baseSeq: 0,
      idempotencyKey: "agent-1",
      ops: [{ op: "replace_text", find: "second paragraph", replace: "second paragraph edited" }],
    }),
  );
  const human = await applyOperations({
    store: workspace.store,
    storage: workspace.storage,
    artifactId,
    authorKind: "person",
    authorId: "human-1",
    baseSeq: 1,
    idempotencyKey: "human-edit",
    ops: [{ op: "replace_text", find: "# Title", replace: "# Renamed" }],
    now: NOW,
  });
  assert.equal(human.ok, true, human.ok ? "" : human.reason);
  const diff = ok(await callTool("document_diff", { artifactId, fromSeq: 1 }));
  assert.equal(diff.fromSeq, 1);
  assert.equal(diff.toSeq, 2, "the current sequence is the default right side");
  const changes = diff.changes as ToolPayload[];
  assert.equal(changes.length, 1, "only the block the other author changed is reported");
  assert.equal(changes[0]?.status, "changed");
  assert.equal(changes[0]?.line, 1);
  assert.equal(changes[0]?.fromLine, 1);
  assert.equal(typeof changes[0]?.id, "string");
  assert.equal(typeof changes[0]?.fromId, "string");
  assert.notEqual(changes[0]?.id, changes[0]?.fromId, "a changed block keeps its previous identity as fromId");
  const fromCreation = ok(await callTool("document_diff", { artifactId, fromSeq: 0, toSeq: 2 }));
  assert.deepEqual(
    (fromCreation.changes as ToolPayload[]).map((change) => change.status),
    ["changed", "changed"],
    "both edits are reported against the created document",
  );
});

test("every document_* tool refuses a kind whose write mode is not text operations", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const html = workspace.seed({ ownerId: OWNER, title: "Page", kind: "html", text: "<p>page</p>" });
  const refusals: [string, ToolPayload][] = [
    ["document_outline", { artifactId: html.artifactId }],
    ["document_read", { artifactId: html.artifactId }],
    ["document_query", { artifactId: html.artifactId, text: "page" }],
    ["document_diff", { artifactId: html.artifactId, fromSeq: 0 }],
    [
      "document_apply",
      { artifactId: html.artifactId, baseSeq: 0, idempotencyKey: "html", ops: [{ op: "append_blocks", text: "x" }] },
    ],
    ["document_publish", { artifactId: html.artifactId }],
    ["document_create", { title: "Page", kind: "html" }],
  ];
  for (const [name, args] of refusals) {
    const payload = refused(await callTool(name, args), "wrong_kind");
    if (name !== "document_create") assert.equal(payload.kind, "html", `${name} names the refused kind`);
  }
  assert.equal(workspace.drafts.has(html.artifactId), false, "a refused kind materialises no draft");
  assert.equal(workspace.operations.length, 0, "a refused kind writes no operation");
  assert.equal(workspace.revisions.length, 1, "a refused create adds no snapshot");
});

test("every document_* tool checks the scope of its own call", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace, []);
  const calls: [string, ToolPayload][] = [
    ["document_create", { title: "Notes" }],
    ["document_outline", { artifactId: "artifact-1" }],
    ["document_read", { artifactId: "artifact-1" }],
    ["document_query", { artifactId: "artifact-1", text: "x" }],
    ["document_diff", { artifactId: "artifact-1", fromSeq: 0 }],
    [
      "document_apply",
      { artifactId: "artifact-1", baseSeq: 0, idempotencyKey: "k", ops: [{ op: "append_blocks", text: "x" }] },
    ],
    ["document_publish", { artifactId: "artifact-1" }],
  ];
  for (const [name, args] of calls) refused(await callTool(name, args), "insufficient_scope");
  assert.equal(workspace.revisions.length, 0, "no scope means no write");
});

test("the document tools register alongside every artifact tool", async () => {
  const workspace = fakeWorkspace();
  const { names } = await connect(workspace);
  assert.deepEqual(names.slice().sort(), [...ARTIFACT_TOOL_NAMES].sort());
  for (const name of [
    "artifact_write",
    "artifact_edit_lines",
    "artifact_get_markdown",
    "artifact_commit",
    "artifact_start_upload",
  ])
    assert.equal(names.includes(name), true, `${name} stays registered`);
});

test("the document tools answer in JSON only: no UI binding, no HTML and no URLs", async () => {
  const workspace = fakeWorkspace();
  const { callTool, tools } = await connect(workspace);
  for (const name of DOCUMENT_TOOL_NAMES) {
    const tool = tools.find((candidate) => candidate.name === name);
    assert.ok(tool, `${name} is advertised`);
    assert.equal(tool._meta?.ui, undefined, `${name} binds no UI resource`);
  }
  const created = ok(await callTool("document_create", { title: "Notes", text: "# Title\n\nparagraph\n" }));
  const responses = [
    created,
    ok(await callTool("document_outline", { artifactId: created.artifactId })),
    ok(await callTool("document_read", { artifactId: created.artifactId })),
    ok(await callTool("document_query", { artifactId: created.artifactId, kind: "heading" })),
    ok(await callTool("document_diff", { artifactId: created.artifactId, fromSeq: 0 })),
    ok(
      await callTool("document_apply", {
        artifactId: created.artifactId,
        baseSeq: 0,
        idempotencyKey: "json-only",
        ops: [{ op: "append_blocks", text: "tail" }],
      }),
    ),
    ok(await callTool("document_publish", { artifactId: created.artifactId })),
  ];
  for (const response of responses) {
    const serialized = JSON.stringify(response);
    assert.equal(serialized.includes("<"), false, "no HTML reaches the wire");
    assert.equal(/https?:\/\//.test(serialized), false, "no URL reaches the wire");
  }
});

const skeletonOf = (title: string, intents: readonly string[]): string =>
  [`# ${title}`, ...intents.map((intent) => `${PENDING_MARKER} ${intent}`)].join("\n\n") + "\n";

test("a document is born as a skeleton of pending sections that later become content", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const intents = ["Context", "Decision", "Follow-up"];
  const created = ok(
    await callTool("document_create", { title: "RFC", outline: intents.map((intent) => ({ intent })) }),
  );
  const artifactId = String(created.artifactId);
  assert.equal(textOf(workspace, artifactId), skeletonOf("RFC", intents), "the title plus one pending block per intent");
  const pending = created.pending as ToolPayload[];
  assert.deepEqual(
    pending.map((entry) => entry.intent),
    intents,
    "the creation reports each section with its intent",
  );
  for (const entry of pending) assert.match(String(entry.id), /^b_[0-9a-f]{8}$/);
  assert.equal(new Set(pending.map((entry) => entry.id)).size, 3, "every section has its own id");
  assert.deepEqual(created.notices, [], "a creation has nothing to notice");

  const outlined = ok(await callTool("document_outline", { artifactId })).blocks as ToolPayload[];
  assert.deepEqual(
    outlined.map((block) => [block.kind, block.intent]),
    [
      ["heading", undefined],
      ["pending", "Context"],
      ["pending", "Decision"],
      ["pending", "Follow-up"],
    ],
    "the index holds the skeleton blocks with their kind and intent",
  );
  assert.deepEqual(
    outlined.slice(1).map((block) => block.id),
    pending.map((entry) => entry.id),
    "the ids the creation reported are the indexed ids",
  );

  const read = ok(
    await callTool("document_read", { artifactId, blockIds: pending.map((entry) => entry.id) }),
  );
  assert.deepEqual(
    (read.blocks as ToolPayload[]).map((block) => block.intent),
    intents,
    "reading a pending block by id answers its intent",
  );
  const queried = ok(await callTool("document_query", { artifactId, kind: "pending" }));
  assert.equal(queried.matchCount, 3, "pending is queryable by kind");

  const heading = outlined[0] as ToolPayload;
  const edited = ok(
    await callTool("document_apply", {
      artifactId,
      baseSeq: 0,
      idempotencyKey: "retitle",
      ops: [{ op: "replace_block", blockId: heading.id, markdown: "# RFC v2" }],
    }),
  );
  assert.deepEqual(edited.notices, [], "editing a filled block ends no pending block");
  const after = ok(await callTool("document_outline", { artifactId })).blocks as ToolPayload[];
  assert.deepEqual(
    after.slice(1).map((block) => [block.id, block.intent]),
    pending.map((entry) => [entry.id, entry.intent]),
    "editing another block keeps every pending id stable",
  );
});

test("replacing or deleting a pending block ends it and says so in the notices", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(
    await callTool("document_create", { title: "Spec", outline: [{ intent: "Scope" }, { intent: "Plan" }] }),
  );
  const artifactId = String(created.artifactId);
  const pending = created.pending as ToolPayload[];
  const scope = pending[0] as ToolPayload;
  const plan = pending[1] as ToolPayload;
  const filled = ok(
    await callTool("document_apply", {
      artifactId,
      baseSeq: 0,
      idempotencyKey: "fill-scope",
      ops: [{ op: "replace_block", blockId: scope.id, markdown: "## Scope\n\nWhat this covers." }],
    }),
  );
  assert.deepEqual(filled.notices, [{ code: "pending_ended", ids: [scope.id] }], "the ended block is named");
  const rewritten = filled.blocks as ToolPayload[];
  assert.deepEqual(
    [rewritten.length, rewritten[0]?.id, rewritten[1]?.line],
    [2, scope.id, 5],
    "replace_block keeps the id it rewrote and mints the block its new content adds",
  );
  assert.equal(
    textOf(workspace, artifactId),
    `# Spec\n\n## Scope\n\nWhat this covers.\n\n${PENDING_MARKER} Plan\n`,
    "the skeleton block became its content in place",
  );
  const outlined = ok(await callTool("document_outline", { artifactId })).blocks as ToolPayload[];
  const filledBlock = outlined.find((block) => block.id === scope.id) as ToolPayload;
  assert.equal(filledBlock.kind, "heading", "the filled block is no longer pending");
  assert.equal("intent" in filledBlock, false, "and carries no intent");
  const stillPending = outlined.find((block) => block.id === plan.id) as ToolPayload;
  assert.deepEqual([stillPending.kind, stillPending.intent], ["pending", "Plan"], "the other section still waits");

  const dropped = ok(
    await callTool("document_apply", {
      artifactId,
      baseSeq: 1,
      idempotencyKey: "drop-plan",
      ops: [{ op: "delete_block", blockId: plan.id }],
    }),
  );
  assert.deepEqual(dropped.notices, [{ code: "pending_ended", ids: [plan.id] }], "a deleted pending block also ends");
  assert.equal(textOf(workspace, artifactId), "# Spec\n\n## Scope\n\nWhat this covers.\n");
});

test("an invalid outline refuses with validation and creates nothing", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const blank = refused(
    await callTool("document_create", { title: "Spec", outline: [{ intent: "   " }] }),
    "validation",
  );
  assert.equal(blank.message, "outline_intent_out_of_range", "an empty intent names its range");
  const crowded = refused(
    await callTool("document_create", {
      title: "Spec",
      outline: Array.from({ length: 21 }, (_, index) => ({ intent: `Section ${index + 1}` })),
    }),
    "validation",
  );
  assert.equal(crowded.message, "outline_exceeds_the_section_cap", "more than twenty sections is refused");
  const split = refused(
    await callTool("document_create", { title: "Spec", outline: [{ intent: "two\nlines" }] }),
    "validation",
  );
  assert.equal(split.message, "outline_intent_is_one_line", "a section intent is a single line");
  const both = refused(
    await callTool("document_create", { title: "Spec", text: "# Spec\n", outline: [{ intent: "Scope" }] }),
    "validation",
  );
  assert.equal(both.message, "outline_and_text_are_exclusive", "text and outline never fight over the first draft");
  assert.equal(workspace.artifacts.size, 0, "a refused outline creates no artifact");
  assert.equal(workspace.drafts.size, 0, "and no draft");
});
