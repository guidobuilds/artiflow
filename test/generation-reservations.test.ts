import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import { resolveReservations, type ReservationRequest } from "@artiflow/domain/document-blocks";
import type { DocumentOperation } from "@artiflow/domain/document-operations";
import { memoryStore } from "./helpers/storage-fakes.ts";
import {
  MAIN_TAB_ID,
  applyOperations,
  completeReservations,
  ensureBlocks,
  type ArtifactDocumentState,
  type BlockRecord,
  type CompletedReservations,
  type DocumentResult,
  type DocumentStore,
  type DraftRecord,
  type OperationRecord,
} from "../apps/api/src/domain/documents/service.ts";

const NOW = new Date("2026-11-21T12:00:00.000Z");
const HUMAN_ID = "2b3c4d5e-6f7a-8b9c-0d1e-2f3a4b5c6d7e";
const AGENT_ID = "agent-1";

const SEED = [
  "# Plan",
  "Contexto establecido por el humano.",
  "> [!pending] Redactar conclusiones",
  "> [!pending] Listar riesgos",
  "Cierre humano.",
].join("\n\n");

type ReservationWorld = {
  artifactId: string;
  store: DocumentStore;
  artifactStore: ReturnType<typeof memoryStore>["store"];
  plan: string[];
  text: () => string;
  ledger: () => BlockRecord[];
  pendingIds: () => string[];
  pendingOf: (intent: string) => BlockRecord;
  deliver: (input: { text: string; authorId?: string; idempotencyKey: string }) => Promise<unknown>;
  poisonLedger: () => void;
  healLedger: () => void;
  draftSeq: () => number;
  injectOnNextDraftRead: (hook: () => Promise<void>) => void;
};

const keyOf = (artifactId: string, tabId: string): string => `${artifactId}\u0000${tabId}`;

const seeded = async (seed: { text: string }): Promise<ReservationWorld> => {
  const world = worldOf(seed);
  const ensured = await ensureBlocks({ store: world.store, artifactId: world.artifactId, tabId: MAIN_TAB_ID });
  assert.equal(ensured.ok, true, JSON.stringify(ensured));
  world.plan = world.pendingIds();
  return world;
};

const worldOf = (seed: { text: string }): ReservationWorld => {
  const { store: artifactStore } = memoryStore();
  const artifactId = randomUUID();
  const artifact: { publishedSeq: number; currentRevisionId: string | null; kind: string } = {
    publishedSeq: 0,
    currentRevisionId: null,
    kind: "markdown",
  };
  const drafts = new Map<string, DraftRecord>();
  const operations: (OperationRecord & { id: string })[] = [];
  const blocks = new Map<string, BlockRecord>();
  let armedHook: (() => Promise<void>) | null = null;
  let draftReads = 0;
  let poisoned = false;
  let drift = 0;
  let tail: Promise<unknown> = Promise.resolve();
  const serial = <T>(run: () => Promise<T>): Promise<T> => {
    const next = tail.then(run, run);
    tail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };
  const rowsOf = (artifactIdOf: string, tabId: string): BlockRecord[] =>
    [...blocks.values()]
      .filter((row) => row.artifactId === artifactIdOf && (row.tabId ?? MAIN_TAB_ID) === tabId)
      .sort((left, right) => left.ordinal - right.ordinal);
  const store: DocumentStore = {
    readArtifact: async (id: string): Promise<ArtifactDocumentState | null> =>
      id === artifactId
        ? {
            artifactId,
            kind: artifact.kind,
            publishedSeq: artifact.publishedSeq,
            currentRevisionId: artifact.currentRevisionId,
            revisionCount: 1,
            latestSnapshot: null,
          }
        : null,
    readDraft: async (id: string, tabId = MAIN_TAB_ID) => {
      draftReads += 1;
      if (armedHook && draftReads >= 2) {
        const hook = armedHook;
        armedHook = null;
        await hook();
      }
      return drafts.get(keyOf(id, tabId)) ?? null;
    },
    insertDraftIfAbsent: async (record: DraftRecord) => {
      const key = keyOf(record.artifactId, record.tabId ?? MAIN_TAB_ID);
      if (!drafts.has(key)) drafts.set(key, record);
      return drafts.get(key) as DraftRecord;
    },
    readOperation: async (id: string, idempotencyKey: string) =>
      operations.find((row) => row.artifactId === id && row.idempotencyKey === idempotencyKey) ?? null,
    readBlocks: async (id: string, tabId = MAIN_TAB_ID) => {
      const rows = rowsOf(id, tabId);
      return poisoned
        ? rows.map((row) => (row.kind === "pending" ? { ...row, hash: `${row.hash}#${(drift += 1)}` } : row))
        : rows;
    },
    insertBlocks: async (input) => {
      if (blocks.size > 0) return { inserted: false };
      for (const row of input.blocks)
        blocks.set(`${row.artifactId}\u0000${row.tabId ?? MAIN_TAB_ID}\u0000${row.blockId}`, row);
      return { inserted: true };
    },
    readSnapshotAtOrBefore: async () => null,
    readAppliedOperations: async () => [],
    commitOperation: (input) =>
      serial(async () => {
        if (operations.some((row) => row.idempotencyKey === input.operation.idempotencyKey))
          return { committed: false };
        operations.push({ ...input.operation, id: `op-${operations.length + 1}` });
        if (input.draft) drafts.set(keyOf(input.draft.artifactId, input.draft.tabId ?? MAIN_TAB_ID), input.draft);
        for (const row of input.blocks ?? []) {
          const key = `${row.artifactId}\u0000${row.tabId ?? MAIN_TAB_ID}\u0000${row.blockId}`;
          blocks.delete(key);
          blocks.set(key, { ...row, tabId: row.tabId ?? MAIN_TAB_ID });
        }
        return { committed: true };
      }),
    commitSnapshot: async () => ({ committed: false, revisionId: null, revisionNumber: null }),
  };
  drafts.set(keyOf(artifactId, MAIN_TAB_ID), {
    artifactId,
    tabId: MAIN_TAB_ID,
    seq: 0,
    formatVersion: 1,
    state: { text: seed.text },
    updatedByUserId: null,
    updatedAt: NOW,
  });
  const world: ReservationWorld = {
    artifactId,
    store,
    artifactStore,
    plan: [],
    text: () => {
      const state = drafts.get(keyOf(artifactId, MAIN_TAB_ID))?.state as { text: string } | undefined;
      return state?.text ?? "";
    },
    ledger: () =>
      [...blocks.values()].filter((row) => row.deletedAt === null).sort((left, right) => left.ordinal - right.ordinal),
    pendingIds: () =>
      world
        .ledger()
        .filter((row) => row.kind === "pending")
        .map((row) => row.blockId),
    pendingOf: (intent: string) => {
      const row = world
        .ledger()
        .find((block) => block.kind === "pending" && (block.meta?.intent ?? "").startsWith(intent));
      assert.ok(row, `missing reservation with intent ${intent}`);
      return row;
    },
    deliver: async (input) =>
      applyOperations({
        store,
        artifactStore,
        artifactId,
        tabId: MAIN_TAB_ID,
        authorKind: input.authorId === undefined ? "agent" : "person",
        authorId: input.authorId ?? AGENT_ID,
        baseSeq: drafts.get(keyOf(artifactId, MAIN_TAB_ID))?.seq ?? 0,
        idempotencyKey: input.idempotencyKey,
        ops: [{ op: "replace_document", text: input.text }] as DocumentOperation[],
        now: NOW,
      }),
    poisonLedger: () => {
      poisoned = true;
    },
    healLedger: () => {
      poisoned = false;
    },
    draftSeq: () => drafts.get(keyOf(artifactId, MAIN_TAB_ID))?.seq ?? 0,
    injectOnNextDraftRead: (hook) => {
      armedHook = hook;
      draftReads = 0;
    },
  };
  return world;
};

