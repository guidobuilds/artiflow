import assert from "node:assert/strict";
import { test } from "node:test";

import { reconcileBlocks, type StableBlock } from "@artiflow/domain/document-blocks";
import { documentBlocks, type DocumentOperation } from "@artiflow/domain/document-operations";
import {
  projectDocumentGeneration,
  projectSceneGeneration,
  type DraftBlockRow,
  type DraftDocumentSide,
  type DraftSceneSide,
  type GenerationProjectionRefusal,
  type ShareableBlock,
  type ShareableDocument,
  type ShareableScene,
} from "@artiflow/domain/generation-projection";
import { frameHtmlOf, type SceneArtboardFrame, type SceneFrame, type SceneV2 } from "@artiflow/domain/scene";
import { sceneArtboardDigest } from "@artiflow/domain/scene-artboard";

const HUMAN_MARKER = "A-edicion-humana";
const AGENT_MARKER = "B-lote-agente";

const HEADING = "# Informe trimestral";
const SHARED_PARAGRAPH = "Los ingresos crecieron frente al trimestre anterior.";
const PENDING_BLOCK = "> [!pending] Redactar conclusiones\n> Falta cerrar la sección de riesgos.";
const HEADING_ID = "heading-1-f0a1";
const PARAGRAPH_ID = "paragraph-1-f0a2";
const PENDING_ID = "pending-1-f0a3";
const DRAFT_PARAGRAPH_ID = "paragraph-2-a111";
const HUMAN_PARAGRAPH = `Resumen del mes con ${HUMAN_MARKER} aún sin publicar.`;
const AGENT_CONCLUSIONS = `Conclusiones verificadas con ${AGENT_MARKER}.`;
const UNKNOWN_ID = "paragraph-9-zzzz";
const PRIVATE_FRAME_ID = "borrador-privado-9";
const ROW_REV = 7;

const BASE_TEXT = [HEADING, SHARED_PARAGRAPH, PENDING_BLOCK].join("\n\n");
const DRAFT_TEXT = [HEADING, HUMAN_PARAGRAPH, PENDING_BLOCK].join("\n\n");

type SectionSeed = { blockId: string; kind: StableBlock["kind"]; content: string };

const BASE_SEEDS: readonly SectionSeed[] = [
  { blockId: HEADING_ID, kind: "heading", content: HEADING },
  { blockId: PARAGRAPH_ID, kind: "paragraph", content: SHARED_PARAGRAPH },
  { blockId: PENDING_ID, kind: "pending", content: PENDING_BLOCK },
];

const DRAFT_SEEDS: readonly SectionSeed[] = [
  { blockId: HEADING_ID, kind: "heading", content: HEADING },
  { blockId: DRAFT_PARAGRAPH_ID, kind: "paragraph", content: HUMAN_PARAGRAPH },
  { blockId: PENDING_ID, kind: "pending", content: PENDING_BLOCK },
];

const blocksOfText = (text: string): readonly StableBlock[] => reconcileBlocks([], documentBlocks(text)).blocks;

const seededShared = (text: string, seeds: readonly SectionSeed[]): ShareableDocument => {
  const scanned = blocksOfText(text);
  assert.equal(scanned.length, seeds.length);
  const blocks: ShareableBlock[] = scanned.map((row, index) => {
    const seed = seeds[index];
    assert.ok(seed, `falta semilla para el bloque ${index}`);
    assert.equal(row.content, seed.content);
    assert.equal(row.kind, seed.kind);
    return {
      blockId: seed.blockId,
      kind: row.kind,
      ordinal: row.ordinal,
      line: row.line,
      endLine: row.endLine,
      hash: row.hash,
      rev: ROW_REV,
      origin: "shared",
    };
  });
  return { formatVersion: 1, text, blocks };
};

const seededDraft = (text: string, seeds: readonly SectionSeed[]): DraftDocumentSide => {
  const scanned = blocksOfText(text);
  assert.equal(scanned.length, seeds.length);
  const blocks: DraftBlockRow[] = scanned.map((row, index) => {
    const seed = seeds[index];
    assert.ok(seed, `falta semilla de borrador para el bloque ${index}`);
    assert.equal(row.content, seed.content);
    return { blockId: seed.blockId, hash: row.hash, rev: ROW_REV };
  });
  return { blocks };
};

const baseDoc = (): ShareableDocument => seededShared(BASE_TEXT, BASE_SEEDS);
const draftSide = (): DraftDocumentSide => seededDraft(DRAFT_TEXT, DRAFT_SEEDS);
const controlSide = (): DraftDocumentSide => seededDraft(BASE_TEXT, BASE_SEEDS);

