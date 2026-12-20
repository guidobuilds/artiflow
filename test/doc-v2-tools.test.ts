import assert from "node:assert/strict";
import { test } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import {
  validateDocV2State,
  type DocV2HeadingNode,
  type DocV2ImageNode,
  type DocV2ParagraphNode,
  type DocV2State,
} from "@artiflow/domain/doc-v2";
import { buildAnchorMap, type DocV2Anchor } from "@artiflow/domain/doc-v2-operations";
import type { McpBackend, McpDocV2Draft, McpResult } from "@artiflow/mcp-server/ports";
import { createDocV2SyncAuthority } from "../apps/api/src/collab/doc-v2-sync.ts";
import {
  createDocV2ReadPort,
  createDocV2WriteTransport,
  wrapDocV2PersistenceMetadata,
} from "../apps/api/src/domain/documents/doc-v2-tool-transport.ts";
import type {
  DocV2CommitInput,
  DocV2CommitOutcome,
  DocV2PersistenceStore,
  DocV2RequestRecord,
  DocV2StoredDraft,
} from "../apps/api/src/domain/documents/doc-v2-persistence.ts";
import type { TabRecord } from "../apps/api/src/domain/documents/service.ts";
import { createArtifactTools } from "../apps/api/src/mcp/artifact-tools.ts";
import { jsonPayloadOf } from "./mcp-reply.ts";

const OWNER = "user-owner-1";
const recordOf = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
const ARTIFACT = "artifact-doc-v2-1";
const nodeIdOf = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;
const CAPS = {
  maxArtifactBytes: 16_777_216,
  maxChunkBytes: 1_048_576,
  maxCommentBody: 2000,
  maxCommentQuote: 500,
};

const heading = (nodeId: string, level: number, text: string): DocV2HeadingNode => ({
  type: "heading",
  attrs: { nodeId, level },
  content: [{ type: "text", text }],
});

const paragraph = (nodeId: string, text: string): DocV2ParagraphNode => ({
  type: "paragraph",
  attrs: { nodeId },
  content: [{ type: "text", text }],
});

const image = (nodeId: string, alt: string): DocV2ImageNode => ({
  type: "image",
  attrs: {
    nodeId,
    kind: "asset",
    sha256: "a".repeat(64),
    alt,
    caption: "Caption",
    width: 640,
    alignment: "center",
  },
});

const mathBlock = (nodeId: string, source: string) => ({
  type: "mathBlock" as const,
  attrs: { nodeId, source },
});

const rawState = (content: unknown[]): Record<string, unknown> => ({
  formatVersion: 2,
  kind: "doc",
  doc: { type: "doc", attrs: { schemaVersion: 1 }, content },
});

const okState = (input: unknown): DocV2State => {
  const validated = validateDocV2State(input);
  assert.equal(validated.ok, true, validated.ok ? "" : `${validated.error.reason} at ${validated.error.pointer}`);
  if (!validated.ok) throw new Error("invalid fixture");
  return validated.value;
};

const initialDraft = (): DocV2StoredDraft => ({
  tabId: "main",
  seq: 0,
  formatVersion: 2,
  state: okState(
    rawState([
      heading(nodeIdOf(1), 1, "Section one"),
      paragraph(nodeIdOf(2), "First paragraph."),
      heading(nodeIdOf(3), 2, "Subsection"),
      paragraph(nodeIdOf(4), "Second paragraph."),
      image(nodeIdOf(5), "Old alt"),
      mathBlock(nodeIdOf(6), "x^2"),
    ]),
  ),
  anchors: [] as DocV2Anchor[],
  anchorMap: buildAnchorMap([]),
  protectedNodes: [],
});

type Access = {
  exists: boolean;
  canWrite: boolean;
  canRead?: boolean;
  role?: string;
  active?: boolean;
};