const complete = (
  world: ReservationWorld,
  input: {
    requests: readonly ReservationRequest[];
    idempotencyKey: string;
    authorKind?: "person";
    plan?: readonly string[];
  },
): Promise<DocumentResult<CompletedReservations>> =>
  completeReservations({
    store: world.store,
    artifactStore: world.artifactStore,
    artifactId: world.artifactId,
    tabId: MAIN_TAB_ID,
    authorKind: (input.authorKind ?? "agent") as "agent",
    authorId: input.authorKind === undefined ? AGENT_ID : HUMAN_ID,
    idempotencyKey: input.idempotencyKey,
    plan: input.plan ?? world.plan,
    requests: input.requests,
    now: NOW,
  });

const deliver = (reservationId: string, markdown: string): ReservationRequest => ({
  op: "complete",
  reservationId,
  markdown,
});

const withdraw = (reservationId: string): ReservationRequest => ({ op: "withdraw", reservationId });

const assertText = (world: ReservationWorld, expectation: { has: string; why: string }): void => {
  assert.equal(world.text().includes(expectation.has), true, `${expectation.why}: ${expectation.has}`);
};

test("completing a reservation writes the delivered blocks once, keeps the slot identity and re-delivery stops", async () => {
  const world = await seeded({ text: SEED });
  const target = world.pendingOf("Redactar");
  const done = await complete(world, {
    requests: [deliver(target.blockId, "## Conclusiones\n\nRiesgos bajos.")],
    idempotencyKey: "c-1",
  });
  assert.equal(done.ok, true, JSON.stringify(done));
  if (!done.ok) return;
  const result = done.value;
  assert.deepEqual(result.completed, [target.blockId], "the completed reservation is reported");
  assert.deepEqual(result.withdrawn, []);
  assert.equal(result.seq, 1);
  assert.equal(result.replayed, false);
  assert.deepEqual(result.notices, [{ code: "pending_ended", ids: [target.blockId] }], "the reservation ended");
  assertText(world, { has: "## Conclusiones", why: "the delivered title lands in the slot" });
  assertText(world, { has: "Riesgos bajos.", why: "the delivered body lands in the slot" });
  assertText(world, { has: "Contexto establecido por el humano.", why: "the text before the slot is untouched" });
  assertText(world, { has: "Cierre humano.", why: "the text after the slot is untouched" });
  const live = world.ledger();
  const slot = live.find((row) => row.blockId === target.blockId);
  assert.ok(slot, "the slot keeps its stable identity");
  assert.equal(slot.kind, "heading", "a delivered slot is ordinary content");
  assert.equal(world.pendingIds().length, 1, "the other reservation is still pending");
  const repeat = await complete(world, { requests: [deliver(target.blockId, "## Reescrito")], idempotencyKey: "c-2" });
  assert.equal(repeat.ok, false, JSON.stringify(repeat));
  if (repeat.ok) return;
  assert.equal(repeat.reason, "reservation_already_delivered", "a delivered slot is no longer a reservation");
  assert.equal(world.text().includes("## Reescrito"), false, "the delivered title is not rewritten");
  assert.equal(world.text().includes("## Conclusiones"), true, "the delivered title survives");
});