const replaceBlockOp = (blockId: string, ifHash: string | undefined, markdown: string): DocumentOperation => ({
  op: "replace_block",
  blockId,
  markdown,
  ...(ifHash === undefined ? {} : { ifHash }),
});

const insertAfterOp = (afterBlockId: string, markdown: string): DocumentOperation => ({
  op: "insert_blocks",
  afterBlockId,
  markdown,
});

const insertBeforeOp = (beforeBlockId: string, markdown: string): DocumentOperation => ({
  op: "insert_blocks",
  beforeBlockId,
  markdown,
});

const deleteBlockOp = (blockId: string, ifHash: string): DocumentOperation => ({
  op: "delete_block",
  blockId,
  ifHash,
});

const deliveredDoc = (input: Parameters<typeof projectDocumentGeneration>[0]) => {
  const outcome = projectDocumentGeneration(input);
  if (!outcome.ok) throw new Error(`rechazo inesperado ${outcome.reason} en op ${outcome.opIndex}`);
  return outcome;
};

const refusedDoc = (input: Parameters<typeof projectDocumentGeneration>[0]): GenerationProjectionRefusal => {
  const outcome = projectDocumentGeneration(input);
  assert.equal(outcome.ok, false, "se esperaba un rechazo del lote completo");
  if (outcome.ok) throw new Error("inalcanzable");
  return outcome;
};

const deliveredScene = (input: Parameters<typeof projectSceneGeneration>[0]) => {
  const outcome = projectSceneGeneration(input);
  if (!outcome.ok) throw new Error(`rechazo inesperado ${outcome.reason} en op ${outcome.opIndex}`);
  return outcome;
};

const refusedScene = (input: Parameters<typeof projectSceneGeneration>[0]): GenerationProjectionRefusal => {
  const outcome = projectSceneGeneration(input);
  assert.equal(outcome.ok, false, "se esperaba un rechazo del lote completo");
  if (outcome.ok) throw new Error("inalcanzable");
  return outcome;
};

const hashOfRow = (doc: ShareableDocument, blockId: string): string => {
  const row = doc.blocks.find((candidate) => candidate.blockId === blockId);
  assert.ok(row, `fila ${blockId} ausente`);
  return row.hash;
};

test("B sustituye la sección pendiente por blockId estable y A no aparece en la vista", () => {
  const base = baseDoc();
  const baseSnapshot = structuredClone(base);
  const draft = draftSide();
  const pendingHash = hashOfRow(base, PENDING_ID);
  const outcome = deliveredDoc({
    base,
    work: null,
    draft,
    batch: [replaceBlockOp(PENDING_ID, pendingHash, AGENT_CONCLUSIONS)],
  });
  assert.deepEqual(outcome.view.text, [HEADING, SHARED_PARAGRAPH, AGENT_CONCLUSIONS].join("\n\n"));
  assert.equal(outcome.view.text.includes(HUMAN_MARKER), false);
  assert.equal(outcome.view.text.includes(HUMAN_PARAGRAPH), false);
  assert.equal(outcome.view.text.includes(SHARED_PARAGRAPH), true);
  assert.equal(outcome.view.blocks.length, 3);
  const conclusions = outcome.view.blocks[2];
  assert.ok(conclusions);
  assert.equal(conclusions.blockId, PENDING_ID);
  assert.equal(conclusions.hash !== pendingHash, true);
  assert.equal(conclusions.origin, "shared");
  assert.equal(conclusions.rev, ROW_REV);
  assert.equal(outcome.minted.length, 0);
  assert.equal(outcome.deleted.length, 0);
  assert.equal(outcome.applied, 1);
  assert.deepEqual(base, baseSnapshot);
  const draftScan = documentBlocks(DRAFT_TEXT);
  const sharedScan = documentBlocks(BASE_TEXT);
  const draftParagraph = draftScan[1];
  const sharedParagraph = sharedScan[1];
  const draftRow = draft.blocks[1];
  assert.ok(draftParagraph && sharedParagraph && draftRow);
  assert.equal(draftParagraph.line, sharedParagraph.line);
  assert.equal(draftRow.blockId !== sharedScan[1]?.content && draftRow.hash !== sharedParagraph.content, true);
  assert.equal(draftRow.hash, blockHashOf(DRAFT_TEXT, 1));
  assert.equal(draftRow.hash !== hashOfRow(base, PARAGRAPH_ID), true);
  assert.equal(draftRow.blockId !== PARAGRAPH_ID, true);
});

