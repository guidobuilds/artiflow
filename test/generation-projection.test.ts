import assert from "node:assert/strict";
import { test } from "node:test";

import {
  projectSceneGeneration,
  type DraftSceneSide,
  type GenerationProjectionRefusal,
  type ShareableScene,
} from "@artiflow/domain/generation-projection";
import { frameHtmlOf, type SceneArtboardFrame, type SceneFrame, type SceneV2 } from "@artiflow/domain/scene";
import { sceneArtboardDigest } from "@artiflow/domain/scene-artboard";

const PRIVATE_FRAME_ID = "borrador-privado-9";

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