test("the repeated identical request replays the recorded outcome after the human renames or deletes the result", async () => {
  const world = await seeded({ text: SEED });
  const target = world.pendingOf("Redactar");
  const first = await complete(world, {
    requests: [deliver(target.blockId, "## Conclusiones")],
    idempotencyKey: "c-same",
  });
  assert.equal(first.ok, true, JSON.stringify(first));
  const renamed = await world.deliver({
    text: world.text().replace("## Conclusiones", "Ahora es otra cosa"),
    authorId: HUMAN_ID,
    idempotencyKey: "h-rename",
  });
  assert.equal((renamed as { ok: boolean }).ok, true, JSON.stringify(renamed));
  const replay = await complete(world, {
    requests: [deliver(target.blockId, "## Conclusiones")],
    idempotencyKey: "c-same",
  });
  assert.equal(replay.ok, true, JSON.stringify(replay));
  if (!replay.ok) return;
  assert.equal(replay.value.replayed, true, "the recorded outcome replays");
  assert.deepEqual(replay.value.completed, [target.blockId], "the replay reports the recorded completion");
  assertText(world, { has: "Ahora es otra cosa", why: "the human rename survives the replay" });
  assert.equal(world.text().includes("## Conclusiones"), false, "the replay does not resurrect anything");
});

test("completing one reservation and later withdrawing it is refused in both orders without erasing results", async () => {
  const world = await seeded({ text: SEED });
  const first = world.pendingOf("Redactar");
  const second = world.pendingOf("Listar");
  const delivered = await complete(world, {
    requests: [deliver(first.blockId, "## Conclusiones")],
    idempotencyKey: "o-1",
  });
  assert.equal(delivered.ok, true, JSON.stringify(delivered));
  const lateWithdraw = await complete(world, {
    requests: [withdraw(first.blockId)],
    idempotencyKey: "o-2",
    authorKind: "person",
  });
  assert.equal(lateWithdraw.ok, false, JSON.stringify(lateWithdraw));
  if (lateWithdraw.ok) return;
  assert.equal(lateWithdraw.reason, "reservation_already_delivered", "a delivered slot cannot be withdrawn");
  assertText(world, { has: "## Conclusiones", why: "the late withdrawal does not erase the result" });
  const withdrawn = await complete(world, {
    requests: [withdraw(second.blockId)],
    idempotencyKey: "o-3",
    authorKind: "person",
  });
  assert.equal(withdrawn.ok, true, JSON.stringify(withdrawn));
  if (!withdrawn.ok) return;
  assert.deepEqual(withdrawn.value.withdrawn, [second.blockId]);
  const lateDeliver = await complete(world, {
    requests: [deliver(second.blockId, "## Riesgos")],
    idempotencyKey: "o-4",
  });
  assert.equal(lateDeliver.ok, false, JSON.stringify(lateDeliver));
  if (lateDeliver.ok) return;
  assert.equal(lateDeliver.reason, "reservation_withdrawn", "a withdrawn reservation cannot be delivered");
  assert.equal(world.pendingIds().length, 0, "no reservation is left");
});

test("a batch with a retired destination is refused wholesale, names it, and the live destinations keep working", async () => {
  const world = await seeded({ text: SEED });
  const first = world.pendingOf("Redactar");
  const second = world.pendingOf("Listar");
  const removed = await complete(world, {
    requests: [withdraw(first.blockId)],
    idempotencyKey: "m-1",
    authorKind: "person",
  });
  assert.equal(removed.ok, true, JSON.stringify(removed));
  const before = world.text();
  const mixed = await complete(world, {
    requests: [deliver(first.blockId, "## Fantasma"), deliver(second.blockId, "## Riesgos")],
    idempotencyKey: "m-2",
  });
  assert.equal(mixed.ok, false, JSON.stringify(mixed));
  if (mixed.ok) return;
  assert.equal(mixed.reason, "reservation_withdrawn", "the mixed batch is refused with the specific retired reason");
  assert.deepEqual(
    mixed.unavailable,
    [{ reservationId: first.blockId, reason: "withdrawn" }],
    "the retired destination is named",
  );
  assert.equal(world.text(), before, "nothing was mutated by the refused batch");
  assert.deepEqual(world.pendingIds(), [second.blockId], "the live destination is still pending");
  const followUp = await complete(world, { requests: [deliver(second.blockId, "## Riesgos")], idempotencyKey: "m-3" });
  assert.equal(followUp.ok, true, JSON.stringify(followUp));
  if (!followUp.ok) return;
  assert.deepEqual(followUp.value.completed, [second.blockId], "the live destination completes afterwards");
});