const blockHashOf = (text: string, index: number): string => {
  const scanned = documentBlocks(text)[index];
  assert.ok(scanned, `bloque ${index} ausente del escaneo`);
  return reconcileBlocks([], [scanned]).blocks[0]?.hash ?? "";
};

test("reemplazo de la sección pendiente por dos bloques acuña id nuevo de generación", () => {
  const base = baseDoc();
  const draft = draftSide();
  const markdown = `Conclusiones con ${AGENT_MARKER}.\n\nRiesgos vigilados.`;
  const outcome = deliveredDoc({
    base,
    work: null,
    draft,
    batch: [replaceBlockOp(PENDING_ID, hashOfRow(base, PENDING_ID), markdown)],
  });
  assert.deepEqual(
    outcome.view.text,
    [HEADING, SHARED_PARAGRAPH, `Conclusiones con ${AGENT_MARKER}.\n\nRiesgos vigilados.`].join("\n\n"),
  );
  assert.equal(outcome.view.blocks.length, 4);
  assert.equal(outcome.minted.length, 1);
  const mintedId = outcome.minted[0];
  assert.ok(mintedId);
  const kept = outcome.view.blocks[2];
  const minted = outcome.view.blocks[3];
  assert.ok(kept && minted);
  assert.equal(kept.blockId, PENDING_ID);
  assert.equal(minted.blockId, mintedId);
  assert.equal(minted.origin, "generation");
  assert.equal("rev" in minted, false);
  assert.equal(outcome.view.text.includes(AGENT_MARKER), true);
  assert.equal(outcome.view.text.includes(HUMAN_MARKER), false);
});

test("dos entregas en secuencia se proyectan sobre la vista anterior, no sobre el borrador", () => {
  const base = baseDoc();
  const draft = draftSide();
  const first = deliveredDoc({
    base,
    work: null,
    draft,
    batch: [insertAfterOp(PENDING_ID, `Apéndice con ${AGENT_MARKER}.`)],
  });
  assert.deepEqual(first.view.text, `${BASE_TEXT}\n\nApéndice con ${AGENT_MARKER}.\n`);
  assert.equal(first.view.blocks.length, 4);
  const appendix = first.view.blocks[3];
  assert.ok(appendix);
  assert.equal(appendix.origin, "generation");
  const appendixId = appendix.blockId;
  assert.equal(first.minted.length, 1);
  assert.equal(first.minted[0], appendixId);
  const firstSnapshot = structuredClone(first.view);
  const second = deliveredDoc({
    base,
    work: first.view,
    draft,
    batch: [replaceBlockOp(appendixId, appendix.hash, `Apéndice ampliado con ${AGENT_MARKER} dos.`)],
  });
  assert.deepEqual(second.view.text, `${BASE_TEXT}\n\nApéndice ampliado con ${AGENT_MARKER} dos.\n`);
  const keptAppendix = second.view.blocks[3];
  assert.ok(keptAppendix);
  assert.equal(keptAppendix.blockId, appendixId);
  assert.equal(keptAppendix.hash !== appendix.hash, true);
  assert.equal(keptAppendix.origin, "generation");
  assert.deepEqual(first.view, firstSnapshot);
  assert.equal(second.view.text.includes(HUMAN_MARKER), false);
});

test("la versión anterior ya no autoriza un segundo cambio obsoleto; la guarda fresca sí", () => {
  const base = baseDoc();
  const draft = draftSide();
  const pendingHash = hashOfRow(base, PENDING_ID);
  const first = deliveredDoc({
    base,
    work: null,
    draft,
    batch: [replaceBlockOp(PENDING_ID, pendingHash, AGENT_CONCLUSIONS)],
  });
  const staleSecond = refusedDoc({
    base,
    work: first.view,
    draft,
    batch: [replaceBlockOp(PENDING_ID, pendingHash, `Otras conclusiones con ${AGENT_MARKER}.`)],
  });
  assert.equal(staleSecond.reason, "stale_guard");
  assert.equal(staleSecond.detail.currentHash, hashOfRow(first.view, PENDING_ID));
  const freshSecond = deliveredDoc({
    base,
    work: first.view,
    draft,
    batch: [replaceBlockOp(PENDING_ID, hashOfRow(first.view, PENDING_ID), `Otras conclusiones con ${AGENT_MARKER}.`)],
  });
  assert.deepEqual(
    freshSecond.view.text,
    [HEADING, SHARED_PARAGRAPH, `Otras conclusiones con ${AGENT_MARKER}.`].join("\n\n"),
  );
  assert.equal(freshSecond.view.blocks[2]?.blockId, PENDING_ID);
});

