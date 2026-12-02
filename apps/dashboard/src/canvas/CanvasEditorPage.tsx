import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { TextLink } from "@/components/ui/text-link.tsx";
import { TooltipProvider } from "@/components/ui/tooltip.tsx";
import { DISMISS_LEVEL } from "@/components/ui/dismiss-stack.ts";
import { useDismissLayer } from "@/components/ui/use-dismiss-layer.ts";
import DeleteModal from "../DeleteModal.tsx";
import { DesignSystemPanel } from "./design-system-panel.tsx";
import { interactionHeldOn, interactionToggle, type ArtboardInteraction } from "./artboard-interaction.ts";
import ShareModal from "../ShareModal.tsx";
import { invalidateLibrary, libraryOwnedQuery } from "../query/library.ts";
import { frameHtmlOf, frameNodesOf, type Scene, type SceneFrame, type SceneNode } from "@artiflow/domain/scene";
import { artboardHtmlDigestOf } from "./interior-queue.ts";
import { fetchArtboardPick } from "./artboard-source.ts";
import { LayersPanel } from "./chrome/LayersPanel.tsx";
import { CanvasStage } from "./stage/CanvasStage.tsx";
import { CanvasInspector } from "./inspector/CanvasInspector.tsx";
import { PagesPanel } from "./chrome/PagesPanel.tsx";
import { ToolPill } from "./chrome/ToolPill.tsx";
import type { SelectionBox } from "./stage/canvas-model.ts";
import { useCanvasShortcuts } from "./hooks/useCanvasShortcuts.ts";
import { useSceneSession } from "./hooks/useSceneSession.ts";
import { useNodeRenderers } from "./stage/useNodeRenderers.tsx";
import { useSceneActions } from "./hooks/useSceneActions.ts";
import { useInteriorEdits } from "./hooks/useInteriorEdits.ts";
import { useStageGestures } from "./hooks/useStageGestures.ts";
import { useInteriorSession } from "./hooks/useInteriorSession.ts";
import { useInteriorWrites } from "./hooks/useInteriorWrites.ts";
import { useSceneHistory } from "./hooks/useSceneHistory.ts";
import { useViewport } from "./hooks/useViewport.ts";
import { TopBar } from "./chrome/TopBar.tsx";
import { ZoomControl } from "./chrome/ZoomControl.tsx";
import { InteractBanner } from "./stage/InteractBanner.tsx";
import { UtilityDock, type CanvasUtility } from "./chrome/UtilityDock.tsx";
import { getArtifactDetail } from "../editor-api.ts";
import { queryKeys } from "../query/keys.ts";
import {
  getScene,
  layerRows,
  locateNode,
  scenePageContent,
  scenePageOf,
  scenePages,
  type SceneDraft,
} from "./scene-api.ts";

export default function CanvasEditorPage({ artifactId }: { artifactId: string }) {
  const scene = useQuery({ queryKey: queryKeys.artifact.scene(artifactId), queryFn: () => getScene(artifactId) });
  const draft = scene.data?.ok ? scene.data.value : null;
  const error =
    scene.data && !scene.data.ok
      ? scene.data.code === "wrong_kind"
        ? "This artifact is not a canvas, so it has no canvas editor."
        : scene.data.code === "forbidden"
          ? "Read-only: this canvas is not available for editing."
          : "Could not load this canvas."
      : "";
  return (
    <TooltipProvider>
      <div className="min-w-0 flex-1">
        {draft ? (
          <CanvasEditor key={artifactId} initial={draft} />
        ) : (
          <section className="p-7" aria-busy={!error}>
            <TextLink href="/library">Back to library</TextLink>
            <p role={error ? "alert" : "status"} className="mt-6">
              {error || "Loading canvas…"}
            </p>
            {error ? <TextLink href={`/artifact/${encodeURIComponent(artifactId)}`}>Open viewer</TextLink> : null}
          </section>
        )}
      </div>
    </TooltipProvider>
  );
}