test("a duplicate destination or empty content refuses the batch without burning the idempotency key", async () => {
  const world = await seeded({ text: SEED });
  const first = world.pendingOf("Redactar");
  const duplicated = await complete(world, {
    requests: [deliver(first.blockId, "## Una vez"), deliver(first.blockId, "## Dos veces")],
    idempotencyKey: "d-1",
  });
  assert.equal(duplicated.ok, false, JSON.stringify(duplicated));
  if (!duplicated.ok) assert.equal(duplicated.reason, "reservation_duplicate_reservation", "the duplicate is named");
  assert.equal(world.pendingIds().includes(first.blockId), true, "nothing was consumed by the refused batch");
  const empty = await complete(world, { requests: [deliver(first.blockId, "   ")], idempotencyKey: "d-2" });
  assert.equal(empty.ok, false, JSON.stringify(empty));
  if (!empty.ok) assert.equal(empty.reason, "reservation_empty_content", "empty content is refused");
  const valid = await complete(world, { requests: [deliver(first.blockId, "## Conclusiones")], idempotencyKey: "d-2" });
  assert.equal(valid.ok, true, JSON.stringify(valid));
  if (!valid.ok) return;
  assert.equal(valid.value.seq, 1, "the refusals consumed no sequences");
});

test("identical pending titles keep independent identities and a withdrawn reservation is never redirected", async () => {
  const world = await seeded({
    text: ["# Plan", "> [!pending] Igual", "> [!pending] Igual", "Cierre."].join("\n\n"),
  });
  const twins = world.pendingIds();
  assert.equal(twins.length, 2, "both twins are reservations");
  const [left, right] = twins;
  const delivered = await complete(world, {
    requests: [deliver(left as string, "Primero igual.")],
    idempotencyKey: "t-1",
  });
  assert.equal(delivered.ok, true, JSON.stringify(delivered));
  const redirected = await complete(world, {
    requests: [withdraw(left as string)],
    idempotencyKey: "t-2",
    authorKind: "person",
  });
  assert.equal(redirected.ok, false, JSON.stringify(redirected));
  if (redirected.ok) return;
  assert.equal(
    redirected.reason,
    "reservation_already_delivered",
    "the delivered twin is not redirected to the surviving one",
  );
  assertText(world, { has: "Primero igual.", why: "the delivered twin keeps its content" });
  assert.deepEqual(world.pendingIds(), [right], "the surviving twin keeps its own identity");
  const surviving = await complete(world, {
    requests: [withdraw(right as string)],
    idempotencyKey: "t-3",
    authorKind: "person",
  });
  assert.equal(surviving.ok, true, JSON.stringify(surviving));
  if (!surviving.ok) return;
  assert.deepEqual(surviving.value.withdrawn, [right], "the surviving twin is withdrawn by its own identity");
  assertText(world, { has: "Primero igual.", why: "the withdrawal of one twin leaves the other's content" });
});

test("a reservation the human removed cannot be completed and an unknown id is refused as outside the plan", async () => {
  const world = await seeded({ text: SEED });
  const first = world.pendingOf("Redactar");
  const without = world
    .text()
    .replace("> [!pending] Redactar conclusiones", "Sustituido por el humano.")
    .replace("\n\n\n", "\n\n");
  const removed = await world.deliver({ text: without, authorId: HUMAN_ID, idempotencyKey: "r-1" });
  assert.equal((removed as { ok: boolean }).ok, true, JSON.stringify(removed));
  const late = await complete(world, { requests: [deliver(first.blockId, "## Fantasma")], idempotencyKey: "r-2" });
  assert.equal(late.ok, false, JSON.stringify(late));
  if (late.ok) return;
  assert.equal(late.reason, "reservation_withdrawn", "the removed reservation is not redirected to a similar block");
  assert.equal(world.pendingIds().length, 1, "the untouched reservation is still available");
  const unknown = await complete(world, {
    requests: [withdraw("pending-9-zzzz")],
    idempotencyKey: "r-3",
    authorKind: "person",
  });
  assert.equal(unknown.ok, false, JSON.stringify(unknown));
  if (!unknown.ok) assert.equal(unknown.reason, "reservation_not_in_plan", "an unknown id is outside the plan");
});