test("lote mixto: si el humano cambió el bloque objetivo el lote completo se rechaza", () => {
  const base = baseDoc();
  const baseSnapshot = structuredClone(base);
  const draft = draftSide();
  const refusal = refusedDoc({
    base,
    work: null,
    draft,
    batch: [
      replaceBlockOp(PENDING_ID, hashOfRow(base, PENDING_ID), AGENT_CONCLUSIONS),
      replaceBlockOp(PARAGRAPH_ID, hashOfRow(base, PARAGRAPH_ID), `Resumen con ${AGENT_MARKER} invasor.`),
    ],
  });
  assert.equal(refusal.reason, "destination_changed");
  assert.equal(refusal.opIndex, 1);
  assert.equal(refusal.detail.blockId, PARAGRAPH_ID);
  const serialized = JSON.stringify(refusal);
  assert.equal(serialized.includes(HUMAN_MARKER), false);
  assert.equal(serialized.includes(AGENT_MARKER), false);
  assert.equal(serialized.includes(SHARED_PARAGRAPH), false);
  assert.deepEqual(base, baseSnapshot);
});

test("control sin edición humana: la misma entrega sí se publica", () => {
  const base = baseDoc();
  const outcome = deliveredDoc({
    base,
    work: null,
    draft: controlSide(),
    batch: [replaceBlockOp(PENDING_ID, hashOfRow(base, PENDING_ID), AGENT_CONCLUSIONS)],
  });
  assert.deepEqual(outcome.view.text, [HEADING, SHARED_PARAGRAPH, AGENT_CONCLUSIONS].join("\n\n"));
  assert.equal(outcome.view.blocks.length, 3);
});

test("dependencia de entidad privada del borrador se rechaza sin filtrar contenido", () => {
  const base = baseDoc();
  const draft = draftSide();
  const refusal = refusedDoc({
    base,
    work: null,
    draft,
    batch: [insertAfterOp(DRAFT_PARAGRAPH_ID, `Nota con ${AGENT_MARKER}.`)],
  });
  assert.equal(refusal.reason, "private_target");
  assert.equal(refusal.opIndex, 0);
  assert.equal(refusal.detail.blockId, DRAFT_PARAGRAPH_ID);
  const serialized = JSON.stringify(refusal);
  assert.equal(serialized.includes(HUMAN_MARKER), false);
  assert.equal(serialized.includes(HUMAN_PARAGRAPH), false);
});

test("borrar uno de dos bloques gemelos conserva el id del superviviente", () => {
  const TWIN = "Bloque gemelo idéntico.";
  const TWIN_A_ID = "paragraph-1-f0b1";
  const TWIN_B_ID = "paragraph-2-f0b2";
  const twinText = [HEADING, TWIN, PENDING_BLOCK, TWIN].join("\n\n");
  const twinSeeds: readonly SectionSeed[] = [
    { blockId: HEADING_ID, kind: "heading", content: HEADING },
    { blockId: TWIN_A_ID, kind: "paragraph", content: TWIN },
    { blockId: PENDING_ID, kind: "pending", content: PENDING_BLOCK },
    { blockId: TWIN_B_ID, kind: "paragraph", content: TWIN },
  ];
  const base = seededShared(twinText, twinSeeds);
  const draft = seededDraft(twinText, twinSeeds);
  const outcome = deliveredDoc({
    base,
    work: null,
    draft,
    batch: [deleteBlockOp(TWIN_A_ID, hashOfRow(base, TWIN_A_ID))],
  });
  assert.deepEqual(outcome.view.text, [HEADING, PENDING_BLOCK, TWIN].join("\n\n"));
  const survivor = outcome.view.blocks[2];
  assert.ok(survivor);
  assert.equal(survivor.blockId, TWIN_B_ID);
  assert.equal(survivor.hash, hashOfRow(base, TWIN_A_ID));
  assert.deepEqual(outcome.deleted, [TWIN_A_ID]);
  assert.equal(
    outcome.view.blocks.some((row) => row.blockId === TWIN_A_ID),
    false,
  );
  assert.equal(outcome.minted.length, 0);
});

