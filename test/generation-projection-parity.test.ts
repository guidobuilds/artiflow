import assert from "node:assert/strict";
import { test } from "node:test";

import {
  applyOperations,
  ensureBlocks,
  MAIN_TAB_ID,
  type AppliedOperations,
  type BlockRecord,
  type DocumentResult,
  type DocumentStore,
  type DraftRecord,
  type OperationRecord,
} from "../apps/api/src/domain/documents/service.ts";
import { DOCUMENT_FORMAT_VERSION, type DocumentOperation } from "@artiflow/domain/document-operations";
import {
  projectDocumentGeneration,
  type DraftDocumentSide,
  type ShareableDocument,
} from "@artiflow/domain/generation-projection";
import { memoryStore } from "./helpers/storage-fakes.ts";

const NOW = new Date("2026-11-21T12:00:00.000Z");
const ARTIFACT = "parity-artifact";
const AGENT = "agente-paridad";
const HUMAN = "humano-paridad";

type WorldState = { rows: BlockRecord[]; text: string };

type World = {
  materialize: () => Promise<void>;
  apply: (
    ops: DocumentOperation[],
    options?: { authorKind?: "agent" | "person"; baseSeq?: number },
  ) => Promise<DocumentResult<AppliedOperations>>;
  draftText: () => string;
  rows: () => BlockRecord[];
  capture: () => WorldState;
};

const fakeWorld = (seed: { text: string; publishedSeq: number }): World => {
  const drafts = new Map<string, DraftRecord>();
  drafts.set(ARTIFACT, {
    artifactId: ARTIFACT,
    tabId: MAIN_TAB_ID,
    seq: seed.publishedSeq,
    formatVersion: DOCUMENT_FORMAT_VERSION,
    state: { formatVersion: DOCUMENT_FORMAT_VERSION, text: seed.text },
    updatedByUserId: null,
    updatedAt: NOW,
  });
  const operations: OperationRecord[] = [];
  const blockRows = new Map<string, BlockRecord>();
  const store: DocumentStore = {
    readArtifact: async (id) =>
      id === ARTIFACT
        ? {
            artifactId: id,
            kind: "markdown",
            publishedSeq: seed.publishedSeq,
            currentRevisionId: null,
            revisionCount: 0,
            latestSnapshot: null,
          }
        : null,
    readDraft: async (id) => drafts.get(id) ?? null,
    insertDraftIfAbsent: async (record) => {
      if (!drafts.has(record.artifactId)) drafts.set(record.artifactId, record);
      return drafts.get(record.artifactId) as DraftRecord;
    },
    readOperation: async (id, idempotencyKey) =>
      operations.find((row) => row.artifactId === id && row.idempotencyKey === idempotencyKey) ?? null,
    readBlocks: async (id) => [...blockRows.values()].filter((row) => row.artifactId === id),
    insertBlocks: async (input) => {
      if (blockRows.size > 0) return { inserted: false };
      for (const row of input.blocks) blockRows.set(row.blockId, row);
      return { inserted: true };
    },
    readSnapshotAtOrBefore: async () => null,
    readAppliedOperations: async () => [],
    commitOperation: async (input) => {
      if (operations.some((row) => row.idempotencyKey === input.operation.idempotencyKey)) return { committed: false };
      operations.push(input.operation);
      if (input.draft) drafts.set(input.draft.artifactId, input.draft);
      for (const row of input.blocks ?? []) blockRows.set(row.blockId, row);
      return { committed: true };
    },
    commitSnapshot: async () => ({ committed: false, revisionId: null, revisionNumber: null }),
  };
  const draftText = (): string => {
    const draft = drafts.get(ARTIFACT);
    assert.ok(draft, "el borrador sintético existe");
    return (draft.state as { text: string }).text;
  };
  const rows = (): BlockRecord[] =>
    [...blockRows.values()].filter((row) => row.deletedAt === null).sort((left, right) => left.ordinal - right.ordinal);
  return {
    materialize: async () => {
      const ensured = await ensureBlocks({ store, artifactId: ARTIFACT });
      assert.equal(ensured.ok, true, ensured.ok ? "" : ensured.reason);
    },
    apply: async (ops, options = {}) => {
      const current = drafts.get(ARTIFACT);
      assert.ok(current, "el borrador sintético existe");
      return applyOperations({
        store,
        artifactStore: memoryStore().store,
        artifactId: ARTIFACT,
        authorKind: options.authorKind ?? "agent",
        authorId: (options.authorKind ?? "agent") === "agent" ? AGENT : HUMAN,
        baseSeq: options.baseSeq ?? current.seq,
        idempotencyKey: `key-${operations.length + 1}`,
        ops,
        now: NOW,
      });
    },
    draftText,
    rows,
    capture: (): WorldState => ({ rows: rows(), text: draftText() }),
  };
};