test("a drift between the reservation state and the write is refused atomically without TOCTOU resurrection", async () => {
  const world = await seeded({ text: SEED });
  world.poisonLedger();
  const first = world.pendingOf("Redactar");
  const raced = await complete(world, { requests: [deliver(first.blockId, "## Conclusiones")], idempotencyKey: "x-1" });
  assert.equal(raced.ok, false, JSON.stringify(raced));
  if (raced.ok) return;
  assert.equal(raced.kind, "operation_rejected", "the raced write is refused");
  assert.equal(raced.reason, "stale_block", "the guard against the current version caught the drift");
  assert.equal(world.pendingIds().includes(first.blockId), true, "the reservation is still pending");
  assert.equal(world.text().includes("## Conclusiones"), false, "nothing was written by the raced attempt");
  const retry = await complete(world, { requests: [deliver(first.blockId, "## Conclusiones")], idempotencyKey: "x-1" });
  assert.equal(retry.ok, false, JSON.stringify(retry));
  if (retry.ok) return;
  assert.equal(retry.reason, "replayed_rejection", "the refused attempt is not resurrected by its key");
  world.healLedger();
  const healed = await complete(world, {
    requests: [deliver(first.blockId, "## Conclusiones")],
    idempotencyKey: "x-3",
  });
  assert.equal(healed.ok, true, JSON.stringify(healed));
  if (!healed.ok) return;
  assertText(world, { has: "## Conclusiones", why: "the write succeeds once the ledger matches again" });
});

test("reservations split authors: the agent delivers, the editor withdraws, and a user-made pending outside the plan cannot be consumed", async () => {
  const world = await seeded({ text: SEED });
  const first = world.pendingOf("Redactar");
  const personDelivers = await complete(world, {
    requests: [deliver(first.blockId, "## Mío")],
    idempotencyKey: "p-1",
    authorKind: "person",
  });
  assert.equal(personDelivers.ok, false, JSON.stringify(personDelivers));
  if (!personDelivers.ok)
    assert.equal(personDelivers.reason, "reservation_completion_is_agent_only", "delivery is agent-only");
  const agentWithdraws = await complete(world, { requests: [withdraw(first.blockId)], idempotencyKey: "p-2" });
  assert.equal(agentWithdraws.ok, false, JSON.stringify(agentWithdraws));
  if (!agentWithdraws.ok)
    assert.equal(agentWithdraws.reason, "reservation_withdrawal_is_editor_only", "withdrawal is editor-only");
  const mixedAuthors = await complete(world, {
    requests: [deliver(first.blockId, "## Una"), withdraw(world.pendingOf("Listar").blockId)],
    idempotencyKey: "p-3",
  });
  assert.equal(mixedAuthors.ok, false, JSON.stringify(mixedAuthors));
  if (!mixedAuthors.ok) assert.equal(mixedAuthors.reason, "reservation_batch_has_one_author", "one batch, one author");
  assert.equal(world.pendingIds().length, 2, "the refused attempts consumed nothing");
  const outside = await complete(world, {
    requests: [withdraw("pending-1-ffff")],
    idempotencyKey: "p-4",
    authorKind: "person",
  });
  assert.equal(outside.ok, false, JSON.stringify(outside));
  if (!outside.ok) assert.equal(outside.reason, "reservation_not_in_plan", "an id outside the plan is refused");
  assert.equal(world.text(), SEED, "the draft is untouched");
});

test("delivery of one reservation supports multi-block content and the guarded and historical flows keep coexisting", async () => {
  const world = await seeded({ text: SEED });
  const first = world.pendingOf("Redactar");
  const done = await complete(world, {
    requests: [deliver(first.blockId, "## Conclusiones\n\nRiesgos bajos.\n\nDetalle final.")],
    idempotencyKey: "g-1",
  });
  assert.equal(done.ok, true, JSON.stringify(done));
  if (!done.ok) return;
  assertText(world, { has: "## Conclusiones", why: "the delivered heading" });
  assertText(world, { has: "Riesgos bajos.", why: "the delivered paragraph" });
  assertText(world, { has: "Detalle final.", why: "the second delivered paragraph" });
  const live = world.ledger();
  assert.equal(live.filter((row) => row.blockId === first.blockId).length, 1, "the slot is one block");
  assert.equal(
    live.filter((row) => row.kind === "heading" || row.kind === "paragraph").length >= 3,
    true,
    "the delivery produced several ordinary blocks",
  );
  const second = world.pendingOf("Listar");
  const guarded = await world.deliver({
    text: world.text().replace("> [!pending] Listar riesgos", "## Riesgos"),
    idempotencyKey: "g-2",
  });
  assert.equal((guarded as { ok: boolean }).ok, true, JSON.stringify(guarded));
  assert.equal(world.pendingIds().length, 0, "the historical flow retired the last reservation");
  void second;
  const human = await world.deliver({
    text: "# Plan\n\nReescrito por el humano.\n",
    authorId: HUMAN_ID,
    idempotencyKey: "g-3",
  });
  assert.equal((human as { ok: boolean }).ok, true, JSON.stringify(human));
  assertText(world, { has: "Reescrito por el humano.", why: "the historical flow keeps working" });
});

test("reservations are text-only and refuse an empty batch without side effects", async () => {
  const world = await seeded({ text: SEED });
  const empty = await complete(world, { requests: [], idempotencyKey: "e-1" });
  assert.equal(empty.ok, false, JSON.stringify(empty));
  if (!empty.ok) assert.equal(empty.kind, "validation", "an empty batch is refused");
  assert.equal(world.pendingIds().length, 2, "the empty batch consumed nothing");
  assert.equal(world.text(), SEED, "the draft is untouched");
});

const THREE = ["# Plan", "> [!pending] Uno", "> [!pending] Dos", "> [!pending] Tres", "Cierre."].join("\n\n");

