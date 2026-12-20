import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createSuggestionsApp, type SuggestionsOptions } from "../apps/api/src/routes/suggestions.ts";
import { memoryStore } from "./helpers/storage-fakes.ts";
import {
  ensureBlocks,
  suggestionBasis,
  type ArtifactDocumentState,
  type BlockRecord,
  type DocumentStore,
  type DraftRecord,
  type ListedSuggestion,
  type OperationRecord,
} from "../apps/api/src/domain/documents/service.ts";
import type { Database } from "../apps/api/src/adapters/postgres/db/client.ts";

const ORIGIN = "http://127.0.0.1:5173";
const OWNER_ID = "0f0e6d5c-4b3a-4928-8176-655443322110";
const ARTIFACT_ID = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const OTHER_ARTIFACT_ID = "3f0f0b1e-2b6b-4a5e-9b7b-6a1c2d3e4f50";
const SEEDED = "# Notes\n\n> [!pending] Fill this in\n\nThe second paragraph target text.\n";

type RouteRow = {
  id: string;
  ownerId: string;
  kind: string;
  title: string | null;
  revisionId: string;
  revisionNumber: number;
  storageKey: string;
  sha256: string;
  publishedSeq: number;
  access: string;
};

type Query = Promise<unknown[]> & Record<string, unknown>;

const builder = (rows: unknown[]) => {
  const chain = (): Query => {
    const query: Query = Object.assign(
      Promise.resolve().then(() => rows),
      {},
    ) as Query;
    for (const name of ["select", "from", "leftJoin", "innerJoin", "where", "orderBy", "limit", "for"])
      query[name] = () => query;
    return query;
  };
  return { select: chain };
};

const databaseOf = (access: string, kind = "markdown"): Database =>
  ({
    db: builder([
      {
        id: ARTIFACT_ID,
        ownerId: OWNER_ID,
        kind,
        title: "Notes",
        revisionId: randomUUID(),
        revisionNumber: 1,
        storageKey: "rev/one",
        sha256: "a".repeat(64),
        publishedSeq: 0,
        access,
      } satisfies RouteRow,
    ]),
  }) as unknown as Database;

type World = ReturnType<typeof routeWorld>;

function routeWorld(options: { access?: string; kind?: string; text?: string } = {}) {
  const text = options.text ?? SEEDED;
  const artifact: ArtifactDocumentState = {
    artifactId: ARTIFACT_ID,
    kind: options.kind ?? "markdown",
    publishedSeq: 0,
    currentRevisionId: randomUUID(),
    revisionCount: 1,
    latestSnapshot: null,
  };
  const drafts = new Map<string, DraftRecord>([
    [
      ARTIFACT_ID,
      {
        artifactId: ARTIFACT_ID,
        seq: 0,
        formatVersion: 1,
        state: { formatVersion: 1, text },
        updatedByUserId: null,
        updatedAt: new Date(),
      },
    ],
  ]);
  const blocks: BlockRecord[] = [];
  const suggestions: ListedSuggestion[] = [];
  const operations: (OperationRecord & { id: string })[] = [];
  const documents: DocumentStore = {
    readArtifact: async (artifactId: string) => (artifactId === ARTIFACT_ID ? artifact : null),
    readDraft: async (artifactId: string) => drafts.get(artifactId) ?? null,
    insertDraftIfAbsent: async (record: DraftRecord) => {
      if (!drafts.has(record.artifactId)) drafts.set(record.artifactId, record);
      return drafts.get(record.artifactId) as DraftRecord;
    },
    readOperation: async (artifactId: string, idempotencyKey: string) =>
      operations.find((row) => row.artifactId === artifactId && row.idempotencyKey === idempotencyKey) ?? null,
    readBlocks: async (artifactId: string) => blocks.filter((row) => row.artifactId === artifactId),
    insertBlocks: async (input) => {
      if (input.expectedSeq !== (drafts.get(ARTIFACT_ID)?.seq ?? 0)) return { inserted: false };
      blocks.push(...input.blocks);
      return { inserted: true };
    },
    readSnapshotAtOrBefore: async () => null,
    readAppliedOperations: async () => [],
    commitOperation: async (input) => {
      operations.push({ ...input.operation, id: `op-${operations.length + 1}` });
      if (input.draft) drafts.set(input.draft.artifactId, input.draft);
      if (input.blocks !== undefined) {
        blocks.length = 0;
        blocks.push(...input.blocks);
      }
      return { committed: true };
    },
    commitSnapshot: async () => ({ committed: false, revisionId: null, revisionNumber: null }),
    readSuggestions: async (artifactId: string, status) =>
      suggestions.filter((row) => row.artifactId === artifactId && (status === undefined || row.status === status)),
    readSuggestion: async (suggestionId: string) => suggestions.find((row) => row.id === suggestionId) ?? null,
    decideSuggestion: async (input) => {
      const row = suggestions.find((candidate) => candidate.id === input.suggestionId);
      if (row === undefined || row.status !== "open") return false;
      row.status = input.status;
      row.decidedBy = input.decidedBy;
      row.decidedAt = input.decidedAt;
      return true;
    },
  };
  const draftText = (): string | null => {
    const draft = drafts.get(ARTIFACT_ID);
    const state = draft?.state as { text?: string } | undefined;
    return typeof state?.text === "string" ? state.text : null;
  };
  return {
    text,
    artifact,
    documents,
    blocks,
    suggestions,
    operations,
    drafts,
    draftText,
    database: databaseOf(options.access ?? "owner", options.kind ?? "markdown"),
  };
}