const shareableOf = (text: string, rows: readonly BlockRecord[]): ShareableDocument => ({
  formatVersion: DOCUMENT_FORMAT_VERSION,
  text,
  blocks: rows.map((row) => ({
    blockId: row.blockId,
    kind: row.kind,
    ordinal: row.ordinal,
    line: row.line,
    endLine: row.endLine,
    hash: row.hash,
    rev: row.rev,
    origin: "shared",
  })),
});

const draftSideOf = (rows: readonly BlockRecord[]): DraftDocumentSide => ({
  blocks: rows.map((row) => ({ blockId: row.blockId, hash: row.hash, rev: row.rev })),
});

const projectAgainst = (
  state: WorldState,
  ops: readonly DocumentOperation[],
): { view: ShareableDocument; minted: string[]; deleted: string[] } => {
  const outcome = projectDocumentGeneration({
    base: shareableOf(state.text, state.rows),
    work: null,
    draft: draftSideOf(state.rows),
    batch: ops,
  });
  if (!outcome.ok) throw new Error(`la proyección rechazó: ${outcome.reason} en op ${outcome.opIndex}`);
  return outcome;
};

const assertSameBlocks = (
  view: ShareableDocument,
  serviceRows: readonly BlockRecord[],
  baseRows: readonly BlockRecord[],
): void => {
  const carried = new Set(baseRows.map((row) => row.blockId));
  assert.equal(view.blocks.length, serviceRows.length);
  for (const [index, row] of view.blocks.entries()) {
    const serviceRow = serviceRows[index];
    assert.ok(serviceRow, `el servicio devolvió ${serviceRows.length} filas y la vista ${view.blocks.length}`);
    assert.equal(row.ordinal, serviceRow.ordinal);
    assert.equal(row.kind, serviceRow.kind);
    assert.equal(row.line, serviceRow.line);
    assert.equal(row.endLine, serviceRow.endLine);
    assert.equal(row.hash, serviceRow.hash);
    if (carried.has(serviceRow.blockId)) {
      assert.equal(row.blockId, serviceRow.blockId);
      assert.equal(row.rev, serviceRow.rev, "los bloques heredados conservan la rev recibida");
    } else {
      assert.match(row.blockId, /^b_[0-9a-f]{8}$/, "los bloques nuevos acuñan id del ledger");
      assert.match(serviceRow.blockId, /^b_[0-9a-f]{8}$/, "el servicio acuña ids del mismo formato");
      assert.equal("rev" in row, false, "la vista no inventa rev para bloques nuevos");
      assert.equal(typeof serviceRow.rev, "number", "el servicio asigna la rev de frontera al persistir");
    }
  }
};