test("remaining follows the plan order, keeps only authorized live pendings and drops tombstones", async () => {
  const world = await seeded({ text: THREE });
  const [uno, dos, tres] = world.pendingIds();
  assert.ok(uno && dos && tres);
  const delivered = await complete(world, {
    requests: [deliver(uno, "Contenido del primero.")],
    idempotencyKey: "po-1",
    plan: [tres, uno, dos],
  });
  assert.equal(delivered.ok, true, JSON.stringify(delivered));
  if (!delivered.ok) return;
  assert.deepEqual(
    delivered.value.remaining,
    [tres, dos],
    "remaining is the plan-ordered intersection with live pendings, minus the consumed id",
  );
  const foreign = await complete(world, {
    requests: [deliver(uno, "Otra vez.")],
    idempotencyKey: "po-2",
    plan: [dos],
  });
  assert.equal(foreign.ok, false, JSON.stringify(foreign));
  if (!foreign.ok)
    assert.equal(foreign.reason, "reservation_not_in_plan", "a consumed id outside the plan is refused by membership");
  const resolution = resolveReservations({
    blocks: [
      { id: uno, kind: "pending", hash: "h1", deleted: true },
      { id: dos, kind: "pending", hash: "h2" },
      { id: tres, kind: "pending", hash: "h3", deleted: true },
    ],
    plan: [tres, uno, dos],
    requests: [deliver(dos, "Contenido.")],
  });
  assert.equal(resolution.ok, true, JSON.stringify(resolution));
  if (!resolution.ok) return;
  assert.deepEqual(resolution.remaining, [], "a tombstoned pending row is not remaining even when the plan lists it");
  const outside = resolveReservations({
    blocks: [
      { id: "heading-1-x", kind: "heading", hash: "hh" },
      { id: dos, kind: "pending", hash: "h2" },
    ],
    plan: [dos],
    requests: [deliver("heading-1-x", "## Robado")],
  });
  assert.equal(outside.ok, false, JSON.stringify(outside));
  if (outside.ok) return;
  assert.deepEqual(
    outside.unavailable,
    [{ reservationId: "heading-1-x", reason: "not_in_plan" }],
    "a normal block outside the plan is refused by membership, not reported as delivered",
  );
});

test("remaining is the plan intersection in the first answer and the replay, never ledger-only pendings", async () => {
  const world = await seeded({ text: SEED });
  const first = world.pendingOf("Redactar");
  const second = world.pendingOf("Listar");
  const done = await complete(world, {
    requests: [deliver(first.blockId, "## Conclusiones")],
    idempotencyKey: "lr-1",
    plan: [first.blockId],
  });
  assert.equal(done.ok, true, JSON.stringify(done));
  if (!done.ok) return;
  assert.deepEqual(done.value.remaining, [], "a pending outside the plan is never reported");
  assert.equal(world.ledger().filter((row) => row.kind === "pending").length, 1, "the outside pending still exists");
  assert.notEqual(second.blockId, undefined, "the outside id stays out of the answer");
  const replay = await complete(world, {
    requests: [deliver(first.blockId, "## Conclusiones")],
    idempotencyKey: "lr-1",
    plan: [first.blockId],
  });
  assert.equal(replay.ok, true, JSON.stringify(replay));
  if (!replay.ok) return;
  assert.equal(replay.value.replayed, true, "the retry replays");
  assert.deepEqual(replay.value.remaining, [], "the replay applies the same plan filter");
});

test("the reservation fingerprint is isolated from historical operations, tab and author", async () => {
  const world = await seeded({ text: SEED });
  const first = world.pendingOf("Redactar");
  const historical = await applyOperations({
    store: world.store,
    artifactStore: world.artifactStore,
    artifactId: world.artifactId,
    tabId: MAIN_TAB_ID,
    authorKind: "agent",
    authorId: AGENT_ID,
    baseSeq: 0,
    idempotencyKey: "iso-1",
    ops: [{ op: "append_blocks", text: "Histórico." }] as DocumentOperation[],
    now: NOW,
  });
  assert.equal(historical.ok, true, JSON.stringify(historical));
  const stolen = await complete(world, {
    requests: [withdraw(first.blockId)],
    idempotencyKey: "iso-1",
    authorKind: "person",
  });
  assert.equal(stolen.ok, false, JSON.stringify(stolen));
  if (!stolen.ok) {
    assert.equal(
      stolen.reason,
      "request_payload_mismatch",
      "a historical record with the same key never reports success",
    );
    assert.equal(stolen.kind, "operation_rejected");
  }
  assert.equal(world.pendingIds().includes(first.blockId), true, "the reservation survived the key collision");
  assert.equal(world.text().includes("Histórico."), true, "the historical operation is untouched");
});