test("identidad ambigua: ids repetidos en base, work o borrador se rechazan sin resultado parcial", () => {
  const base = baseDoc();
  const draft = draftSide();
  const baseSnapshot = structuredClone(base);
  const draftSnapshot = structuredClone(draft);
  const first = base.blocks[0];
  const pending = base.blocks[2];
  assert.ok(first && pending);
  const dupBase = refusedDoc({
    base: { ...base, blocks: [...base.blocks, { ...first, ordinal: base.blocks.length }] },
    work: null,
    draft,
    batch: [replaceBlockOp(PENDING_ID, hashOfRow(base, PENDING_ID), AGENT_CONCLUSIONS)],
  });
  assert.equal(dupBase.reason, "ambiguous_identity");
  assert.equal(dupBase.opIndex, -1);
  assert.equal(dupBase.detail.blockId, HEADING_ID);
  const dupWork = refusedDoc({
    base,
    work: { ...base, blocks: [...base.blocks, { ...pending, ordinal: base.blocks.length }] },
    draft,
    batch: [replaceBlockOp(PENDING_ID, hashOfRow(base, PENDING_ID), AGENT_CONCLUSIONS)],
  });
  assert.equal(dupWork.reason, "ambiguous_identity");
  assert.equal(dupWork.detail.blockId, PENDING_ID);
  const draftHead = draft.blocks[0];
  assert.ok(draftHead);
  const dupDraft = refusedDoc({
    base,
    work: null,
    draft: { blocks: [...draft.blocks, { ...draftHead }] },
    batch: [replaceBlockOp(PENDING_ID, hashOfRow(base, PENDING_ID), AGENT_CONCLUSIONS)],
  });
  assert.equal(dupDraft.reason, "ambiguous_identity");
  assert.equal(dupDraft.detail.blockId, HEADING_ID);
  assert.deepEqual(base, baseSnapshot);
  assert.deepEqual(draft, draftSnapshot);
});

test("el lote se deriva sobre la copia compartible: offsets y resolved del llamador se ignoran", () => {
  const base = baseDoc();
  const draft = draftSide();
  const pendingHash = hashOfRow(base, PENDING_ID);
  const bogus: DocumentOperation = {
    op: "replace_block",
    blockId: PENDING_ID,
    markdown: AGENT_CONCLUSIONS,
    ifHash: pendingHash,
    resolved: [{ at: 999999, remove: 5, text: "basura del llamador" }],
  };
  const withBogus = deliveredDoc({ base, work: null, draft, batch: [bogus] });
  const clean = deliveredDoc({
    base,
    work: null,
    draft,
    batch: [replaceBlockOp(PENDING_ID, pendingHash, AGENT_CONCLUSIONS)],
  });
  assert.deepEqual(withBogus.view, clean.view);
  assert.deepEqual(withBogus.view.text, [HEADING, SHARED_PARAGRAPH, AGENT_CONCLUSIONS].join("\n\n"));
  assert.equal(withBogus.view.text.includes("basura del llamador"), false);
});

test("guardas e identidad del lado agente: faltantes, vencidas, desconocidas y no soportadas", () => {
  const base = baseDoc();
  const draft = draftSide();
  const pendingHash = hashOfRow(base, PENDING_ID);
  const missingGuard = refusedDoc({
    base,
    work: null,
    draft,
    batch: [replaceBlockOp(PENDING_ID, undefined, AGENT_CONCLUSIONS)],
  });
  assert.equal(missingGuard.reason, "missing_guard");
  const staleGuard = refusedDoc({
    base,
    work: null,
    draft,
    batch: [replaceBlockOp(PENDING_ID, "0123456789abcdef", AGENT_CONCLUSIONS)],
  });
  assert.equal(staleGuard.reason, "stale_guard");
  assert.equal(staleGuard.detail.currentHash, pendingHash);
  const staleRev = refusedDoc({
    base,
    work: null,
    draft,
    batch: [
      {
        op: "replace_block",
        blockId: PENDING_ID,
        markdown: AGENT_CONCLUSIONS,
        ifHash: pendingHash,
        ifRev: ROW_REV - 1,
      },
    ],
  });
  assert.equal(staleRev.reason, "stale_guard");
  const freshRev = deliveredDoc({
    base,
    work: null,
    draft,
    batch: [
      {
        op: "replace_block",
        blockId: PENDING_ID,
        markdown: AGENT_CONCLUSIONS,
        ifHash: pendingHash,
        ifRev: ROW_REV,
      },
    ],
  });
  assert.deepEqual(freshRev.view.text, [HEADING, SHARED_PARAGRAPH, AGENT_CONCLUSIONS].join("\n\n"));
  const unknownTarget = refusedDoc({
    base,
    work: null,
    draft,
    batch: [replaceBlockOp(UNKNOWN_ID, pendingHash, AGENT_CONCLUSIONS)],
  });
  assert.equal(unknownTarget.reason, "unknown_block");
  const empty = refusedDoc({ base, work: null, draft, batch: [] });
  assert.equal(empty.reason, "empty_batch");
  assert.equal(empty.opIndex, -1);
  const positional = refusedDoc({
    base,
    work: null,
    draft,
    batch: [{ op: "replace_text", find: SHARED_PARAGRAPH, replace: AGENT_CONCLUSIONS }],
  });
  assert.equal(positional.reason, "unsupported_operation");
  const move = refusedDoc({
    base,
    work: null,
    draft,
    batch: [{ op: "move_block", blockId: PENDING_ID, afterBlockId: PARAGRAPH_ID, ifHash: pendingHash }],
  });
  assert.equal(move.reason, "unsupported_operation");
  const unanchored = refusedDoc({
    base,
    work: null,
    draft,
    batch: [{ op: "insert_blocks", markdown: AGENT_CONCLUSIONS }],
  });
  assert.equal(unanchored.reason, "unsupported_operation");
  const bothAnchors = refusedDoc({
    base,
    work: null,
    draft,
    batch: [
      {
        op: "insert_blocks",
        beforeBlockId: HEADING_ID,
        afterBlockId: PENDING_ID,
        markdown: AGENT_CONCLUSIONS,
      },
    ],
  });
  assert.equal(bothAnchors.reason, "unsupported_operation");
  const insertBefore = deliveredDoc({
    base,
    work: null,
    draft,
    batch: [insertBeforeOp(PENDING_ID, `Nota previa con ${AGENT_MARKER}.`)],
  });
  assert.deepEqual(
    insertBefore.view.text,
    [HEADING, SHARED_PARAGRAPH, `Nota previa con ${AGENT_MARKER}.`, PENDING_BLOCK].join("\n\n"),
  );
  assert.equal(insertBefore.minted.length, 1);
});