const sessionAuth = (userId: string | null): SuggestionsOptions["auth"] =>
  ({
    api: { getSession: async () => (userId === null ? null : { user: { id: userId } }) },
  }) as SuggestionsOptions["auth"];

const appOf = (world: World, options: Partial<SuggestionsOptions> = {}) =>
  createSuggestionsApp({
    database: world.database,
    auth: sessionAuth(OWNER_ID),
    store: memoryStore().store,
    publicOrigin: ORIGIN,
    documentStore: world.documents,
    ...options,
  });

const headers = { origin: ORIGIN, "content-type": "application/json" };

const mintBlocks = async (world: World): Promise<BlockRecord[]> => {
  const minted = await ensureBlocks({ store: world.documents, artifactId: ARTIFACT_ID });
  assert.equal(minted.ok, true, "the world mints its block index");
  if (!minted.ok) return [];
  return minted.value;
};

type SeededSuggestion = { row: ListedSuggestion; blockId: string };

const seedSuggestion = (
  world: World,
  blocks: readonly BlockRecord[],
  options: {
    op?: "replace_block" | "delete_block" | "insert_blocks";
    markdown?: string;
    placement?: "before" | "after";
    artifactId?: string;
    id?: string;
  } = {},
): SeededSuggestion => {
  const block = blocks.find((row) => row.kind === "paragraph" && row.meta?.intent === undefined);
  assert.ok(block, "the seeded document has a paragraph block");
  const op = options.op ?? "replace_block";
  const id = options.id ?? `sg_${world.suggestions.length + 1}abc`;
  const first = {
    suggestionId: id,
    opIndex: 0,
    blockId: block.blockId,
    ifHash: block.hash,
    op:
      op === "replace_block"
        ? {
            op: "replace_block" as const,
            blockId: block.blockId,
            markdown: options.markdown ?? "Rewritten.",
            ifHash: block.hash,
          }
        : op === "delete_block"
          ? { op: "delete_block" as const, blockId: block.blockId, ifHash: block.hash }
          : {
              op: "insert_blocks" as const,
              ...(options.placement === "before" ? { beforeBlockId: block.blockId } : { afterBlockId: block.blockId }),
              markdown: options.markdown ?? "Inserted.",
              ifHash: block.hash,
            },
  };
  const row: ListedSuggestion = {
    id,
    artifactId: options.artifactId ?? ARTIFACT_ID,
    baseSeq: 0,
    baseRev: 0,
    authorKind: "agent",
    authorId: "agent-one",
    status: "open",
    asOf: suggestionBasis([{ blockId: block.blockId, hash: block.hash }]),
    createdAt: new Date("2026-02-01T10:00:00.000Z"),
    decidedAt: null,
    decidedBy: null,
    ops: [first],
  };
  world.suggestions.push(row);
  return { row, blockId: block.blockId };
};