function CanvasEditor({ initial }: { initial: SceneDraft }) {
  const { session, state } = useSceneSession({ initial });
  const [selected, setSelected] = useState<string[]>([]);
  const [marquee, setMarquee] = useState<SelectionBox | null>(null);
  const [activeFrame, setActiveFrame] = useState<string | null>(initial.scene.frames[0]?.id ?? null);
  const [artboardSelected, setArtboardSelected] = useState<string | null>(null);
  const [inspectorClosedFor, setInspectorClosedFor] = useState<string | null>(null);
  const [interaction, setInteraction] = useState<ArtboardInteraction | null>(null);
  const [guidesVisible, setGuidesVisible] = useState(false);
  const [activePage, setActivePage] = useState<string | null>(null);
  const [utility, setUtility] = useState<CanvasUtility | null>(null);
  const [panel, setPanel] = useState<"share" | "delete" | null>(null);
  const client = useQueryClient();
  const detail = useQuery({
    queryKey: queryKeys.artifact.detail(initial.artifactId),
    queryFn: () => getArtifactDetail(initial.artifactId),
  });
  const library = useQuery({ ...libraryOwnedQuery, refetchInterval: false });
  const revisionNumber =
    detail.data?.ok && detail.data.value.revision !== null ? detail.data.value.revision.revisionNumber : null;
  const documentTitle = (detail.data?.ok ? detail.data.value.title : null) ?? "Untitled design";
  const owned = library.data?.ok === true && library.data.value.some((entry) => entry.id === initial.artifactId);
  const stage = useRef<HTMLDivElement>(null);

  const scene = state.scene;
  const pages = scenePages(scene);
  const page = scenePageOf(scene, activePage);
  const pageContent = scenePageContent(scene, page?.id);
  const frames = pages.length === 0 ? scene.frames : pageContent.frames;
  const looseNodes = scene.nodes ?? [];
  const visibleNotes = pages.length === 0 ? looseNodes : pageContent.notes;
  const frame: SceneFrame | null = frames.find((entry) => entry.id === activeFrame) ?? frames[0] ?? null;
  const artboardView = { frameId: frame?.id ?? null, pageId: page?.id ?? null };
  const interactiveArtboard =
    interaction === null ? null : (frames.find((entry) => entry.id === interaction.frameId) ?? null);
  useEffect(() => {
    setInteraction((current) => interactionHeldOn(current, artboardView));
  }, [artboardView.frameId, artboardView.pageId]);
  const artboardHtml = frame === null ? null : frameHtmlOf(frame);
  const interiorKey =
    frame === null || artboardHtml === null
      ? null
      : `${frame.id}:${artboardHtmlDigestOf(frame) ?? artboardHtml.length}`;
  const writes = useInteriorWrites({ artifactId: initial.artifactId, frame, session });
  const bindPick = writes.bindPick;
  useEffect(() => {
    if (frame === null || frameHtmlOf(frame) === null) return;
    const frameId = frame.id;
    let active = true;
    void fetchArtboardPick(initial.artifactId, frameId).then((pick) => {
      if (active) bindPick(frameId, pick?.htmlSha256 ?? null);
    });
    return () => {
      active = false;
    };
  }, [bindPick, frame, initial.artifactId, state.seq]);
  const interior = useInteriorSession({
    interiorKey,
    frame,
    artboardView,
    interaction,
    onInteriorOp: writes.enqueue,
  });
  const {
    interiorSnapshot,
    interiorSnapshotRef,
    interiorSelection,
    setInteriorSelection,
    interiorText,
    interiorView,
    interiorStructureRef,
    interiorMoveRefusal,
    setInteriorMoveRefusal,
    artboardFrame,
    requestInteriorSnapshot,
    requestInteriorMove,
    stopInteriorText,
    clearInteriorSelection,
  } = interior;
  const {
    viewport,
    fitted,
    setFitted,
    layout,
    hasSurface,
    scale,
    view,
    placementOf,
    zoomAt,
    startPan,
    onPanMove,
    endPan,
    panDrag,
    spaceHeld,
    freezeView,
  } = useViewport({ stage, frames, visibleNotes });
  const readOnly =
    state.status === "readonly" ||
    state.status === "conflict" ||
    state.status === "restoring" ||
    state.code === "reload_required";
  const selectedNode: SceneNode | null =
    selected.length === 1 ? (locateNode(scene, selected[0] ?? "")?.node ?? null) : null;
  const busy = state.status === "saving" || state.status === "restoring";
  const isSelected = (id: string) => selected.includes(id);

  const update = useCallback((next: Scene) => {
    session.current?.change(next);
  }, []);

  const { commitEdit, editScene, commitOverrides, endTextEdit, trackTextEdit, undo, redo, forgetHistory } =
    useSceneHistory({ session, scene, readOnly, selectedNode, update });

  const {
    showPage,
    createPage,
    renamePage,
    movePage,
    dropPage,
    pageRemoveBlocked,
    assignSelectionToPage,
    toggleFrameLock,
    chooseGuides,
    toggle,
    add,
    removeSelected,
    bringSelectedToFront,
    sendSelectedToBack,
    showFrame,
    stepFrame,
  } = useSceneActions({
    setActivePage,
    setSelected,
    scene,
    pages,
    setActiveFrame,
    editScene,
    page,
    frame,
    selected,
    readOnly,
    session,
    endTextEdit,
    frames,
    activeFrame,
  });
  useCanvasShortcuts({
    selected,
    readOnly,
    scene,
    session,
    interiorSelection,
    interiorSnapshotRef,
    interiorStructureRef,
    stepFrame,
    editScene,
    endTextEdit,
    redo,
    undo,
    requestInteriorMove,
    requestInteriorSnapshot,
    setInteriorMoveRefusal,
    setSelected,
    setUtility,
  });

  const clearSelection = useCallback(() => {
    endTextEdit();
    marqueeStart.current = null;
    marqueeDragged.current = false;
    setMarquee(null);
    setSelected([]);
    setArtboardSelected(null);
  }, [endTextEdit]);
  useDismissLayer(interiorText !== null, stopInteriorText, DISMISS_LEVEL.textEdit);
  useDismissLayer(interaction !== null, () => setInteraction(null), DISMISS_LEVEL.interaction);
  useDismissLayer(
    interiorSelection !== null,
    () => {
      clearInteriorSelection();
      setArtboardSelected(null);
    },
    DISMISS_LEVEL.selection,
  );
  useDismissLayer(
    selected.length > 0 || marquee !== null || (artboardSelected !== null && interiorSelection === null),
    clearSelection,
    DISMISS_LEVEL.selection,
  );

  const gestures = useStageGestures({
    stage,
    scale,
    placementOf,
    view,
    layout,
    visibleNotes,
    frame,
    readOnly,
    endTextEdit,
    isSelected,
    selected,
    setSelected,
    session,
    scene,
    update,
    commitEdit,
    spaceHeld,
    startPan,
    panDrag,
    onPanMove,
    endPan,
    setMarquee,
    setArtboardSelected,
    interaction,
    setInteraction,
    showFrame,
    freezeView,
    interior,
  });
  const { marqueeStart, marqueeDragged } = gestures;
  const reload = async () => {
    const controller = session.current;
    if (controller === null || busy) return;
    if (controller.state.dirty && !window.confirm("Reload from server and discard your unsaved local edits?")) return;
    if (!controller.beginReload()) return;
    const result = await getScene(initial.artifactId);
    if (session.current !== controller) return;
    if (!result.ok) {
      controller.reject(result.code);
      return;
    }
    controller.replace(result.value);
    writes.reset();
    setActiveFrame(result.value.scene.frames[0]?.id ?? null);
    setSelected([]);
    forgetHistory();
  };
  const retry = () => {
    if (writes.status === "error" || writes.status === "conflict") {
      void writes.retry();
      return;
    }
    if (session.current?.state.status === "stale") {
      void reload();
      return;
    }
    if (session.current?.state.publish === "failed") {
      session.current.retryPublish();
      return;
    }
    session.current?.retry();
  };
  const zoomLevel = Math.round(scale * 100);
  const layerRowList = frame === null ? [] : layerRows({ nodes: frameNodesOf(frame) });
  const looseRowList = layerRows({ nodes: visibleNotes });
  const pageHome = pages[0]?.id;
  const pageItemCount = (id: string): number =>
    scene.frames.filter((entry) => (entry.page ?? pageHome) === id).length +
    (scene.nodes ?? []).filter((entry) => (entry.page ?? pageHome) === id).length;
  const viewerHref = `/artifact/${encodeURIComponent(initial.artifactId)}`;
  const edits = useInteriorEdits({
    initial,
    documentTitle,
    placementOf,
    scale,
    readOnly,
    interior,
  });
  const { interiorSelectedBox, interiorAppearanceNode } = edits;
  const inspectorTarget =
    selectedNode?.type === "text"
      ? `text:${selectedNode.id}`
      : interiorSelectedBox !== null && interiorAppearanceNode !== null
        ? `element:${interiorSelectedBox.frameId}:${interiorSelectedBox.hit.id}`
        : artboardFrame !== null && artboardSelected === artboardFrame.id
          ? `artboard:${artboardFrame.id}`
          : null;
  if (inspectorClosedFor !== null && inspectorTarget !== inspectorClosedFor) setInspectorClosedFor(null);
  const inspectorShown = inspectorTarget !== null && inspectorTarget !== inspectorClosedFor;
  const closeInspector = () => setInspectorClosedFor(inspectorTarget);
  const toggleInteraction = (frameId: string) => {
    if (interaction !== null && interaction.frameId === frameId) {
      setInteraction(null);
      return;
    }
    showFrame(frameId);
    setInteraction((current) => interactionToggle(current, { frameId, pageId: artboardView.pageId }));
  };
  const interiorLayersShown = interiorKey !== null && interiorSnapshot !== null;
  const viewerPath = `/artifact/${encodeURIComponent(initial.artifactId)}`;

  const { layerRow, nodeMarkup } = useNodeRenderers({
    scene,
    isSelected,
    toggle,
    setSelected,
    selectedNode,
    gestures,
  });
  return (
    <section aria-labelledby="editor-title" className="document-editor canvas-editor">
      <TopBar
        documentTitle={documentTitle}
        revisionNumber={revisionNumber}
        owned={owned}
        viewerHref={viewerHref}
        busy={busy}
        state={state}
        published={detail.data !== undefined}
        setPanel={setPanel}
        reload={reload}
        retry={retry}
        interior={{
          label:
            writes.status === "saving"
              ? "Saving"
              : writes.status === "conflict"
                ? "Conflict"
                : writes.status === "error"
                  ? "Not saved"
                  : "Saved",
          state:
            writes.status === "saving"
              ? "saving"
              : writes.status === "conflict"
                ? "conflict"
                : writes.status === "error"
                  ? "error"
                  : "saved",
          code: writes.code,
          notice: writes.notice,
          retry,
        }}
      />
      <div className="canvas-workspace">
        <div className="canvas-stage-wrap" ref={stage}>
          <CanvasStage
            hasSurface={hasSurface}
            view={view}
            scale={scale}
            guidesVisible={guidesVisible}
            scene={scene}
            layout={layout}
            frames={frames}
            placementOf={placementOf}
            frame={frame}
            artboardSelected={artboardSelected}
            interaction={interaction}
            readOnly={readOnly}
            page={page}
            pages={pages}
            viewerPath={viewerPath}
            toggleInteraction={toggleInteraction}
            editScene={editScene}
            showFrame={showFrame}
            setArtboardSelected={setArtboardSelected}
            setInspectorClosedFor={setInspectorClosedFor}
            nodeMarkup={nodeMarkup}
            initial={initial}
            state={state}
            visibleNotes={visibleNotes}
            interior={interior}
            gestures={gestures}
            edits={edits}
            suppressedReload={writes.suppressed}
          />
          {marquee === null ? null : (
            <div
              aria-hidden="true"
              className="canvas-marquee"
              style={{ left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h }}
            />
          )}
          <PagesPanel
            pages={pages}
            currentId={page?.id ?? null}
            readOnly={readOnly}
            itemCount={pageItemCount}
            removeBlocked={pageRemoveBlocked}
            onShow={showPage}
            onCreate={createPage}
            onRename={renamePage}
            onMove={movePage}
            onRemove={dropPage}
            layers={
              layerRowList.length === 0 && looseRowList.length === 0 && interiorLayersShown === false ? null : (
                <LayersPanel
                  layerRowList={layerRowList}
                  looseRowList={looseRowList}
                  layerRow={layerRow}
                  interiorMoveRefusal={interiorMoveRefusal}
                  interiorLayersShown={interiorLayersShown}
                  interiorKey={interiorKey}
                  interiorSnapshot={interiorSnapshot}
                  interiorSelection={interiorSelection}
                  interiorView={interiorView}
                  requestInteriorMove={requestInteriorMove}
                  setInteriorMoveRefusal={setInteriorMoveRefusal}
                  setInteriorSelection={setInteriorSelection}
                />
              )
            }
          />
          {interactiveArtboard === null ? null : (
            <InteractBanner
              name={interactiveArtboard.name}
              frameId={interactiveArtboard.id}
              setInteraction={setInteraction}
            />
          )}
          <ToolPill
            readOnly={readOnly}
            hasFrame={frame !== null}
            selected={selected}
            add={add}
            bringSelectedToFront={bringSelectedToFront}
            sendSelectedToBack={sendSelectedToBack}
            removeSelected={removeSelected}
          />
          <ZoomControl
            zoomLevel={zoomLevel}
            fitted={fitted}
            viewport={viewport}
            zoomAt={zoomAt}
            setFitted={setFitted}
          />
          <UtilityDock
            open={utility}
            onOpen={setUtility}
            guidesKind={scene.guides?.kind ?? null}
            guidesVisible={guidesVisible}
            readOnly={readOnly}
            onChooseGuides={chooseGuides}
            onToggleGuides={() => setGuidesVisible((visible) => !visible)}
            system={<DesignSystemPanel scene={scene} frame={frame} disabled={readOnly} onChange={commitOverrides} />}
          />
        </div>
        <CanvasInspector
          inspectorShown={inspectorShown}
          selectedNode={selectedNode}
          readOnly={readOnly}
          trackTextEdit={trackTextEdit}
          update={update}
          session={session}
          scene={scene}
          endTextEdit={endTextEdit}
          removeSelected={removeSelected}
          closeInspector={closeInspector}
          page={page}
          pages={pages}
          toggleFrameLock={toggleFrameLock}
          assignSelectionToPage={assignSelectionToPage}
          interior={interior}
          edits={edits}
        />
      </div>
      {panel === "share" ? (
        <ShareModal artifactId={initial.artifactId} title={documentTitle} onClose={() => setPanel(null)} />
      ) : null}
      {panel === "delete" ? (
        <DeleteModal
          artifact={{ id: initial.artifactId, title: documentTitle, kind: "canvas" }}
          onDeleted={() => {
            void invalidateLibrary(client);
            window.location.assign("/library");
          }}
          onClose={() => setPanel(null)}
        />
      ) : null}
    </section>
  );
}