test("estado de trabajo inconsistente con la base o con su propio texto se rechaza", () => {
  const base = baseDoc();
  const draft = draftSide();
  const tamperedText = refusedDoc({
    base,
    work: { ...base, text: `${BASE_TEXT}\n\nNota sorpresa sin fila.` },
    draft,
    batch: [replaceBlockOp(PENDING_ID, hashOfRow(base, PENDING_ID), AGENT_CONCLUSIONS)],
  });
  assert.equal(tamperedText.reason, "work_mismatch");
  const lineage = baseDoc();
  const rewritten = lineage.blocks.map((row, index) => (index === 0 ? { ...row, origin: "generation" as const } : row));
  const tamperedLineage = refusedDoc({
    base,
    work: { ...lineage, blocks: rewritten },
    draft,
    batch: [replaceBlockOp(PENDING_ID, hashOfRow(base, PENDING_ID), AGENT_CONCLUSIONS)],
  });
  assert.equal(tamperedLineage.reason, "work_mismatch");
});

const HTML_PORTADA = "<!doctype html>\n<html><body><h1>Portada</h1></body></html>";
const HTML_PORTADA_HUMANO = "<!doctype html>\n<html><body><h1>Portada editable por el humano</h1></body></html>";
const HTML_PANEL = "<!doctype html>\n<html><body><h1>Panel de métricas</h1></body></html>";
const HTML_PRIVADO = "<!doctype html>\n<html><body><h1>Pantalla privada del humano</h1></body></html>";

const htmlFrame = (id: string, html: string): SceneArtboardFrame =>
  ({
    id,
    name: `Artboard ${id}`,
    x: 0,
    y: 0,
    w: 390,
    h: 640,
    html,
    mode: "fixed",
    page: "page-1",
  }) as SceneArtboardFrame;

const nodeFrame = (id: string): SceneFrame =>
  ({
    id,
    name: `Frame ${id}`,
    x: 430,
    y: 0,
    w: 200,
    h: 200,
    nodes: [{ id: `${id}-n1`, type: "rect", x: 0, y: 0, w: 10, h: 10, fill: "#ffffff" }],
    page: "page-1",
  }) as SceneFrame;

const sharedScene = (frames: readonly SceneArtboardFrame[]): ShareableScene => {
  const scene = {
    formatVersion: 2,
    pages: [{ id: "page-1", name: "Principal" }],
    frames: [...frames],
  } as SceneV2;
  return {
    scene,
    frames: scene.frames.map((frame) => ({
      frameId: frame.id,
      htmlDigest: sceneArtboardDigest(frameHtmlOf(frame) ?? ""),
      origin: "shared",
    })),
  };
};

const baseScene = (): ShareableScene => sharedScene([htmlFrame("portada", HTML_PORTADA)]);