const list = async (world: World, options: Partial<SuggestionsOptions> = {}, query = "") =>
  appOf(world, options).request(`/api/artifacts/${ARTIFACT_ID}/suggestions${query}`, { method: "GET", headers });

const view = async (world: World, options: Partial<SuggestionsOptions> = {}) =>
  appOf(world, options).request(`/api/artifacts/${ARTIFACT_ID}/document-view`, { method: "GET", headers });

const decide = async (
  world: World,
  suggestionId: string,
  body: unknown,
  options: Partial<SuggestionsOptions> = {},
  requestHeaders: Record<string, string> = headers,
) =>
  appOf(world, options).request(`/api/artifacts/${ARTIFACT_ID}/suggestions/${suggestionId}/decide`, {
    method: "POST",
    headers: requestHeaders,
    body: JSON.stringify(body),
  });

test("a read lists every suggestion with its blocks and never the document text", async () => {
  const world = routeWorld();
  const blocks = await mintBlocks(world);
  const { row } = seedSuggestion(world, blocks, { markdown: "Rewritten paragraph." });
  const accepted = seedSuggestion(world, blocks, { id: "sg_2abc", op: "delete_block" });
  accepted.row.status = "rejected";
  const response = await list(world);
  assert.equal(response.status, 200);
  const body = (await response.json()) as Record<string, unknown>;
  assert.deepEqual(Object.keys(body).sort(), ["artifactId", "suggestions"]);
  assert.equal(body.artifactId, ARTIFACT_ID);
  const listed = body.suggestions as Record<string, unknown>[];
  assert.equal(listed.length, 2, "every suggestion is listed, whatever its status");
  assert.deepEqual(Object.keys(listed[0] ?? {}).sort(), [
    "asOf",
    "authorId",
    "authorKind",
    "blocks",
    "createdAt",
    "id",
    "status",
  ]);
  assert.deepEqual(listed[0], {
    id: row.id,
    status: "open",
    authorKind: "agent",
    authorId: "agent-one",
    createdAt: "2026-02-01T10:00:00.000Z",
    asOf: row.asOf,
    blocks: [{ blockId: row.ops[0]?.blockId, op: row.ops[0]?.op }],
  });
  assert.equal((listed[1] ?? {}).status, "rejected");
  assert.deepEqual(
    ((listed[1] ?? {}).blocks as Record<string, unknown>[]).map((entry) => (entry.op as { op: string }).op),
    ["delete_block"],
  );
  assert.equal(JSON.stringify(body).includes("target text"), false, "the list never carries document text");
});

test("a status query narrows the list and an unknown one is refused", async () => {
  const world = routeWorld();
  const blocks = await mintBlocks(world);
  seedSuggestion(world, blocks);
  const closed = seedSuggestion(world, blocks, { id: "sg_2abc" });
  closed.row.status = "withdrawn";
  const open = (await (await list(world, {}, "?status=open")).json()) as { suggestions: unknown[] };
  assert.equal(open.suggestions.length, 1);
  const refused = await list(world, {}, "?status=pending");
  assert.equal(refused.status, 400);
  assert.deepEqual(await refused.json(), { error: "unknown_suggestion_status" });
});

test("the read gate answers unauthorized and not_found before listing anything", async () => {
  const anonymous = await list(routeWorld(), { auth: sessionAuth(null) });
  assert.equal(anonymous.status, 401);
  assert.deepEqual(await anonymous.json(), { error: "unauthorized" });
  const missing = createSuggestionsApp({
    database: { db: builder([]) } as unknown as Database,
    auth: sessionAuth(OWNER_ID),
    store: memoryStore().store,
    publicOrigin: ORIGIN,
    documentStore: routeWorld().documents,
  });
  const response = await missing.request(`/api/artifacts/${ARTIFACT_ID}/suggestions`, { method: "GET", headers });
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { error: "not_found" });
  const foreign = await appOf(routeWorld()).request(`/api/artifacts/not-an-id/suggestions`, { method: "GET", headers });
  assert.equal(foreign.status, 404, "an id that is not an artifact id never reaches the store");
});

