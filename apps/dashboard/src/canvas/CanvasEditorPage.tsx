import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { TextLink } from "@/components/ui/text-link.tsx";
import { TooltipProvider } from "@/components/ui/tooltip.tsx";
import { DISMISS_LEVEL } from "@/components/ui/dismiss-stack.ts";
import { useDismissLayer } from "@/components/ui/use-dismiss-layer.ts";
import DeleteModal from "../DeleteModal.tsx";
import { DesignSystemPanel } from "./design-system-panel.tsx";
import { interactionHeldOn, interactionToggle, type ArtboardInteraction } from "./artboard-interaction.ts";
import { designSystemSignatureOf } from "./artboard-preview.ts";
import ShareModal from "../ShareModal.tsx";
import { invalidateLibrary } from "../query/library.ts";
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
import { retainedWriter } from "./canvas-retention.ts";
import { canvasActionsOf } from "./canvas-actions.ts";
import { canvasControlsOf, type CanvasAccess } from "./canvas-access.ts";
import type { SceneRefetchAnswer } from "./scene-reconcile.ts";
import { resolveReconnect } from "./scene-reconnect-coordinator.ts";
import {
  getScene,
  layerRows,
  locateNode,
  scenePageContent,
  scenePageOf,
  scenePages,
  type SceneDraft,
} from "./scene-api.ts";

type RemoteDecision =
  | { readonly kind: "offline"; readonly code: string }
  | { readonly kind: "decide"; readonly draft: SceneDraft }
  | { readonly kind: "paused" }
  | { readonly kind: "readonly"; readonly code: string };

export default function CanvasEditorPage({ artifactId }: { artifactId: string }) {
  const scene = useQuery({
    queryKey: queryKeys.artifact.scene(artifactId),
    queryFn: () => getScene(artifactId),
    refetchOnReconnect: true,
    refetchOnWindowFocus: true,
  });
  const [opened, setOpened] = useState<SceneDraft | null>(() => retainedDraftOf(artifactId));
  useEffect(() => {
    if (opened !== null || scene.data?.ok !== true) return;
    setOpened(scene.data.value);
  }, [opened, scene.data]);
  const answer = useMemo<SceneRefetchAnswer>(() => {
    if (scene.data === undefined) return { kind: "pending" };
    return scene.data.ok ? { kind: "scene", draft: scene.data.value } : { kind: "failed", code: scene.data.code };
  }, [scene.data]);
  const retryRemote = useCallback(() => {
    void scene.refetch();
  }, [scene]);
  const failed = scene.data !== undefined && !scene.data.ok ? scene.data : null;
  const error =
    failed === null
      ? ""
      : failed.code === "wrong_kind"
        ? "This artifact is not a canvas, so it has no canvas editor."
        : failed.code === "forbidden"
          ? "Read-only: this canvas is not available for editing."
          : "Could not load this canvas.";
  return (
    <TooltipProvider>
      <div className="min-w-0 flex-1">
        {opened !== null ? (
          <CanvasEditor key={artifactId} access="edit" initial={opened} answer={answer} retryRemote={retryRemote} />
        ) : (
          <section className="p-7" aria-busy={failed === null}>
            <TextLink href="/library">Back to library</TextLink>
            <p role={error ? "alert" : "status"} className="mt-6">
              {error || "Loading canvas…"}
            </p>
            {error ? (
              <button type="button" className="canvas-topbar-share" onClick={retryRemote}>
                Retry
              </button>
            ) : null}
            {error ? <TextLink href={`/artifact/${encodeURIComponent(artifactId)}`}>Open viewer</TextLink> : null}
          </section>
        )}
      </div>
    </TooltipProvider>
  );
}

const retainedDraftOf = (artifactId: string): SceneDraft | null => {
  const writer = retainedWriter(artifactId);
  if (writer === null) return null;
  return {
    artifactId,
    seq: writer.state.seq,
    publishedSeq: writer.state.publishedSeq,
    revisionId: writer.state.revisionId,
    scene: writer.state.scene,
  };
};