const draftSceneSide = (): DraftSceneSide => ({
  frames: [
    { frameId: "portada", htmlDigest: sceneArtboardDigest(HTML_PORTADA_HUMANO) },
    { frameId: PRIVATE_FRAME_ID, htmlDigest: sceneArtboardDigest(HTML_PRIVADO) },
  ],
});

const frameHtmlInView = (view: ShareableScene, frameId: string): string | null => {
  const frame = view.scene.frames.find((candidate) => candidate.id === frameId);
  return frame === undefined ? null : frameHtmlOf(frame);
};

const rowOfView = (view: ShareableScene, frameId: string) => view.frames.find((row) => row.frameId === frameId);

const STYLE_PATCH = [
  { kind: "patch", nodeId: "0/0/0", ops: [{ kind: "inline-style", name: "color", value: "#111111" }] },
] as const;

test("canvas: entregar una pantalla nueva no toma los bytes que el humano cambió", () => {
  const base = baseScene();
  const baseSnapshot = structuredClone(base);
  const draft = draftSceneSide();
  const outcome = deliveredScene({
    base,
    work: null,
    draft,
    batch: [{ op: "add_frame", frame: htmlFrame("panel-agente", HTML_PANEL) }],
  });
  assert.deepEqual(outcome.addedFrameIds, ["panel-agente"]);
  assert.deepEqual(outcome.removedFrameIds, []);
  assert.equal(frameHtmlInView(outcome.view, "portada"), HTML_PORTADA);
  assert.equal(frameHtmlInView(outcome.view, "portada") === HTML_PORTADA_HUMANO, false);
  assert.equal(frameHtmlInView(outcome.view, "panel-agente"), HTML_PANEL);
  const portada = rowOfView(outcome.view, "portada");
  const panel = rowOfView(outcome.view, "panel-agente");
  assert.ok(portada && panel);
  assert.equal(portada.htmlDigest, sceneArtboardDigest(HTML_PORTADA));
  assert.equal(portada.origin, "shared");
  assert.equal(panel.htmlDigest, sceneArtboardDigest(HTML_PANEL));
  assert.equal(panel.origin, "generation");
  assert.equal(
    outcome.view.frames.some((row) => row.frameId === PRIVATE_FRAME_ID),
    false,
  );
  assert.deepEqual(base, baseSnapshot);
});

test("canvas: actualizar la pantalla propia en una segunda entrega, con guarda de digest", () => {
  const base = baseScene();
  const draft = draftSceneSide();
  const first = deliveredScene({
    base,
    work: null,
    draft,
    batch: [{ op: "add_frame", frame: htmlFrame("panel-agente", HTML_PANEL) }],
  });
  const stale = refusedScene({
    base,
    work: first.view,
    draft,
    batch: [
      {
        op: "edit_artboard",
        frameId: "panel-agente",
        htmlDigest: sceneArtboardDigest(HTML_PORTADA),
        ops: STYLE_PATCH,
      },
    ],
  });
  assert.equal(stale.reason, "stale_guard");
  assert.equal(stale.detail.currentHtmlDigest, sceneArtboardDigest(HTML_PANEL));
  const missing = refusedScene({
    base,
    work: first.view,
    draft,
    batch: [{ op: "edit_artboard", frameId: "panel-agente", htmlDigest: "", ops: STYLE_PATCH }],
  });
  assert.equal(missing.reason, "missing_guard");
  const second = deliveredScene({
    base,
    work: first.view,
    draft,
    batch: [
      {
        op: "edit_artboard",
        frameId: "panel-agente",
        htmlDigest: sceneArtboardDigest(HTML_PANEL),
        ops: STYLE_PATCH,
      },
    ],
  });
  const panelHtml = frameHtmlInView(second.view, "panel-agente");
  const panelRow = rowOfView(second.view, "panel-agente");
  assert.ok(panelHtml && panelRow);
  assert.equal(panelHtml !== HTML_PANEL, true);
  assert.equal(panelRow.htmlDigest, sceneArtboardDigest(panelHtml));
  assert.equal(panelRow.htmlDigest !== sceneArtboardDigest(HTML_PANEL), true);
  assert.equal(panelRow.origin, "generation");
  assert.equal(frameHtmlInView(second.view, "portada"), HTML_PORTADA);
});