test("a viewer with read access sees the suggestion list", async () => {
  const world = routeWorld({ access: "viewer" });
  const blocks = await mintBlocks(world);
  seedSuggestion(world, blocks);
  const response = await list(world);
  assert.equal(response.status, 200);
  const body = (await response.json()) as { suggestions: unknown[] };
  assert.equal(body.suggestions.length, 1);
});

test("the document view projects blocks with their text, intent and open suggestion", async () => {
  const world = routeWorld();
  const blocks = await mintBlocks(world);
  seedSuggestion(world, blocks, { markdown: "Rewritten paragraph." });
  const response = await view(world);
  assert.equal(response.status, 200);
  const body = (await response.json()) as Record<string, unknown>;
  assert.deepEqual(Object.keys(body).sort(), ["artifactId", "blocks", "kind", "seq"]);
  assert.deepEqual([body.artifactId, body.seq, body.kind], [ARTIFACT_ID, 0, "markdown"]);
  const projected = (body.blocks as Record<string, unknown>[]).map((block) => Object.keys(block).sort());
  const heading = body.blocks as Record<string, unknown>[];
  assert.equal(heading.length, 3, "heading, pending skeleton and paragraph");
  assert.deepEqual(projected[0], ["endLine", "hash", "id", "kind", "line", "rev", "text"]);
  assert.equal(heading[0]?.kind, "heading");
  assert.deepEqual(projected[1], ["endLine", "hash", "id", "intent", "kind", "line", "rev", "text"]);
  assert.deepEqual([heading[1]?.kind, heading[1]?.intent], ["pending", "Fill this in"]);
  assert.deepEqual(projected[2], ["endLine", "hash", "id", "kind", "line", "rev", "suggestion", "text"]);
  assert.deepEqual(heading[2]?.suggestion, {
    id: "sg_1abc",
    op: "replace_block",
    markdown: "Rewritten paragraph.",
  });
  assert.deepEqual(
    heading.map((block) => block.text),
    ["# Notes", "> [!pending] Fill this in", "The second paragraph target text."],
    "each block carries the text of its own line range",
  );
});

test("the document view says where an inserted proposal goes and nothing else about it", async () => {
  for (const placement of ["after", "before"] as const) {
    const world = routeWorld();
    const blocks = await mintBlocks(world);
    seedSuggestion(world, blocks, { op: "insert_blocks", markdown: `Inserted ${placement}.`, placement });
    const body = (await (await view(world)).json()) as { blocks: Record<string, unknown>[] };
    const projected = body.blocks.find((block) => block.suggestion !== undefined)?.suggestion;
    assert.deepEqual(projected, {
      id: "sg_1abc",
      op: "insert_blocks",
      markdown: `Inserted ${placement}.`,
      placement,
    });
  }
});

test("a block longer than the cap reports its text truncated", async () => {
  const long = "x".repeat(2_500);
  const world = routeWorld({ text: `# Notes\n\n${long}\n` });
  const body = (await (await view(world)).json()) as { blocks: Record<string, unknown>[] };
  const paragraph = body.blocks.find((block) => block.kind === "paragraph");
  assert.ok(paragraph);
  assert.equal(paragraph.text, long.slice(0, 2_000));
  assert.equal(paragraph.truncated, true);
  const heading = body.blocks.find((block) => block.kind === "heading");
  assert.equal(heading?.truncated, undefined, "a block under the cap is not marked truncated");
});

test("a document view whose draft cannot be read refuses instead of answering empty text", async () => {
  const world = routeWorld();
  await mintBlocks(world);
  const draft = await world.documents.readDraft(ARTIFACT_ID);
  assert.ok(draft);
  world.documents.readDraft = async () => ({ ...draft, state: { formatVersion: 1 } });
  const response = await view(world);
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: "artifact_unavailable" });
});