test("paridad con el servicio: reemplazo del último bloque con salto de línea final", async () => {
  const world = fakeWorld({ text: "Primer párrafo.\n\nÚltimo bloque.\n", publishedSeq: 5 });
  await world.materialize();
  const before = world.capture();
  const target = before.rows[1];
  assert.ok(target);
  const ops: DocumentOperation[] = [
    {
      op: "replace_block",
      blockId: target.blockId,
      markdown: "Último reemplazado por el agente.",
      ifHash: target.hash,
    },
  ];
  const service = await world.apply(ops);
  assert.equal(service.ok, true, service.ok ? "" : service.reason);
  const outcome = projectAgainst(before, ops);
  assert.deepEqual(outcome.view.text, "Primer párrafo.\n\nÚltimo reemplazado por el agente.\n");
  assert.equal(outcome.view.text, world.draftText());
  assertSameBlocks(outcome.view, world.rows(), before.rows);
});

test("paridad con el servicio: reemplazo del último bloque sin salto final", async () => {
  const world = fakeWorld({ text: "Primer párrafo.\n\nÚltimo bloque.", publishedSeq: 5 });
  await world.materialize();
  const before = world.capture();
  const target = before.rows[1];
  assert.ok(target);
  const ops: DocumentOperation[] = [
    {
      op: "replace_block",
      blockId: target.blockId,
      markdown: "Último reemplazado por el agente.",
      ifHash: target.hash,
    },
  ];
  const service = await world.apply(ops);
  assert.equal(service.ok, true, service.ok ? "" : service.reason);
  const outcome = projectAgainst(before, ops);
  assert.deepEqual(outcome.view.text, "Primer párrafo.\n\nÚltimo reemplazado por el agente.");
  assert.equal(outcome.view.text, world.draftText());
  assertSameBlocks(outcome.view, world.rows(), before.rows);
});

test("paridad con el servicio: inserción al final y a mitad del documento", async () => {
  const tail = fakeWorld({ text: "Primer párrafo.\n\nÚltimo bloque.", publishedSeq: 5 });
  await tail.materialize();
  const tailBefore = tail.capture();
  const last = tailBefore.rows[1];
  assert.ok(last);
  const tailOps: DocumentOperation[] = [
    { op: "insert_blocks", afterBlockId: last.blockId, markdown: "Apéndice del agente." },
  ];
  const tailService = await tail.apply(tailOps);
  assert.equal(tailService.ok, true, tailService.ok ? "" : tailService.reason);
  const tailOutcome = projectAgainst(tailBefore, tailOps);
  assert.deepEqual(tailOutcome.view.text, "Primer párrafo.\n\nÚltimo bloque.\n\nApéndice del agente.\n");
  assert.equal(tailOutcome.view.text, tail.draftText());
  assert.equal(tailOutcome.minted.length, 1);
  assertSameBlocks(tailOutcome.view, tail.rows(), tailBefore.rows);

  const middle = fakeWorld({ text: "Primer párrafo.\n\nÚltimo bloque.\n", publishedSeq: 5 });
  await middle.materialize();
  const middleBefore = middle.capture();
  const first = middleBefore.rows[0];
  assert.ok(first);
  const middleOps: DocumentOperation[] = [
    { op: "insert_blocks", afterBlockId: first.blockId, markdown: "Interludio del agente." },
  ];
  const middleService = await middle.apply(middleOps);
  assert.equal(middleService.ok, true, middleService.ok ? "" : middleService.reason);
  const middleOutcome = projectAgainst(middleBefore, middleOps);
  assert.deepEqual(middleOutcome.view.text, "Primer párrafo.\n\nInterludio del agente.\n\nÚltimo bloque.\n");
  assert.equal(middleOutcome.view.text, middle.draftText());
  assertSameBlocks(middleOutcome.view, middle.rows(), middleBefore.rows);
});