type StoredLog = {
  artifactId: string;
  tabId: string;
  seq: number;
  baseSeq: number;
  authorId: string;
  authorKind: "agent" | "person";
  surface: "web" | "mcp" | "plugin" | "api";
  transactionId: string;
  sessionId: string;
  incarnation: string;
  payloadDigest: string;
  idempotencyKey: string;
  ops: unknown;
  result: string;
  createdAt: Date;
};

function fakeStore(initial: {
  drafts: DocV2StoredDraft[];
  access?: Record<string, Access>;
  publishedSeq?: number;
  revisionId?: string | null;
}) {
  const state = {
    drafts: new Map<string, DocV2StoredDraft>(initial.drafts.map((draft) => [draft.tabId, draft] as const)),
    requests: new Map<string, DocV2RequestRecord>(),
    commits: [] as DocV2CommitInput[],
    logs: [] as StoredLog[],
    access: new Map<string, Access>(
      Object.entries(initial.access ?? { [OWNER]: { exists: true, canWrite: true, canRead: true, role: "owner" } }),
    ),
  };
  const store: DocV2PersistenceStore = {
    async readDocV2Access({ authorId }) {
      const entry = state.access.get(authorId);
      if (entry === undefined) return { exists: false, canWrite: false, canRead: false, role: "none", active: false };
      const role = entry.role ?? (entry.canWrite ? "owner" : entry.canRead === false ? "none" : "reader");
      return {
        exists: entry.exists,
        canWrite: entry.canWrite,
        canRead: entry.canRead ?? entry.canWrite,
        role,
        active: entry.active ?? true,
      };
    },
    async readDocV2Request(requestKey) {
      return state.requests.get(requestKey) ?? null;
    },
    async readDocV2Drafts() {
      return { tabIds: [...state.drafts.keys()], drafts: [...state.drafts.values()] };
    },
    async commitDocV2Batch(input): Promise<DocV2CommitOutcome> {
      state.commits.push(input);
      const existing = state.requests.get(input.requestKey);
      if (existing !== undefined) {
        return existing.artifactId === input.artifactId && existing.requestDigest === input.requestDigest
          ? { status: "replayed", record: existing }
          : { status: "payload_mismatch", record: existing };
      }
      const currentSeqs: Record<string, number> = {};
      for (const expected of input.expectedTabs) {
        const row = state.drafts.get(expected.tabId);
        if (row === undefined) return { status: "not_found" };
        currentSeqs[expected.tabId] = row.seq;
        if (row.seq !== expected.seq || row.formatVersion !== 2) return { status: "concurrent_edit", currentSeqs };
        if (expected.protectedNodes !== undefined) {
          const left = [...(row.protectedNodes ?? [])].sort().join(",");
          const right = [...expected.protectedNodes].sort().join(",");
          if (left !== right) return { status: "concurrent_edit", currentSeqs };
        }
      }
      for (const entry of input.logs) {
        state.logs.push({
          artifactId: input.artifactId,
          tabId: entry.tabId,
          seq: entry.seq,
          baseSeq: entry.baseSeq,
          authorId: input.actor.authorId,
          authorKind: input.actor.authorKind,
          surface: input.actor.surface,
          transactionId: entry.transactionId,
          sessionId: input.actor.sessionId,
          incarnation: input.actor.incarnation,
          payloadDigest: entry.payloadDigest,
          idempotencyKey: entry.idempotencyKey,
          ops: entry.payload,
          result: "applied",
          createdAt: input.now,
        });
      }
      for (const tab of input.affectedTabs) {
        state.drafts.set(tab.tabId, {
          tabId: tab.tabId,
          seq: tab.seq,
          formatVersion: 2,
          state: tab.state,
          anchors: tab.anchors,
          anchorMap: tab.anchorMap,
          protectedNodes: [...(tab.protectedNodes ?? [])],
        });
      }
      state.requests.set(input.requestKey, {
        requestKey: input.requestKey,
        artifactId: input.artifactId,
        requestDigest: input.requestDigest,
        authorId: input.actor.authorId,
        authorKind: input.actor.authorKind,
        surface: input.actor.surface,
        sessionId: input.actor.sessionId,
        incarnation: input.actor.incarnation,
        transactionIds: input.summary.transactionIds,
        result: input.summary,
        createdAt: input.now,
      });
      return { status: "committed" };
    },
    async readDocV2Log({ artifactId, tabId }) {
      return state.logs.filter(
        (entry) => entry.artifactId === artifactId && (tabId === undefined || entry.tabId === tabId),
      );
    },
  };
  const documents = {
    readTabs: async (): Promise<TabRecord[]> => [
      {
        artifactId: ARTIFACT,
        tabId: "main",
        name: "Main",
        position: 0,
        publishedSeq: initial.publishedSeq ?? 0,
        currentRevisionId: initial.revisionId ?? null,
      },
    ],
  };
  return { store, documents, state };
}