test("the document view skips deleted blocks and folds only open suggestions", async () => {
  const world = routeWorld();
  const blocks = await mintBlocks(world);
  const { row, blockId } = seedSuggestion(world, blocks);
  row.status = "accepted";
  const deleted = blocks.find((block) => block.kind === "heading");
  assert.ok(deleted);
  deleted.deletedAt = new Date();
  const body = (await (await view(world)).json()) as { blocks: Record<string, unknown>[] };
  assert.deepEqual(
    body.blocks.map((block) => block.kind),
    ["pending", "paragraph"],
    "a deleted block is never projected",
  );
  assert.equal(body.blocks[1]?.id, blockId);
  assert.equal(body.blocks[1]?.suggestion, undefined, "a decided suggestion no longer decorates its block");
});

test("the document view refuses an artifact that is not a text document", async () => {
  const world = routeWorld({ kind: "html" });
  const response = await appOf(world).request(`/api/artifacts/${ARTIFACT_ID}/document-view`, {
    method: "GET",
    headers,
  });
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { error: "wrong_kind" });
});

test("accepting a suggestion applies it and reports the applied blocks", async () => {
  const world = routeWorld();
  const blocks = await mintBlocks(world);
  const { row } = seedSuggestion(world, blocks, { markdown: "Rewritten paragraph." });
  const response = await decide(world, row.id, { verdict: "accept", asOf: row.asOf });
  assert.equal(response.status, 200);
  const body = (await response.json()) as Record<string, unknown>;
  assert.deepEqual(Object.keys(body).sort(), ["applied", "artifactId", "suggestion"]);
  assert.equal((body.suggestion as Record<string, unknown>).status, "accepted");
  const applied = body.applied as Record<string, unknown>;
  assert.equal(applied.seq, 1, "the accept advances the draft sequence once");
  assert.deepEqual(
    (applied.blocks as Record<string, unknown>[]).map((block) => block.id),
    [row.ops[0]?.blockId],
    "the changed block is reported by its stable id",
  );
  assert.equal(world.draftText(), SEEDED.replace("The second paragraph target text.", "Rewritten paragraph."));
  assert.equal(row.status, "accepted");
  assert.equal(row.decidedBy, OWNER_ID, "the deciding account is recorded");
});

test("rejecting a suggestion closes it without touching the document", async () => {
  const world = routeWorld();
  const blocks = await mintBlocks(world);
  const { row } = seedSuggestion(world, blocks);
  const before = world.draftText();
  const response = await decide(world, row.id, { verdict: "reject" });
  assert.equal(response.status, 200);
  const body = (await response.json()) as Record<string, unknown>;
  assert.equal((body.suggestion as Record<string, unknown>).status, "rejected");
  assert.equal(body.applied, null);
  assert.equal(world.draftText(), before);
  assert.equal(world.operations.length, 0, "a reject writes no operation");
});

test("a stale decision is refused and the document keeps its text", async () => {
  const world = routeWorld();
  const blocks = await mintBlocks(world);
  const { row } = seedSuggestion(world, blocks);
  const before = world.draftText();
  const response = await decide(world, row.id, { verdict: "accept", asOf: "a-different-basis" });
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { error: "stale_suggestion" });
  assert.equal(row.status, "open", "a refused decision leaves the suggestion open");
  assert.equal(world.draftText(), before);
});

test("a suggestion that is no longer open is refused", async () => {
  const world = routeWorld();
  const blocks = await mintBlocks(world);
  const { row } = seedSuggestion(world, blocks);
  row.status = "rejected";
  const response = await decide(world, row.id, { verdict: "accept" });
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { error: "suggestion_is_not_open" });
});

test("an unknown suggestion and one from another artifact are both suggestion_not_found", async () => {
  const world = routeWorld();
  const blocks = await mintBlocks(world);
  const foreign = seedSuggestion(world, blocks, { id: "sg_9abc", artifactId: OTHER_ARTIFACT_ID });
  const unknown = await decide(world, "sg_unknown", { verdict: "reject" });
  assert.equal(unknown.status, 404);
  assert.deepEqual(await unknown.json(), { error: "suggestion_not_found" });
  const elsewhere = await decide(world, "sg_9abc", { verdict: "reject" });
  assert.equal(elsewhere.status, 404, "a suggestion of another artifact is not decidable here");
  assert.equal(foreign.row.status, "open", "the foreign suggestion is untouched");
});