test("paridad con el servicio: lote de múltiples operaciones resuelto en orden", async () => {
  const world = fakeWorld({ text: "Uno.\n\nDos.\n\nTres.", publishedSeq: 5 });
  await world.materialize();
  const before = world.capture();
  const first = before.rows[0];
  const third = before.rows[2];
  assert.ok(first && third);
  const ops: DocumentOperation[] = [
    { op: "replace_block", blockId: first.blockId, markdown: "Uno reemplazado.", ifHash: first.hash },
    { op: "insert_blocks", afterBlockId: third.blockId, markdown: "Cierre del agente." },
  ];
  const service = await world.apply(ops);
  assert.equal(service.ok, true, service.ok ? "" : service.reason);
  const outcome = projectAgainst(before, ops);
  assert.deepEqual(outcome.view.text, "Uno reemplazado.\n\nDos.\n\nTres.\n\nCierre del agente.\n");
  assert.equal(outcome.view.text, world.draftText());
  assert.equal(outcome.view.blocks.length - before.rows.length, outcome.minted.length);
  assertSameBlocks(outcome.view, world.rows(), before.rows);
});

test("paridad con el servicio: desplazamiento de líneas por cambio humano independiente", async () => {
  const world = fakeWorld({ text: "Uno.\n\nDos.\n\nTres.", publishedSeq: 5 });
  await world.materialize();
  const sharedRows = world.capture().rows;
  const target = sharedRows[2];
  assert.ok(target);
  const human = await world.apply([{ op: "insert_text", text: "Aporte del humano.\n\n", at: { line: 1, column: 1 } }], {
    authorKind: "person",
  });
  assert.equal(human.ok, true, human.ok ? "" : human.reason);
  assert.deepEqual(world.draftText(), "Aporte del humano.\n\nUno.\n\nDos.\n\nTres.");
  const afterHuman = world.rows();
  assert.equal(afterHuman.length, 4);
  const shiftedUno = afterHuman.find((row) => row.blockId === sharedRows[0]?.blockId);
  assert.ok(shiftedUno);
  assert.equal(shiftedUno.hash, sharedRows[0]?.hash, "el humano no tocó el contenido de Uno");
  assert.equal(shiftedUno.line !== sharedRows[0]?.line, true, "las líneas del borrador se desplazaron");
  const ops: DocumentOperation[] = [
    { op: "replace_block", blockId: target.blockId, markdown: "Tres reemplazado.", ifHash: target.hash },
  ];
  const service = await world.apply(ops);
  assert.equal(service.ok, true, service.ok ? "" : service.reason);
  const outcome = projectDocumentGeneration({
    base: shareableOf("Uno.\n\nDos.\n\nTres.", sharedRows),
    work: null,
    draft: draftSideOf(afterHuman),
    batch: ops,
  });
  assert.equal(outcome.ok, true, outcome.ok ? "" : outcome.reason);
  assert.deepEqual(outcome.view.text, "Uno.\n\nDos.\n\nTres reemplazado.");
  assert.equal(outcome.view.text.includes("Aporte del humano"), false);
  assert.equal(world.draftText(), "Aporte del humano.\n\nUno.\n\nDos.\n\nTres reemplazado.");
  const viewUno = outcome.view.blocks[0];
  assert.ok(viewUno);
  assert.equal(viewUno.blockId, sharedRows[0]?.blockId);
  assert.equal(viewUno.line, sharedRows[0]?.line, "la vista comparte la indexación de la copia compartible");
  const draftUno = afterHuman.find((row) => row.blockId === viewUno.blockId);
  assert.ok(draftUno);
  assert.equal(draftUno.line !== viewUno.line, true, "el borrador desplazó la línea del mismo bloque");
});