const roomSerializer = () => {
  const queues = new Map<string, Promise<void>>();
  const active = { current: 0, max: 0 };
  const rooms: string[] = [];
  const serialize = async <T>(room: { artifactId: string; tabId: string }, run: () => Promise<T>): Promise<T> => {
    const key = `${room.artifactId}:${room.tabId}`;
    rooms.push(key);
    const previous = queues.get(key) ?? Promise.resolve();
    const next = previous.then(async () => {
      active.current += 1;
      active.max = Math.max(active.max, active.current);
      try {
        return await run();
      } finally {
        active.current -= 1;
      }
    });
    const tail = next.then(
      () => undefined,
      () => undefined,
    );
    queues.set(key, tail);
    return next;
  };
  return { serialize, active, rooms };
};

type ToolResult = { isError?: boolean; content?: unknown; structuredContent?: unknown };
type ToolPayload = Record<string, unknown>;

const connect = async (input: {
  fake: ReturnType<typeof fakeStore>;
  scopes?: string[];
  withWrite?: boolean;
  serializer?: ReturnType<typeof roomSerializer>;
}) => {
  const readPort = createDocV2ReadPort({
    store: input.fake.store,
    documents: input.fake.documents,
    surface: "mcp",
  });
  const authority = createDocV2SyncAuthority({ store: wrapDocV2PersistenceMetadata(input.fake.store) });
  const transport =
    input.withWrite === true
      ? createDocV2WriteTransport({
          store: input.fake.store,
          documents: input.fake.documents,
          surface: "mcp",
          applyExternal: (external) => authority.applyExternal(external),
        })
      : undefined;
  const backend = {
    caps: CAPS,
    docV2Read: (call: Parameters<typeof readPort>[0]): Promise<McpResult<McpDocV2Draft>> => readPort(call),
  } as unknown as McpBackend;
  const server = createArtifactTools({
    backend,
    requireScope: "artifacts:write",
    readScope: "artifacts:read",
    ...(transport === undefined ? {} : { docV2Write: transport }),
  })({ userId: OWNER, scopes: input.scopes ?? ["artifacts:read", "artifacts:write"] });
  const client = new Client({ name: "doc-v2-tools-test", version: "0.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(clientTransport), client.connect(serverTransport)]);
  const call = (name: string, args: Record<string, unknown>) =>
    client.callTool({ name, arguments: args }) as Promise<ToolResult>;
  const ok = async (name: string, args: Record<string, unknown>): Promise<ToolPayload> => {
    const result = await call(name, args);
    const payload = jsonPayloadOf(result);
    assert.equal(result.isError ?? false, false, JSON.stringify(payload));
    return payload;
  };
  const refused = async (name: string, args: Record<string, unknown>): Promise<ToolPayload> => {
    const result = await call(name, args);
    const payload = jsonPayloadOf(result);
    assert.equal(result.isError, true, `expected refusal, got ${JSON.stringify(payload)}`);
    return payload;
  };
  return { call, ok, refused, readPort, transport };
};

test("document_v2_read answers compact outline, selective nodes, sections, ranges, pagination and guards", async () => {
  const fake = fakeStore({
    drafts: [initialDraft()],
    publishedSeq: 0,
    revisionId: "revision-1",
  });
  const client = await connect({ fake });
  const outline = await client.ok("document_v2_read", { artifactId: ARTIFACT });
  assert.equal(outline.formatVersion, 2);
  assert.equal(outline.mode, "outline");
  assert.equal(outline.blockCount, 6);
  assert.ok(Number(outline.totalNodes) > 6);
  assert.equal((outline.blocks as Record<string, unknown>[]).length, 6);
  const firstHeading = (outline.blocks as Record<string, unknown>[])[0] as Record<string, unknown>;
  assert.equal(firstHeading.nodeId, nodeIdOf(1));
  assert.equal(firstHeading.level, 1);
  assert.equal(firstHeading.textPreview, "Section one");
  const guard = firstHeading.guard as { kind: string; guard: { nodeId: string; digest: string } };
  assert.equal(guard.kind, "id");
  assert.equal(guard.guard.nodeId, nodeIdOf(1));
  assert.match(guard.guard.digest, /^[0-9a-f]{64}$/);
  assert.equal((outline.versionState as Record<string, unknown>).draftSeq, 0);

  const paged = await client.ok("document_v2_read", { artifactId: ARTIFACT, mode: "outline", offset: 1, limit: 2 });
  assert.equal((paged.blocks as unknown[]).length, 2);
  assert.equal(paged.truncated, true);
  assert.equal(paged.nextOffset, 3);

  const section = await client.ok("document_v2_read", {
    artifactId: ARTIFACT,
    mode: "nodes",
    section: "Section one",
    offset: 0,
    limit: 50,
  });
  assert.equal(section.selector && (section.selector as Record<string, unknown>).kind, "section");
  const sectionEntries = section.entries as Record<string, unknown>[];
  assert.equal(sectionEntries[0]?.nodeId, nodeIdOf(1));
  assert.equal(
    sectionEntries.some((entry) => entry.nodeId === nodeIdOf(2)),
    true,
  );
  assert.equal(sectionEntries.at(-1)?.nodeId, nodeIdOf(6));

  const byId = await client.ok("document_v2_read", {
    artifactId: ARTIFACT,
    mode: "nodes",
    nodeIds: [nodeIdOf(2)],
  });
  const idEntries = byId.entries as Record<string, unknown>[];
  const first = idEntries[0] as Record<string, unknown>;
  assert.equal(first.nodeId, nodeIdOf(2));
  assert.equal(first.type, "paragraph");
  assert.equal((first.attrs as Record<string, unknown>).nodeId, nodeIdOf(2));
  assert.equal((first.guard as Record<string, unknown>).kind, "id");
  assert.equal(
    idEntries.some((entry) => entry.type === "text" && entry.text === "First paragraph."),
    true,
  );

  const range = await client.ok("document_v2_read", {
    artifactId: ARTIFACT,
    mode: "nodes",
    range: { start: 1, end: 3 },
    includeGuards: false,
    includeAttrs: false,
  });
  assert.equal((range.entries as unknown[]).length, 2);
  assert.equal(range.matchCount, 2);
  for (const entry of range.entries as Record<string, unknown>[]) {
    assert.equal("guard" in entry, false);
    assert.equal("attrs" in entry, false);
  }

  const markdown = await client.ok("document_v2_read", {
    artifactId: ARTIFACT,
    mode: "markdown",
    section: "Section one",
  });
  assert.equal(markdown.mode, "markdown");
  assert.match(String(markdown.markdown), /# Section one/);
  assert.match(String(markdown.markdown), /First paragraph\./);
  assert.ok(Array.isArray(markdown.losses));
  assert.ok((markdown.losses as unknown[]).length > 0, "explicit projection declares its losses");

  const unknownSection = await client.refused("document_v2_read", {
    artifactId: ARTIFACT,
    mode: "nodes",
    section: "Missing",
  });
  assert.equal(unknownSection.error, "not_found");
  assert.equal(unknownSection.message, "unknown_section");
  assert.ok(Array.isArray(unknownSection.headings));

  const unknownNode = await client.refused("document_v2_read", {
    artifactId: ARTIFACT,
    mode: "nodes",
    nodeIds: [nodeIdOf(99)],
  });
  assert.equal(unknownNode.error, "not_found");
  assert.equal(unknownNode.message, "node_not_found");
});

test("document_v2_read refuses v1 drafts, unknown versions and missing read scope with typed errors", async () => {
  const v1Fake = fakeStore({
    drafts: [
      {
        tabId: "main",
        seq: 0,
        formatVersion: 1,
        state: { formatVersion: 1, text: "# v1\n" },
        anchors: [],
        anchorMap: {},
      },
    ],
  });
  const v1Client = await connect({ fake: v1Fake });
  const version = await v1Client.refused("document_v2_read", { artifactId: ARTIFACT });
  assert.equal(version.error, "validation");
  assert.equal(version.message, "version_mismatch");
  assert.equal(version.expectedFormatVersion, 2);
  assert.equal(version.actualFormatVersion, 1);

  const unknownFake = fakeStore({
    drafts: [
      {
        tabId: "main",
        seq: 0,
        formatVersion: 3,
        state: { formatVersion: 3, doc: {} },
        anchors: [],
        anchorMap: {},
      },
    ],
  });
  const unknownClient = await connect({ fake: unknownFake });
  const unsupported = await unknownClient.refused("document_v2_read", { artifactId: ARTIFACT });
  assert.equal(unsupported.error, "validation");
  assert.equal(unsupported.message, "unsupported_document_version");
  assert.equal(unsupported.formatVersion, 3);

  const writerOnly = await connect({ fake: fakeStore({ drafts: [initialDraft()] }), scopes: ["artifacts:write"] });
  const scope = await writerOnly.refused("document_v2_read", { artifactId: ARTIFACT });
  assert.equal(scope.error, "insufficient_scope");
  assert.equal(scope.scope, "artifacts:read");
  const slot = await writerOnly.refused("document_v2_apply", {
    artifactId: ARTIFACT,
    baseSeq: 0,
    idempotencyKey: "scope-only-1",
    ops: [{ op: "set_attrs", node: { nodeId: nodeIdOf(1) }, attrs: { level: 2 } }],
  });
  assert.equal(slot.error, "unavailable");
  assert.equal(slot.message, "doc_v2_write_transport_required");
});

test("document_v2_apply fails closed without an authorized room transport", async () => {
  const fake = fakeStore({ drafts: [initialDraft()] });
  const client = await connect({ fake, withWrite: false });
  const refused = await client.refused("document_v2_apply", {
    artifactId: ARTIFACT,
    baseSeq: 0,
    idempotencyKey: "no-transport-1",
    ops: [{ op: "set_attrs", node: { nodeId: nodeIdOf(1) }, attrs: { level: 2 } }],
  });
  assert.equal(refused.error, "unavailable");
  assert.equal(refused.message, "doc_v2_write_transport_required");
  assert.equal(fake.state.commits.length, 0);
  assert.equal(fake.state.drafts.get("main")?.seq, 0);
});

test("document_v2_apply preserves omitted attributes and node identity on partial set_attrs", async () => {
  const fake = fakeStore({ drafts: [initialDraft()] });
  const serializer = roomSerializer();
  const client = await connect({ fake, withWrite: true, serializer });
  const applied = await client.ok("document_v2_apply", {
    artifactId: ARTIFACT,
    baseSeq: 0,
    idempotencyKey: "partial-attrs-1",
    ops: [
      { op: "set_attrs", node: { nodeId: nodeIdOf(5) }, attrs: { alt: "New alt" } },
      { op: "set_attrs", node: { nodeId: nodeIdOf(1) }, attrs: { level: 2 } },
    ],
  });
  assert.equal(applied.replayed, false);
  assert.equal(applied.appliedOps, 2);
  assert.equal(fake.state.commits.length, 1);
  const committedOps = fake.state.commits[0]?.logs[0]?.payload.ops ?? [];
  const imageOp = recordOf(committedOps[0]);
  assert.deepEqual(imageOp.attrs, {
    kind: "asset",
    sha256: "a".repeat(64),
    alt: "New alt",
    caption: "Caption",
    width: 640,
    alignment: "center",
    nodeId: nodeIdOf(5),
  });
  assert.equal(Array.isArray(imageOp.guards) ? imageOp.guards.length : 0, 1);
  const headingOp = recordOf(committedOps[1]);
  assert.deepEqual(headingOp.attrs, { nodeId: nodeIdOf(1), level: 2 });
  const state = fake.state.drafts.get("main")?.state as DocV2State;
  const headingNode = state.doc.content[0] as DocV2HeadingNode;
  assert.equal(headingNode.attrs.nodeId, nodeIdOf(1));
  assert.equal(headingNode.attrs.level, 2);
  const imageNode = state.doc.content[4] as DocV2ImageNode;
  assert.equal(imageNode.attrs.nodeId, nodeIdOf(5));
  assert.equal(imageNode.attrs.alt, "New alt");
  assert.equal(imageNode.attrs.sha256, "a".repeat(64));
  assert.equal(imageNode.attrs.caption, "Caption");
  assert.equal(imageNode.attrs.width, 640);
  assert.equal(imageNode.attrs.alignment, "center");
});

test("document_v2_apply rejects invalid partial attributes typed and writes nothing", async () => {
  const fake = fakeStore({ drafts: [initialDraft()] });
  const client = await connect({ fake, withWrite: true });
  const refused = await client.refused("document_v2_apply", {
    artifactId: ARTIFACT,
    baseSeq: 0,
    idempotencyKey: "invalid-attrs-1",
    ops: [{ op: "set_attrs", node: { nodeId: nodeIdOf(1) }, attrs: { level: 0 } }],
  });
  assert.equal(refused.error, "invalid_operation");
  assert.equal(refused.message, "invalid_attribute");
  assert.equal(refused.opIndex, 0);
  assert.equal(fake.state.commits.length, 0);
  const identity = await client.refused("document_v2_apply", {
    artifactId: ARTIFACT,
    baseSeq: 0,
    idempotencyKey: "invalid-attrs-2",
    ops: [{ op: "set_attrs", node: { nodeId: nodeIdOf(1) }, attrs: { nodeId: nodeIdOf(2), level: 2 } }],
  });
  assert.equal(identity.error, "invalid_operation");
  assert.equal(identity.message, "identity_mismatch");
  assert.equal(fake.state.commits.length, 0);
});

test("document_v2_apply inserts and replaces Markdown via B7 and rejects unsupported Markdown atomically", async () => {
  const fake = fakeStore({ drafts: [initialDraft()] });
  const client = await connect({ fake, withWrite: true });
  const inserted = await client.ok("document_v2_apply", {
    artifactId: ARTIFACT,
    baseSeq: 0,
    idempotencyKey: "markdown-insert-1",
    ops: [
      {
        op: "insert_markdown",
        parent: "doc",
        index: 6,
        markdown: "## Added section\n\nBody with **bold**.\n\n---\n",
      },
    ],
  });
  assert.equal(inserted.replayed, false);
  const stateAfterInsert = fake.state.drafts.get("main")?.state as DocV2State;
  assert.equal(stateAfterInsert.doc.content.length, 9);
  assert.equal(stateAfterInsert.doc.content[6]?.type, "heading");
  assert.equal(stateAfterInsert.doc.content[7]?.type, "paragraph");
  assert.equal(stateAfterInsert.doc.content[8]?.type, "horizontalRule");

  const replaced = await client.ok("document_v2_apply", {
    artifactId: ARTIFACT,
    baseSeq: 1,
    idempotencyKey: "markdown-replace-1",
    ops: [
      {
        op: "replace_markdown",
        node: { nodeId: nodeIdOf(2) },
        markdown: "Replaced paragraph.\n\nTail paragraph.\n",
      },
    ],
  });
  assert.equal(replaced.appliedOps, 2);
  const stateAfterReplace = fake.state.drafts.get("main")?.state as DocV2State;
  assert.equal(stateAfterReplace.doc.content[1]?.type, "paragraph");
  assert.equal((stateAfterReplace.doc.content[1] as DocV2ParagraphNode).attrs.nodeId, nodeIdOf(2));
  assert.equal(stateAfterReplace.doc.content[2]?.type, "paragraph");
  assert.notEqual((stateAfterReplace.doc.content[2] as DocV2ParagraphNode).attrs.nodeId, nodeIdOf(2));

  const beforeBadCommits = fake.state.commits.length;
  const bad = await client.refused("document_v2_apply", {
    artifactId: ARTIFACT,
    baseSeq: 2,
    idempotencyKey: "markdown-html-1",
    ops: [{ op: "insert_markdown", parent: "doc", index: 0, markdown: "<div>raw</div>\n" }],
  });
  assert.equal(bad.error, "validation");
  assert.equal(bad.message, "unsupported_markdown_construct");
  assert.equal(bad.opIndex, 0);
  assert.equal(fake.state.commits.length, beforeBadCommits);

  const replayInsert = await client.ok("document_v2_apply", {
    artifactId: ARTIFACT,
    baseSeq: 0,
    idempotencyKey: "markdown-insert-1",
    ops: [
      {
        op: "insert_markdown",
        parent: "doc",
        index: 6,
        markdown: "## Added section\n\nBody with **bold**.\n\n---\n",
      },
    ],
  });
  assert.equal(replayInsert.replayed, true);
  assert.equal(fake.state.commits.length, 2);
  const replayMismatch = await client.refused("document_v2_apply", {
    artifactId: ARTIFACT,
    baseSeq: 0,
    idempotencyKey: "markdown-insert-1",
    ops: [{ op: "insert_markdown", parent: "doc", index: 6, markdown: "Changed\n" }],
  });
  assert.equal(replayMismatch.error, "invalid_operation");
  assert.equal(replayMismatch.message, "request_payload_mismatch");
  assert.equal(fake.state.commits.length, 2);

  const empty = await client.refused("document_v2_apply", {
    artifactId: ARTIFACT,
    baseSeq: 2,
    idempotencyKey: "markdown-empty-1",
    ops: [{ op: "replace_markdown", node: { nodeId: nodeIdOf(2) }, markdown: "  \n" }],
  });
  assert.equal(empty.error, "validation");
  assert.equal(empty.message, "markdown_empty");
  assert.equal(fake.state.commits.length, beforeBadCommits);
});

test("document_v2_apply enforces guards, conflicts, replay idempotency and revocation", async () => {
  const fake = fakeStore({ drafts: [initialDraft()] });
  const client = await connect({ fake, withWrite: true });

  const staleGuard = await client.refused("document_v2_apply", {
    artifactId: ARTIFACT,
    baseSeq: 0,
    idempotencyKey: "guard-stale-1",
    ops: [
      {
        op: "delete_node",
        node: { nodeId: nodeIdOf(2) },
        guards: [
          {
            kind: "id",
            guard: {
              kind: "doc-v2-subtree-guard",
              algorithm: "sha256",
              algorithmVersion: 1,
              schemaVersion: 1,
              nodeId: nodeIdOf(2),
              digest: "0".repeat(64),
            },
          },
        ],
      },
    ],
  });
  assert.equal(staleGuard.error, "invalid_operation");
  assert.equal(staleGuard.message, "guard_mismatch");
  assert.equal(fake.state.commits.length, 0);

  const staleBase = await client.refused("document_v2_apply", {
    artifactId: ARTIFACT,
    baseSeq: 5,
    idempotencyKey: "base-stale-1",
    ops: [{ op: "set_attrs", node: { nodeId: nodeIdOf(1) }, attrs: { level: 2 } }],
  });
  assert.equal(staleBase.error, "concurrent_edit");
  assert.equal(staleBase.currentSeq, 0);
  assert.equal((staleBase.recovery as Record<string, unknown>).tool, "document_v2_read");

  const args = {
    artifactId: ARTIFACT,
    baseSeq: 0,
    idempotencyKey: "replay-key-1",
    ops: [{ op: "set_attrs", node: { nodeId: nodeIdOf(1) }, attrs: { level: 2 } }],
  };
  const first = await client.ok("document_v2_apply", args);
  assert.equal(first.replayed, false);
  const replay = await client.ok("document_v2_apply", args);
  assert.equal(replay.replayed, true);
  assert.equal(fake.state.commits.length, 1);
  assert.equal(fake.state.drafts.get("main")?.seq, 1);

  const mismatch = await client.refused("document_v2_apply", {
    ...args,
    ops: [{ op: "set_attrs", node: { nodeId: nodeIdOf(1) }, attrs: { level: 3 } }],
  });
  assert.equal(mismatch.error, "invalid_operation");
  assert.equal(mismatch.message, "request_payload_mismatch");
  assert.equal(fake.state.commits.length, 1);

  fake.state.access.set(OWNER, { exists: true, canWrite: false, canRead: true, role: "reader" });
  const readerStillReads = await client.ok("document_v2_read", { artifactId: ARTIFACT });
  assert.equal(readerStillReads.blockCount, 6);
  const revokedReplay = await client.refused("document_v2_apply", args);
  assert.equal(revokedReplay.error, "forbidden");
  assert.equal(revokedReplay.message, "artifact_forbidden");
  assert.equal(fake.state.commits.length, 1);
  fake.state.access.set(OWNER, { exists: true, canWrite: false, canRead: false, role: "none", active: false });
  const revokedRead = await client.refused("document_v2_read", { artifactId: ARTIFACT });
  assert.equal(revokedRead.error, "forbidden");
});

test("document_v2_apply serializes concurrent batches through the authority and refuses scope changes", async () => {
  const fake = fakeStore({ drafts: [initialDraft()] });
  const client = await connect({ fake, withWrite: true });
  const make = (key: string, level: number) => ({
    artifactId: ARTIFACT,
    baseSeq: 0,
    idempotencyKey: key,
    ops: [{ op: "set_attrs", node: { nodeId: nodeIdOf(1) }, attrs: { level } }],
  });
  const [left, right] = await Promise.all([
    client.call("document_v2_apply", make("serial-a", 2)),
    client.call("document_v2_apply", make("serial-b", 3)),
  ]);
  const leftPayload = jsonPayloadOf(left);
  const rightPayload = jsonPayloadOf(right);
  const statuses = [leftPayload.error ?? "applied", rightPayload.error ?? "applied"].sort();
  assert.deepEqual(statuses, ["applied", "concurrent_edit"]);
  assert.equal(fake.state.commits.length, 1);
  assert.equal(fake.state.drafts.get("main")?.seq, 1);

  const scopeLost = await connect({ fake, withWrite: true, scopes: ["artifacts:read"] });
  const refused = await scopeLost.refused("document_v2_apply", {
    artifactId: ARTIFACT,
    baseSeq: 1,
    idempotencyKey: "missing-write-scope-1",
    ops: [{ op: "set_attrs", node: { nodeId: nodeIdOf(1) }, attrs: { level: 2 } }],
  });
  assert.equal(refused.error, "insufficient_scope");
  assert.equal(fake.state.commits.length, 1);
});