test("an accept whose block moved on is refused with stale_block and its evidence", async () => {
  const world = routeWorld();
  const blocks = await mintBlocks(world);
  const { row, blockId } = seedSuggestion(world, blocks);
  const target = world.blocks.find((block) => block.blockId === blockId);
  assert.ok(target);
  target.hash = "b".repeat(64);
  target.rev = 7;
  const before = world.draftText();
  const response = await decide(world, row.id, { verdict: "accept" });
  assert.equal(response.status, 409);
  const body = (await response.json()) as Record<string, unknown>;
  assert.equal(body.error, "stale_block");
  assert.equal(body.blockId, blockId);
  assert.equal(body.currentHash, "b".repeat(64));
  assert.equal(body.currentRev, 7);
  assert.equal(row.status, "open", "a stale accept never decides the suggestion");
  assert.equal(world.draftText(), before);
});

test("a malformed verdict is refused before anything is decided", async () => {
  const world = routeWorld();
  const blocks = await mintBlocks(world);
  const { row } = seedSuggestion(world, blocks);
  for (const body of [{ verdict: "maybe" }, {}, { verdict: "accept", asOf: 12 }]) {
    const response = await decide(world, row.id, body);
    assert.equal(response.status, 400);
  }
  assert.equal(row.status, "open");
});

test("deciding needs editor access and a guarded cookie mutation", async () => {
  const world = routeWorld({ access: "viewer" });
  const blocks = await mintBlocks(world);
  const { row } = seedSuggestion(world, blocks);
  const forbidden = await decide(world, row.id, { verdict: "reject" });
  assert.equal(forbidden.status, 403);
  assert.deepEqual(await forbidden.json(), { error: "forbidden" });
  const owner = routeWorld({ access: "owner" });
  await mintBlocks(owner);
  const owned = seedSuggestion(owner, owner.blocks);
  const origin = await decide(
    owner,
    owned.row.id,
    { verdict: "reject" },
    {},
    { origin: "http://elsewhere", "content-type": "application/json" },
  );
  assert.equal(origin.status, 403);
  assert.deepEqual(await origin.json(), { error: "origin_not_allowed" });
  const type = await decide(
    owner,
    owned.row.id,
    { verdict: "reject" },
    {},
    { origin: ORIGIN, "content-type": "text/plain" },
  );
  assert.equal(type.status, 415);
  assert.deepEqual(await type.json(), { error: "json_content_type_required" });
  assert.equal(owned.row.status, "open", "no refused request decided anything");
});

test("the tab query is optional, and naming a tab the artifact does not have is a 404", async () => {
  const world = routeWorld();
  const blocks = await mintBlocks(world);
  const asMain = await view(world);
  assert.equal(asMain.status, 200, "a request with no tab keeps the answer it already had");
  const namedMain = await appOf(world).request(`/api/artifacts/${ARTIFACT_ID}/document-view?tabId=main`, {
    method: "GET",
    headers,
  });
  assert.equal(namedMain.status, 200, "naming the main tab is the default");
  assert.deepEqual(await namedMain.json(), await asMain.clone().json(), "both answers agree");
  const listMain = await appOf(world).request(`/api/artifacts/${ARTIFACT_ID}/suggestions?status=open`, {
    method: "GET",
    headers,
  });
  assert.equal(listMain.status, 200);
  const unknownView = await appOf(world).request(`/api/artifacts/${ARTIFACT_ID}/document-view?tabId=notes`, {
    method: "GET",
    headers,
  });
  assert.equal(unknownView.status, 404);
  assert.deepEqual(await unknownView.json(), { error: "unknown_tab" });
  const unknownList = await appOf(world).request(`/api/artifacts/${ARTIFACT_ID}/suggestions?tabId=notes`, {
    method: "GET",
    headers,
  });
  assert.equal(unknownList.status, 404, "a tab the artifact does not have is refused on the list too");
  assert.deepEqual(await unknownList.json(), { error: "unknown_tab" });
  const malformed = await appOf(world).request(`/api/artifacts/${ARTIFACT_ID}/document-view?tabId=Notes`, {
    method: "GET",
    headers,
  });
  assert.equal(malformed.status, 400);
  assert.deepEqual(await malformed.json(), { error: "tab_id_invalid" });
  const { row } = seedSuggestion(world, blocks);
  const elsewhere = await decide(world, row.id, { verdict: "reject", tabId: "notes" });
  assert.equal(elsewhere.status, 404, "deciding through a tab the artifact does not have is refused");
  assert.deepEqual(await elsewhere.json(), { error: "unknown_tab" });
  assert.equal(world.suggestions.find((entry) => entry.id === row.id)?.status, "open", "no refusal decided the row");
});