test("canvas: la pantalla compartida cambiada por el humano y los destinos privados se rechazan", () => {
  const base = baseScene();
  const draft = draftSceneSide();
  const first = deliveredScene({
    base,
    work: null,
    draft,
    batch: [{ op: "add_frame", frame: htmlFrame("panel-agente", HTML_PANEL) }],
  });
  const humanChanged = refusedScene({
    base,
    work: first.view,
    draft,
    batch: [
      {
        op: "edit_artboard",
        frameId: "portada",
        htmlDigest: sceneArtboardDigest(HTML_PORTADA),
        ops: STYLE_PATCH,
      },
    ],
  });
  assert.equal(humanChanged.reason, "destination_changed");
  const updateShared = refusedScene({
    base,
    work: first.view,
    draft,
    batch: [{ op: "update_frame", id: "portada", props: { name: "Otra" } }],
  });
  assert.equal(updateShared.reason, "unsupported_operation");
  const removeShared = refusedScene({
    base,
    work: first.view,
    draft,
    batch: [{ op: "remove_frame", id: "portada" }],
  });
  assert.equal(removeShared.reason, "unsupported_operation");
  const removePrivate = refusedScene({
    base,
    work: first.view,
    draft,
    batch: [{ op: "remove_frame", id: PRIVATE_FRAME_ID }],
  });
  assert.equal(removePrivate.reason, "private_target");
  const unknownFrame = refusedScene({
    base,
    work: first.view,
    draft,
    batch: [{ op: "update_frame", id: "desconocida-1", props: { name: "Otra" } }],
  });
  assert.equal(unknownFrame.reason, "unknown_frame");
  const collisionShared = refusedScene({
    base,
    work: first.view,
    draft,
    batch: [{ op: "add_frame", frame: htmlFrame("portada", HTML_PANEL) }],
  });
  assert.equal(collisionShared.reason, "id_conflict");
  const collisionPrivate = refusedScene({
    base,
    work: first.view,
    draft,
    batch: [{ op: "add_frame", frame: htmlFrame(PRIVATE_FRAME_ID, HTML_PANEL) }],
  });
  assert.equal(collisionPrivate.reason, "id_conflict");
  const nodeFrameDelivery = refusedScene({
    base,
    work: null,
    draft,
    batch: [{ op: "add_frame", frame: nodeFrame("nodos-libres") }],
  });
  assert.equal(nodeFrameDelivery.reason, "unsupported_operation");
  const canvasNode = refusedScene({
    base,
    work: null,
    draft,
    batch: [{ op: "add_canvas_node", node: { id: "n-libre", type: "rect", x: 0, y: 0, w: 5, h: 5, fill: "#ffffff" } }],
  });
  assert.equal(canvasNode.reason, "unsupported_operation");
  const mixed = refusedScene({
    base,
    work: first.view,
    draft,
    batch: [
      { op: "add_frame", frame: htmlFrame("otra-pantalla", HTML_PANEL) },
      { op: "remove_frame", id: "portada" },
    ],
  });
  assert.equal(mixed.reason, "unsupported_operation");
  assert.equal(mixed.opIndex, 1);
  assert.equal("view" in mixed, false);
});

test("canvas: identidad ambigua por ids repetidos se rechaza sin aplicar", () => {
  const base = baseScene();
  const portada = base.frames[0];
  assert.ok(portada);
  const dupBase = refusedScene({
    base: { ...base, frames: [...base.frames, { ...portada }] },
    work: null,
    draft: draftSceneSide(),
    batch: [{ op: "add_frame", frame: htmlFrame("panel-agente", HTML_PANEL) }],
  });
  assert.equal(dupBase.reason, "ambiguous_identity");
  assert.equal(dupBase.detail.frameId, "portada");
  const dupDraft = refusedScene({
    base,
    work: null,
    draft: {
      frames: [...draftSceneSide().frames, { frameId: "portada", htmlDigest: sceneArtboardDigest(HTML_PRIVADO) }],
    },
    batch: [{ op: "add_frame", frame: htmlFrame("panel-agente", HTML_PANEL) }],
  });
  assert.equal(dupDraft.reason, "ambiguous_identity");
  assert.equal(dupDraft.detail.frameId, "portada");
});

test("canvas: estado de trabajo con digest inconsistente se rechaza antes de aplicar", () => {
  const base = baseScene();
  const draft = draftSceneSide();
  const tampered = base.frames.map((row) =>
    row.frameId === "portada" ? { ...row, htmlDigest: sceneArtboardDigest(HTML_PRIVADO) } : row,
  );
  const refusal = refusedScene({
    base,
    work: { ...base, frames: tampered },
    draft,
    batch: [{ op: "add_frame", frame: htmlFrame("panel-agente", HTML_PANEL) }],
  });
  assert.equal(refusal.reason, "work_mismatch");
  assert.equal(refusal.detail.frameId, "portada");
});