function CanvasEditor({
  access,
  initial,
  answer,
  retryRemote,
}: {
  access: CanvasAccess;
  initial: SceneDraft;
  answer: SceneRefetchAnswer;
  retryRemote: () => void;
}) {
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
  const revisionNumber =
    detail.data?.ok && detail.data.value.revision !== null ? detail.data.value.revision.revisionNumber : null;
  const documentTitle = (detail.data?.ok ? detail.data.value.title : null) ?? "Untitled design";
  const capabilities = detail.data?.ok === true ? (detail.data.value.capabilities ?? null) : null;
  const actions = canvasActionsOf(capabilities);
  const stage = useRef<HTMLDivElement>(null);

  const scene = state.scene;
  const systemSignature = useMemo(() => designSystemSignatureOf(scene.system), [scene.system]);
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
  const writesSettled =
    !writes.holdsEdits && writes.status !== "saving" && writes.status !== "conflict" && writes.status !== "error";
  const interior = useInteriorSession({
    interiorKey,
    frame,
    artboardView,
    interaction,
    writesSettled,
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
  const controls = canvasControlsOf({ access, readOnly });
  const selectedNode: SceneNode | null =
    selected.length === 1 ? (locateNode(scene, selected[0] ?? "")?.node ?? null) : null;
  const busy = state.status === "saving" || state.status === "restoring";
  const isSelected = (id: string) => selected.includes(id);

  const update = useCallback((next: Scene) => {
    session.current?.change(next);
  }, []);

  const { commitEdit, editScene, commitOverrides, endTextEdit, trackTextEdit, undo, redo, forgetHistory } =
    useSceneHistory({ session, scene, readOnly: controls.editLocked, selectedNode, update });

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
    readOnly: controls.editLocked,
    session,
    endTextEdit,
    frames,
    activeFrame,
  });
  useCanvasShortcuts({
    selected,
    readOnly: controls.editLocked,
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
    readOnly: controls.editLocked,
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
  const [remote, setRemote] = useState<RemoteDecision | null>(null);
  const remoteRef = useRef<RemoteDecision | null>(null);
  const notice = useCallback((next: RemoteDecision | null) => {
    remoteRef.current = next;
    setRemote(next);
  }, []);
  const adoptRemote = useCallback(
    (document: SceneDraft) => {
      const controller = session.current;
      if (controller === null) return;
      controller.replace(document);
      writes.reset();
      setActiveFrame(document.scene.frames[0]?.id ?? null);
      setSelected([]);
      notice(null);
      forgetHistory();
    },
    [forgetHistory, notice, session, writes],
  );
  const discardToServer = useCallback(
    async (confirmText: string | null) => {
      const controller = session.current;
      if (controller === null || busy) return;
      if (confirmText !== null && !window.confirm(confirmText)) return;
      if (!controller.beginReload()) return;
      const result = await getScene(initial.artifactId);
      if (session.current !== controller) return;
      if (!result.ok) {
        notice(
          result.code === "forbidden"
            ? { kind: "readonly", code: result.code }
            : { kind: "offline", code: result.code },
        );
        if (result.code === "forbidden") controller.withdraw(result.code);
        else controller.reject(result.code);
        return;
      }
      adoptRemote(result.value);
    },
    [adoptRemote, busy, initial.artifactId, notice, session],
  );
  const reload = async () => {
    const controller = session.current;
    if (controller === null || busy) return;
    const pending = controller.state.dirty || writes.holdsEdits;
    await discardToServer(pending ? "Load the server version and discard the changes kept in this tab?" : null);
  };
  const loadFromServer = () => {
    void discardToServer("Load the server version and discard the changes kept in this tab?");
  };
  const keepLocal = () => {
    const current = remoteRef.current;
    if (current !== null && current.kind === "decide") notice({ kind: "paused" });
  };
  const retry = () => {
    if (remoteRef.current !== null && remoteRef.current.kind === "offline") {
      retryRemote();
      return;
    }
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
  const reconcileRun = useRef(0);
  const settleReconnect = useRef<(next: SceneRefetchAnswer) => void>(() => {});
  settleReconnect.current = (next) => {
    const controller = session.current;
    if (controller === null) return;
    const run = reconcileRun.current + 1;
    reconcileRun.current = run;
    void resolveReconnect({
      channels: {
        scene: controller,
        interiorPending: () => writes.holdsEdits,
        interiorResolve: writes.resolvePending,
      },
      answer: next,
    }).then((decision) => {
      if (run !== reconcileRun.current || session.current !== controller) return;
      if (decision.kind === "resume") {
        controller.resumeWriting();
        writes.resume();
        notice(null);
        return;
      }
      if (decision.kind === "adopt") {
        adoptRemote(decision.draft);
        return;
      }
      controller.suspend();
      writes.pause();
      if (decision.kind === "decide") notice({ kind: "decide", draft: decision.draft });
      else if (decision.kind === "offline") notice({ kind: "offline", code: decision.code });
      else {
        controller.withdraw(decision.code);
        notice({ kind: "readonly", code: decision.code });
      }
    });
  };
  useEffect(() => {
    settleReconnect.current(answer);
  }, [answer]);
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
    readOnly: controls.editLocked,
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
    controls,
  });
  return (
    <section aria-labelledby="editor-title" className="document-editor canvas-editor">
      <TopBar
        controls={controls}
        documentTitle={documentTitle}
        revisionNumber={revisionNumber}
        canShare={actions.share}
        canDelete={actions.delete}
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
                : writes.status === "error" || writes.holdsEdits
                  ? "Not saved"
                  : "Saved",
          state:
            writes.status === "saving"
              ? "saving"
              : writes.status === "conflict"
                ? "conflict"
                : writes.status === "error" || writes.holdsEdits
                  ? "error"
                  : "saved",
          code: writes.code,
          notice: writes.notice,
          paused: writes.paused,
          retry,
        }}
        remote={
          remote === null
            ? null
            : {
                kind: remote.kind,
                code: remote.kind === "offline" || remote.kind === "readonly" ? remote.code : null,
                interiorPending: writes.holdsEdits,
                retryRemote,
                keep: keepLocal,
                load: loadFromServer,
              }
        }
      />
      <div className="canvas-workspace">
        <div className="canvas-stage-wrap" ref={stage}>
          <CanvasStage
            controls={controls}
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
            readOnly={controls.editLocked}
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
            systemSignature={systemSignature}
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
            controls={controls}
            pages={pages}
            currentId={page?.id ?? null}
            readOnly={controls.editLocked}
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
                  controls={controls}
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
            controls={controls}
            readOnly={controls.editLocked}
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
            controls={controls}
            open={utility}
            onOpen={setUtility}
            guidesKind={scene.guides?.kind ?? null}
            guidesVisible={guidesVisible}
            readOnly={controls.editLocked}
            onChooseGuides={chooseGuides}
            onToggleGuides={() => setGuidesVisible((visible) => !visible)}
            system={
              <DesignSystemPanel
                scene={scene}
                frame={frame}
                disabled={controls.editLocked || !controls.designSystemEdit}
                onChange={commitOverrides}
              />
            }
          />
        </div>
        <CanvasInspector
          controls={controls}
          inspectorShown={inspectorShown}
          selectedNode={selectedNode}
          readOnly={controls.editLocked}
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