const V2_SUGGESTION_DOC = {
  formatVersion: 2,
  kind: "doc",
  doc: {
    type: "doc",
    attrs: { schemaVersion: 1 },
    content: [
      {
        type: "paragraph",
        attrs: { nodeId: "n_0123456789abcdef0123456789abcdef" },
        content: [{ type: "text", text: "Documento v2" }],
      },
    ],
  },
};

test("document-view refuses v2 drafts and unknown versions typed instead of indexing v1 blocks", async () => {
  const world = routeWorld();
  const draft = world.drafts.get(ARTIFACT_ID) as DraftRecord;
  world.drafts.set(ARTIFACT_ID, { ...draft, formatVersion: 2, state: V2_SUGGESTION_DOC });
  const before = JSON.stringify(world.drafts.get(ARTIFACT_ID));
  const v2 = await view(world);
  assert.equal(v2.status, 409);
  assert.deepEqual(await v2.json(), {
    error: "version_mismatch",
    expectedFormatVersion: 1,
    actualFormatVersion: 2,
  });
  assert.equal(world.blocks.length, 0, "no v1 block index is minted for a v2 draft");
  assert.equal(JSON.stringify(world.drafts.get(ARTIFACT_ID)), before);

  const future = routeWorld();
  const futureDraft = future.drafts.get(ARTIFACT_ID) as DraftRecord;
  future.drafts.set(ARTIFACT_ID, { ...futureDraft, formatVersion: 3, state: { formatVersion: 3, text: "x" } });
  const unknown = await view(future);
  assert.equal(unknown.status, 409);
  assert.deepEqual(await unknown.json(), { error: "unsupported_document_version", formatVersion: 3 });
});

test("accepting a v1 suggestion over a v2 draft refuses typed without deciding or writing", async () => {
  const world = routeWorld();
  const block: BlockRecord = {
    artifactId: ARTIFACT_ID,
    tabId: "main",
    blockId: "b_12345678",
    kind: "paragraph",
    ordinal: 0,
    line: 1,
    endLine: 1,
    hash: "1".repeat(16),
    seq: 0,
    rev: 0,
    deletedAt: null,
  };
  world.blocks.push(block);
  world.suggestions.push({
    id: "sg_v2accept",
    artifactId: ARTIFACT_ID,
    tabId: "main",
    baseSeq: 0,
    baseRev: 0,
    authorKind: "agent",
    authorId: "agent-one",
    status: "open",
    asOf: suggestionBasis([{ blockId: block.blockId, hash: block.hash }]),
    createdAt: new Date("2026-02-01T10:00:00.000Z"),
    decidedAt: null,
    decidedBy: null,
    ops: [
      {
        suggestionId: "sg_v2accept",
        opIndex: 0,
        blockId: block.blockId,
        ifHash: block.hash,
        op: { op: "replace_block", blockId: block.blockId, markdown: "Changed.", ifHash: block.hash },
      },
    ],
  });
  const draft = world.drafts.get(ARTIFACT_ID) as DraftRecord;
  world.drafts.set(ARTIFACT_ID, { ...draft, formatVersion: 2, state: V2_SUGGESTION_DOC });
  const before = JSON.stringify(world.drafts.get(ARTIFACT_ID));
  const response = await decide(world, "sg_v2accept", { verdict: "accept" });
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), {
    error: "version_mismatch",
    currentSeq: 0,
    expectedFormatVersion: 1,
    actualFormatVersion: 2,
  });
  assert.equal(world.suggestions[0]?.status, "open", "the refusal never decides the suggestion");
  assert.equal(world.operations.length, 0, "no v1 operation row is appended");
  assert.equal(JSON.stringify(world.drafts.get(ARTIFACT_ID)), before);
});