test("paridad de guardas con el servicio: ifRev vigente pasa, vencida se rechaza", async () => {
  const fresh = fakeWorld({ text: "Uno.\n\nDos.", publishedSeq: 5 });
  await fresh.materialize();
  const freshBefore = fresh.capture();
  const freshRow = freshBefore.rows[0];
  assert.ok(freshRow);
  assert.equal(freshRow.rev, 5);
  const freshOps: DocumentOperation[] = [
    { op: "replace_block", blockId: freshRow.blockId, markdown: "Uno nuevo.", ifHash: freshRow.hash, ifRev: 5 },
  ];
  const freshService = await fresh.apply(freshOps);
  assert.equal(freshService.ok, true, freshService.ok ? "" : freshService.reason);
  const freshOutcome = projectAgainst(freshBefore, freshOps);
  assert.deepEqual(freshOutcome.view.text, "Uno nuevo.\n\nDos.");
  assert.equal(freshOutcome.view.text, fresh.draftText());

  const stale = fakeWorld({ text: "Uno.\n\nDos.", publishedSeq: 5 });
  await stale.materialize();
  const staleBefore = stale.capture();
  const staleRow = staleBefore.rows[0];
  assert.ok(staleRow);
  const staleService = await stale.apply([
    { op: "replace_block", blockId: staleRow.blockId, markdown: "Uno nuevo.", ifHash: staleRow.hash, ifRev: 4 },
  ]);
  assert.equal(staleService.ok, false);
  if (staleService.ok) return;
  assert.equal(staleService.reason, "stale_block");
  const staleOutcome = projectDocumentGeneration({
    base: shareableOf(staleBefore.text, staleBefore.rows),
    work: null,
    draft: draftSideOf(staleBefore.rows),
    batch: [
      { op: "replace_block", blockId: staleRow.blockId, markdown: "Uno nuevo.", ifHash: staleRow.hash, ifRev: 4 },
    ],
  });
  assert.equal(staleOutcome.ok, false);
  if (staleOutcome.ok) return;
  assert.equal(staleOutcome.reason, "stale_guard");
  assert.equal(staleOutcome.detail.currentHash, staleRow.hash);
});

test("rev del servicio es frontera de revisión compartida, no versión por bloque", async () => {
  const published = fakeWorld({ text: "Uno.\n\nDos.", publishedSeq: 5 });
  await published.materialize();
  const publishedBefore = published.capture();
  const publishedRow = publishedBefore.rows[0];
  assert.ok(publishedRow);
  const replaceOps: DocumentOperation[] = [
    { op: "replace_block", blockId: publishedRow.blockId, markdown: "Uno nuevo.", ifHash: publishedRow.hash },
  ];
  const service = await published.apply(replaceOps);
  assert.equal(service.ok, true, service.ok ? "" : service.reason);
  const replacedRow = published.rows()[0];
  assert.ok(replacedRow);
  assert.equal(replacedRow.blockId, publishedRow.blockId);
  assert.equal(replacedRow.hash !== publishedRow.hash, true, "el hash cambió con el reemplazo");
  assert.equal(replacedRow.rev, 5, "rev sigue en la frontera compartida publicada, no avanza por edición");
  const outcome = projectDocumentGeneration({
    base: shareableOf(published.draftText(), published.rows()),
    work: null,
    draft: draftSideOf(published.rows()),
    batch: [{ op: "replace_block", blockId: replacedRow.blockId, markdown: "Uno otra vez.", ifHash: replacedRow.hash }],
  });
  assert.equal(outcome.ok, true, outcome.ok ? "" : outcome.reason);
  const viewReplaced = outcome.view.blocks[0];
  assert.ok(viewReplaced);
  assert.equal(viewReplaced.rev, 5, "la proyección traslada la rev recibida sin inventar un contador");

  const unpublished = fakeWorld({ text: "Uno.\n\nDos.", publishedSeq: 0 });
  await unpublished.materialize();
  const unpublishedBefore = unpublished.capture();
  const unpublishedRow = unpublishedBefore.rows[0];
  assert.ok(unpublishedRow);
  assert.equal(unpublishedRow.rev, 0);
  const unpublishedService = await unpublished.apply([
    { op: "replace_block", blockId: unpublishedRow.blockId, markdown: "Uno nuevo.", ifHash: unpublishedRow.hash },
  ]);
  assert.equal(unpublishedService.ok, true, unpublishedService.ok ? "" : unpublishedService.reason);
  const unpublishedReplaced = unpublished.rows()[0];
  assert.ok(unpublishedReplaced);
  assert.equal(unpublishedReplaced.rev, 1, "sin revisión publicada la frontera es la secuencia del borrador");
  assert.equal(unpublishedReplaced.hash !== unpublishedRow.hash, true);
});