test("a concurrent key collision never reports the other batch's success", async () => {
  const world = await seeded({ text: SEED });
  const outcome = await Promise.all([
    applyOperations({
      store: world.store,
      artifactStore: world.artifactStore,
      artifactId: world.artifactId,
      tabId: MAIN_TAB_ID,
      authorKind: "agent",
      authorId: AGENT_ID,
      baseSeq: 0,
      idempotencyKey: "race-1",
      ops: [{ op: "append_blocks", text: "Ganador A." }] as DocumentOperation[],
      now: NOW,
    }),
    applyOperations({
      store: world.store,
      artifactStore: world.artifactStore,
      artifactId: world.artifactId,
      tabId: MAIN_TAB_ID,
      authorKind: "agent",
      authorId: AGENT_ID,
      baseSeq: 0,
      idempotencyKey: "race-1",
      ops: [{ op: "append_blocks", text: "Ganador B." }] as DocumentOperation[],
      now: NOW,
    }),
  ]);
  const applied = outcome.filter((entry) => entry.ok);
  assert.equal(applied.length, 1, `exactly one batch wins: ${JSON.stringify(outcome)}`);
  const loser = outcome.find((entry) => !entry.ok);
  assert.ok(loser);
  assert.equal(loser.reason, "request_payload_mismatch", "the loser never claims the winner's outcome");
  const text = world.text();
  assert.equal(text.includes("Ganador A.") !== text.includes("Ganador B."), true, "exactly one payload landed");
  assert.equal(text.includes("Ganador A.") && text.includes("Ganador B."), false, "the loser wrote nothing");
  const samePayload = await Promise.all([
    applyOperations({
      store: world.store,
      artifactStore: world.artifactStore,
      artifactId: world.artifactId,
      tabId: MAIN_TAB_ID,
      authorKind: "agent",
      authorId: AGENT_ID,
      baseSeq: 1,
      idempotencyKey: "race-2",
      ops: [{ op: "append_blocks", text: "Repetido." }] as DocumentOperation[],
      now: NOW,
    }),
    applyOperations({
      store: world.store,
      artifactStore: world.artifactStore,
      artifactId: world.artifactId,
      tabId: MAIN_TAB_ID,
      authorKind: "agent",
      authorId: AGENT_ID,
      baseSeq: 1,
      idempotencyKey: "race-2",
      ops: [{ op: "append_blocks", text: "Repetido." }] as DocumentOperation[],
      now: NOW,
    }),
  ]);
  assert.equal(samePayload.filter((entry) => entry.ok).length, 2, "the same payload replays under a key race");
});

test("a complete whose markdown is a pending marker is refused and the slot stays reusable by nobody", async () => {
  const world = await seeded({ text: SEED });
  const target = world.pendingOf("Redactar");
  const refusedAttempt = await complete(world, {
    requests: [deliver(target.blockId, "> [!pending] Reutilizable")],
    idempotencyKey: "rc-1",
  });
  assert.equal(refusedAttempt.ok, false, JSON.stringify(refusedAttempt));
  if (!refusedAttempt.ok) {
    assert.equal(refusedAttempt.reason, "reservation_reusable_content", "a pending marker cannot be delivered");
    assert.equal(refusedAttempt.kind, "operation_rejected");
  }
  const nested = await complete(world, {
    requests: [deliver(target.blockId, "## Título\n\n> [!pending] Escondido")],
    idempotencyKey: "rc-2",
  });
  assert.equal(nested.ok, false, JSON.stringify(nested));
  if (!nested.ok) assert.equal(nested.reason, "reservation_reusable_content", "an embedded marker is refused too");
  assert.equal(world.pendingIds().includes(target.blockId), true, "the slot is still a pending reservation");
  assert.equal(world.text().includes("Reutilizable"), false, "nothing was written by the refused attempts");
  const real = await complete(world, {
    requests: [deliver(target.blockId, "## Conclusiones reales")],
    idempotencyKey: "rc-1",
  });
  assert.equal(real.ok, true, JSON.stringify(real));
  if (!real.ok) return;
  assert.deepEqual(real.value.completed, [target.blockId], "the same key delivers real content after the refusals");
  assert.equal(world.pendingIds().includes(target.blockId), false, "the reservation is consumed once, by real content");
});

test("malformed request entries are validated before any op access", async () => {
  const world = await seeded({ text: SEED });
  const malformed = await complete(world, {
    requests: [null as unknown as ReservationRequest],
    idempotencyKey: "nv-1",
  });
  assert.equal(malformed.ok, false, JSON.stringify(malformed));
  if (!malformed.ok) {
    assert.equal(malformed.kind, "validation", "null entries are refused as validation");
    assert.equal(malformed.reason, "reservation_requests_invalid", "the batch is named invalid, not crashed");
  }
  const domain = resolveReservations({
    blocks: world.ledger().map((row) => ({ id: row.blockId, kind: row.kind, hash: row.hash })),
    plan: world.pendingIds(),
    requests: [null as unknown as ReservationRequest],
  });
  assert.equal(domain.ok, false, JSON.stringify(domain));
  if (!domain.ok) assert.equal(domain.reason, "invalid_request", "the resolver refuses null entries too");
  assert.equal(world.text(), SEED, "the draft is untouched by malformed input");
});

const FOUR = [
  "# Plan",
  "> [!pending] Uno A",
  "> [!pending] Dos B",
  "> [!pending] Tres C",
  "> [!pending] Cuatro D",
  "Cierre humano.",
].join("\n\n");

test("remaining uses the confirmed write state: a concurrent withdrawal is not re-offered", async () => {
  const world = await seeded({ text: FOUR });
  const a = world.pendingOf("Uno A");
  const b = world.pendingOf("Dos B");
  const c = world.pendingOf("Tres C");
  const d = world.pendingOf("Cuatro D");
  world.plan = [c.blockId, a.blockId, b.blockId];
  world.injectOnNextDraftRead(async () => {
    const raced = await complete(world, {
      requests: [withdraw(c.blockId)],
      idempotencyKey: "race-w2-person",
      authorKind: "person",
    });
    assert.equal(raced.ok, true, JSON.stringify(raced));
  });
  const raced = await complete(world, {
    requests: [deliver(a.blockId, "## Conclusiones")],
    idempotencyKey: "race-w2-agent",
  });
  assert.equal(raced.ok, true, JSON.stringify(raced));
  if (!raced.ok) return;
  assert.deepEqual(raced.value.completed, [a.blockId], "the delivery still commits");
  assert.deepEqual(
    raced.value.remaining,
    [b.blockId],
    "the concurrently withdrawn C is not re-offered from the pre-commit snapshot",
  );
  assert.equal(JSON.stringify(raced.value).includes(d.blockId), false, "D outside the plan stays invisible");
  assert.equal(world.draftSeq(), 2, "the withdrawal and the delivery each consumed one sequence");
  const lateC = await complete(world, {
    requests: [deliver(c.blockId, "## Fantasma")],
    idempotencyKey: "race-w2-late",
  });
  assert.equal(lateC.ok, false, JSON.stringify(lateC));
  if (!lateC.ok) assert.equal(lateC.reason, "reservation_withdrawn", "the next attempt for C self-heals");
  assert.equal(world.text().includes("## Fantasma"), false, "no ghost text was written");
});

test("several unavailable destinations are reported once with their individual causes", async () => {
  const world = await seeded({ text: SEED });
  const c = world.pendingOf("Redactar");
  const gone = await complete(world, {
    requests: [withdraw(c.blockId)],
    idempotencyKey: "d2-withdraw",
    authorKind: "person",
  });
  assert.equal(gone.ok, true, JSON.stringify(gone));
  const double = await complete(world, {
    requests: [deliver(c.blockId, "## Fantasma"), deliver("nope-1", "## Otro")],
    idempotencyKey: "d2-double",
  });
  assert.equal(double.ok, false, JSON.stringify(double));
  const refusal = double.ok ? null : double;
  assert.ok(refusal, "the mixed batch must be refused");
  if (!refusal) return;
  assert.equal(refusal.reason, "reservation_unavailable", "the reason prefix is applied once");
  assert.deepEqual(
    refusal.unavailable,
    [
      { reservationId: c.blockId, reason: "withdrawn" },
      { reservationId: "nope-1", reason: "not_in_plan" },
    ],
    "each unavailable id keeps its individual cause",
  );
  assert.equal(world.text().includes("## Fantasma"), false, "the refused batch wrote nothing");
});

test("delivering the planned id after a human inserts an identical pending keeps the human marker above", async () => {
  const world = await seeded({
    text: ["# Plan", "> [!pending] Igual", "> [!pending] Igual", "Cierre."].join("\n\n"),
  });
  const ids = world.pendingIds();
  assert.equal(ids.length, 2, "both twins are indexed");
  const [left, right] = ids as [string, string];
  world.plan = [left, right];
  const first = await complete(world, { requests: [deliver(left, "Primero igual.")], idempotencyKey: "w5-left" });
  assert.equal(first.ok, true, JSON.stringify(first));
  const insert = await applyOperations({
    store: world.store,
    artifactStore: world.artifactStore,
    artifactId: world.artifactId,
    tabId: MAIN_TAB_ID,
    authorKind: "person",
    authorId: HUMAN_ID,
    baseSeq: world.draftSeq(),
    idempotencyKey: "w5-insert",
    ops: [{ op: "insert_blocks", beforeBlockId: right, markdown: "> [!pending] Igual" }] as DocumentOperation[],
    now: NOW,
  });
  assert.equal(insert.ok, true, JSON.stringify(insert));
  const original = world.ledger().find((row) => row.blockId === right);
  assert.ok(original, "the planned id survives the human insert");
  assert.equal(original.kind, "pending", "the planned id stays on a pending block");
  assert.equal(
    world.ledger().filter((row) => row.kind === "pending").length,
    2,
    "the human marker is a separate pending block",
  );
  const second = await complete(world, { requests: [deliver(right, "Segundo igual.")], idempotencyKey: "w5-right" });
  assert.equal(second.ok, true, JSON.stringify(second));
  if (!second.ok) return;
  assert.equal(
    world.text(),
    ["# Plan", "Primero igual.", "> [!pending] Igual", "Segundo igual.", "Cierre."].join("\n\n"),
    "the human marker stays above and the delivery lands below at the original anchor",
  );
  const delivered = world.ledger().find((row) => row.blockId === right);
  assert.equal(delivered?.kind, "paragraph", "the planned id delivered its own slot as ordinary content");
  const human = world.ledger().find((row) => row.kind === "pending" && row.blockId !== right);
  assert.ok(human, "the human's marker is still pending and untracked");
});
