import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";

import type { InteriorEdits } from "../hooks/useInteriorEdits.ts";
import type { StageGestures } from "../hooks/useStageGestures.ts";
import type { InteriorSession } from "../hooks/useInteriorSession.ts";
import { interiorElementHasTextOf, interiorOverlayOf, interiorSnapshotNodeAt } from "../interior-selection.ts";
import {
  frameArtboardModeOf,
  frameNodesOf,
  type Scene,
  type SceneCanvasNode,
  type SceneFrame,
  type SceneNode,
  type SurfaceLayout,
  type SurfacePlacement,
} from "@artiflow/domain/scene";
import type { ArtifactControls, ControlState } from "@artiflow/domain/artifact-controls";
import type { Point } from "../hooks/useViewport.ts";
import { useInteriorCommentShortcut } from "../hooks/useInteriorCommentShortcut.ts";
import { usePointerHold } from "../hooks/usePointerHold.ts";
import { ArtboardCard } from "../artboard-frame.tsx";
import { artboardPreviewKeyOf } from "../artboard-preview.ts";
import { frameIsInteractive, type ArtboardInteraction } from "../artboard-interaction.ts";
import { SelectionOverlay, TextEditOverlay } from "./SelectionOverlay.tsx";
import { InteriorCommentLayer, type InteriorCommentRequest } from "../interior-comments.tsx";
import { interiorCommentPickingOf, interiorSnapshotMissingOf } from "../interior-comments.ts";
import { FrameScenePins } from "../scene-frame-pins.tsx";
import { SceneCommentChrome } from "../scene-comment-chrome.tsx";
import { useScenePins } from "../scene-comments.tsx";
import { ArtboardHeader } from "./ArtboardHeader.tsx";
import { ElementBar } from "./ElementBar.tsx";
import { frameCarriesInlineArtboard, frameIsLocked, guideLines } from "../scene-api.ts";
import { ARTBOARD_LOCKED_REASON } from "../canvas-lock.ts";
import {
  CANVAS_COMMENT_DRAFT_REASON,
  CANVAS_NOTHING_TO_SHOW_REASON,
  frameDoubleClickStartsTextEditOf,
  type CanvasControls,
} from "../canvas-access.ts";
import { CREATE_TOOLS, type CanvasTool } from "../canvas-tools.ts";
import { STROKE_COLOR, STROKE_WIDTH, strokePathData } from "../pencil.ts";
import { AgentCursor, AgentReservations, type CanvasAgentView } from "./AgentReservations.tsx";

const noop = (): void => {};

export function CanvasEmptyState({ readOnly, onAddArtboard }: { readOnly: boolean; onAddArtboard: () => void }) {
  return (
    <div className="canvas-empty">
      {readOnly ? (
        <>
          <h2 className="canvas-empty-title">Nothing here yet</h2>
          <p className="canvas-empty-text">It shows up here as soon as someone adds it.</p>
        </>
      ) : (
        <>
          <button type="button" className="canvas-empty-title canvas-empty-action" onClick={onAddArtboard}>
            Draw an artboard to start
          </button>
          <p className="canvas-empty-text">Or ask your agent to make it.</p>
        </>
      )}
    </div>
  );
}

export function CanvasStage({
  stageRef,
  controls,
  hasSurface,
  tool = "select",
  onTool = noop,
  view,
  scale,
  guidesVisible,
  scene,
  layout,
  frames,
  placementOf,
  frame,
  artboardSelected,
  interaction,
  readOnly,
  writeReason,
  onPresent,
  toggleInteraction,
  selectArtboard,
  topControls,
  nodeMarkup,
  artifactId,
  visibleNotes,
  interior,
  gestures,
  edits,
  systemSignature,
  suppressedReload,
  savedVersion,
  reloadVersion,
  publishedArtboards = false,
  publishedRevision = null,
  liveShareable = false,
  liveFrameDigests,
  agent = null,
  onPreviewStatusChange,
}: {
  stageRef?: React.RefObject<HTMLDivElement | null>;
  controls: CanvasControls;
  topControls: ArtifactControls;
  hasSurface: boolean;
  tool?: CanvasTool;
  onTool?: (tool: CanvasTool) => void;
  view: { x: number; y: number };
  scale: number;
  guidesVisible: boolean;
  scene: Scene;
  layout: SurfaceLayout;
  frames: SceneFrame[];
  placementOf: (id: string) => SurfacePlacement;
  frame: SceneFrame | null;
  artboardSelected: string | null;
  interaction: ArtboardInteraction | null;
  readOnly: boolean;
  writeReason?: string | null;
  onPresent: (frameId: string) => void;
  toggleInteraction: (frameId: string) => void;
  selectArtboard: (id: string) => void;
  nodeMarkup: (node: SceneNode, active: boolean, offset?: Point) => React.JSX.Element;
  artifactId: string;
  visibleNotes: SceneCanvasNode[];
  interior: InteriorSession;
  gestures: StageGestures;
  edits?: InteriorEdits;
  systemSignature: string;
  suppressedReload?: (frame: SceneFrame) => boolean;
  savedVersion?: (frameId: string) => string | null;
  reloadVersion?: (frameId: string) => string | null;
  publishedArtboards?: boolean;
  publishedRevision?: string | null;
  liveShareable?: boolean;
  liveFrameDigests?: Readonly<Record<string, string | null>>;
  agent?: CanvasAgentView | null;
  onPreviewStatusChange?: (
    frameId: string,
    status: "loading" | "ready" | "unavailable",
    key: string | null,
    html: string | null,
  ) => void;
}) {
  const editSource: Partial<InteriorEdits> = edits ?? {};
  const {
    textGeometry = null,
    textOutline = null,
    interiorGeometry = null,
    interiorUnit = 1,
    interiorSelectedBox = null,
    interiorFocusBox = null,
    textEditingHere = false,
    interiorParent = null,
    selectInteriorParent = noop,
    applyInteriorInsert = noop,
    applyInteriorStructure = noop,
  } = editSource;
  const readOnlyOverlay = edits === undefined;
  const readSelectedBox =
    interior.interiorSelection !== null &&
    interior.interiorSelection !== undefined &&
    interior.interiorSelection.frameId === interior.artboardFrame?.id
      ? interior.interiorSelection
      : null;
  const readHoverBox =
    interior.interiorHover !== null &&
    interior.interiorHover !== undefined &&
    interior.interiorHover.frameId === interior.artboardFrame?.id
      ? interior.interiorHover
      : null;
  const readFocusBox = readSelectedBox ?? readHoverBox;
  const readGeometry =
    interior.interiorEditing === true && readFocusBox !== null && interior.artboardFrame !== null
      ? interiorOverlayOf({
          box: readFocusBox.hit.box,
          placement: placementOf(interior.artboardFrame.id),
          scale,
        })
      : null;
  const overlaySelectedBox = readOnlyOverlay ? readSelectedBox : interiorSelectedBox;
  const overlayFocusBox = readOnlyOverlay ? readFocusBox : interiorFocusBox;
  const overlayGeometry = readOnlyOverlay ? readGeometry : interiorGeometry;
  const {
    startStageGesture,
    onStagePointerMove,
    onStagePointerUp,
    onStagePointerCancel,
    startFrameDrag,
    startTextEditAt,
    onFramePointerMove,
    onFramePointerUp,
    onFramePointerCancel,
    clearInteriorHover,
    applyTextFormat,
    stopTextEdit,
    claimTool,
    strokePreview,
  } = gestures;
  const {
    artboardFrame,
    interiorText,
    interiorChannel,
    pendingTextStopFrames,
    onInteriorReply,
    interiorMoveOffset,
    interiorInsertPending,
    interiorSnapshot,
    beginTextEdit,
  } = interior;
  const selectionFrameId = overlaySelectedBox?.frameId ?? artboardFrame?.id ?? null;
  const selectionLocked =
    selectionFrameId !== null && frames.some((entry) => entry.id === selectionFrameId && frameIsLocked(entry));
  const held = usePointerHold();
  const scenePins = useScenePins();
  const commentSerial = useRef(0);
  const [commentRequest, setCommentRequest] = useState<InteriorCommentRequest | null>(null);
  const canCreateComments = scenePins?.permission.create === true;
  const commentPicking = interiorCommentPickingOf({
    selecting: scenePins?.selecting === true,
    canComment: canCreateComments,
  });
  const sceneDraftOpen = scenePins?.draft != null;
  const interiorComposing = scenePins?.interiorComposing === true;
  const commentDraftOpen = sceneDraftOpen || interiorComposing;
  const draftBlocked = (control: ControlState): ControlState =>
    commentDraftOpen && control.kind === "enabled" ? { kind: "blocked", reason: CANVAS_COMMENT_DRAFT_REASON } : control;
  const pickEpoch = scenePins?.pickEpoch ?? 0;
  const canRequestInteriorComment = canCreateComments && !commentDraftOpen;
  const endCommentPicking = () => scenePins?.setSelecting(false);
  const commentBox = interiorSelectedBox === null ? null : interiorSelectedBox.hit.box;
  const requestCommentAt = (point: Point) => {
    const target = interior.artboardFrame;
    if (!canRequestInteriorComment || target === null) return;
    commentSerial.current += 1;
    setCommentRequest({
      serial: commentSerial.current,
      point,
      frameId: target.id,
      pickEpoch,
      mode: "pick",
    });
  };
  const requestComment = () => {
    const target = interior.artboardFrame;
    if (!canRequestInteriorComment || commentBox === null || target === null) return;
    commentSerial.current += 1;
    setCommentRequest({
      serial: commentSerial.current,
      point: { x: commentBox.x + commentBox.width / 2, y: commentBox.y + commentBox.height / 2 },
      frameId: target.id,
      pickEpoch,
      mode: "shortcut",
    });
  };
  useInteriorCommentShortcut({
    enabled: canRequestInteriorComment && commentBox !== null && !textEditingHere,
    onComment: requestComment,
  });
  const selectingWas = useRef(false);
  const activeArtboardId = interior.artboardFrame?.id ?? null;
  useEffect(() => {
    const selectingNow = scenePins?.selecting === true;
    if (selectingWas.current && !selectingNow) setCommentRequest(null);
    selectingWas.current = selectingNow;
  }, [scenePins?.selecting]);
  useEffect(() => {
    setCommentRequest(null);
  }, [activeArtboardId]);
  useEffect(() => {
    if (interiorComposing) setCommentRequest(null);
  }, [interiorComposing]);
  useEffect(() => {
    interior.expireInteriorPick();
  }, [interior.expireInteriorPick, pickEpoch]);
  const [readyFrames, setReadyFrames] = useState<Readonly<Record<string, string>>>({});
  const setFrameReady = useCallback((frameId: string, ready: boolean, key: string | null) => {
    setReadyFrames((current) => {
      const next = ready && key !== null ? key : null;
      if ((current[frameId] ?? null) === next) return current;
      if (next === null) {
        const copy = { ...current };
        delete copy[frameId];
        return copy;
      }
      return { ...current, [frameId]: next };
    });
  }, []);
  const previewKeyOf = useCallback(
    (entry: SceneFrame) =>
      artboardPreviewKeyOf(artifactId, entry, systemSignature, publishedArtboards ? publishedRevision : null),
    [artifactId, publishedArtboards, publishedRevision, systemSignature],
  );
  const target = interior.artboardFrame;
  const targetPreviewKey = target === null ? null : previewKeyOf(target);
  useEffect(() => {
    if (target === null || artboardSelected !== target.id || targetPreviewKey === null) return;
    if (readyFrames[target.id] !== targetPreviewKey) return;
    if (
      !interiorSnapshotMissingOf({
        frameId: target.id,
        snapshotFrame: interior.interiorSnapshotFrame,
        snapshot: interior.interiorSnapshot,
        sourceKey: targetPreviewKey,
        snapshotSource: interior.interiorSnapshotSource,
      })
    )
      return;
    interior.requestInteriorSnapshot();
  }, [
    artboardSelected,
    interior.interiorSnapshot,
    interior.interiorSnapshotFrame,
    interior.interiorSnapshotSource,
    interior.requestInteriorSnapshot,
    previewKeyOf,
    readyFrames,
    target,
    targetPreviewKey,
  ]);
  useLayoutEffect(() => claimTool(tool), [claimTool, tool]);
  const baseAgent =
    agent === null
      ? null
      : { ...agent, reservations: agent.reservations.filter((entry) => entry.announcement === undefined) };
  const announcementReservations =
    agent === null ? [] : agent.reservations.filter((entry) => entry.announcement !== undefined);
  const announcementAgent =
    agent === null || announcementReservations.length === 0
      ? null
      : { ...agent, reservations: announcementReservations };
  return (
    <div
      ref={stageRef}
      className="canvas-stage"
      tabIndex={-1}
      data-tool={tool}
      onPointerDownCapture={(event) => {
        const editing = document.activeElement;
        if (!(editing instanceof HTMLTextAreaElement) || !editing.classList.contains("canvas-note-input")) return;
        if (event.target instanceof Node && editing.contains(event.target)) return;
        editing.blur();
      }}
      onPointerDown={startStageGesture}
      onPointerMove={onStagePointerMove}
      onPointerUp={onStagePointerUp}
      onPointerCancel={onStagePointerCancel}
    >
      {hasSurface ? (
        <div
          className="canvas-surface"
          data-following={agent?.moving === true ? "true" : undefined}
          style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${scale})` }}
        >
          {baseAgent === null || baseAgent.reservations.length === 0 ? null : (
            <AgentReservations
              agent={baseAgent}
              origin={layout.origin}
              scale={scale}
              creating={CREATE_TOOLS.includes(tool)}
            />
          )}
          {guidesVisible && scene.guides !== undefined ? (
            <div
              aria-hidden="true"
              className="canvas-guides"
              data-guides-kind={scene.guides.kind}
              style={{ width: layout.width, height: layout.height }}
            >
              {guideLines(scene.guides, { w: layout.width, h: layout.height }).map((line, index) => (
                <span key={index} style={{ left: line.x, top: line.y, width: line.w, height: line.h }} />
              ))}
            </div>
          ) : null}
          {frames.map((entry) => {
            const at = placementOf(entry.id);
            const active = entry.id === frame?.id;
            const announcement = agent?.reservations.find(
              (reservation) => reservation.frameId === entry.id && reservation.announcement !== undefined,
            )?.announcement;
            return (
              <div
                key={entry.id}
                className={`canvas-frame${active ? " canvas-frame-active" : ""}${announcement === undefined ? "" : " canvas-frame-agent"}`}
                data-frame-id={entry.id}
                data-agent-announcement={announcement}
                data-agent-blink={announcement === undefined ? undefined : "true"}
                data-artboard-selected={artboardSelected === entry.id ? "true" : undefined}
                style={
                  {
                    left: at.x,
                    top: at.y,
                    width: entry.w,
                    height: entry.h,
                    "--canvas-interior-inverse": String(scale > 0 && Number.isFinite(scale) ? 1 / scale : 1),
                  } as CSSProperties
                }
                onPointerDown={(event) => startFrameDrag(event, entry, commentDraftOpen)}
                onDoubleClick={
                  !commentDraftOpen && frameDoubleClickStartsTextEditOf(tool, readOnly)
                    ? (event) => startTextEditAt(event, entry)
                    : undefined
                }
                onPointerMove={onFramePointerMove}
                onPointerUp={onFramePointerUp}
                onPointerCancel={onFramePointerCancel}
                onPointerLeave={() => {
                  if (entry.id === artboardFrame?.id) clearInteriorHover();
                }}
              >
                {frameCarriesInlineArtboard(entry) ? (
                  <ArtboardHeader
                    name={entry.name}
                    width={entry.w}
                    scale={scale}
                    selected={artboardSelected === entry.id}
                    locked={frameIsLocked(entry)}
                    live={frameIsInteractive(interaction, entry.id)}
                    ready={readyFrames[entry.id] === previewKeyOf(entry)}
                    interact={draftBlocked(topControls.interact)}
                    play={
                      frameArtboardModeOf(entry) === null
                        ? { kind: "blocked", reason: CANVAS_NOTHING_TO_SHOW_REASON }
                        : draftBlocked(topControls.play)
                    }
                    selectBlockedReason={commentDraftOpen ? CANVAS_COMMENT_DRAFT_REASON : undefined}
                    onSelect={() => {
                      if (!commentDraftOpen) selectArtboard(entry.id);
                    }}
                    onInteract={() => {
                      if (!commentDraftOpen) toggleInteraction(entry.id);
                    }}
                    onPresent={() => {
                      if (!commentDraftOpen) onPresent(entry.id);
                    }}
                  />
                ) : frameIsLocked(entry) ? (
                  <span className="canvas-frame-lock">Locked</span>
                ) : null}
                {!frameCarriesInlineArtboard(entry) ? (
                  frameNodesOf(entry).map((node) => nodeMarkup(node, active))
                ) : (
                  <ArtboardCard
                    designId={artifactId}
                    frame={entry}
                    systemSignature={systemSignature}
                    interactive={frameIsInteractive(interaction, entry.id)}
                    textEditing={interiorText !== null && interiorText.frameId === entry.id}
                    held={held}
                    interiorChannel={entry.id === artboardFrame?.id ? interiorChannel : undefined}
                    retainedChannel={pendingTextStopFrames.includes(entry.id) ? interiorChannel : undefined}
                    interiorPicking={entry.id === artboardFrame?.id && commentPicking}
                    onInteriorReply={onInteriorReply}
                    suppressed={suppressedReload?.(entry) ?? false}
                    savedVersion={savedVersion?.(entry.id) ?? null}
                    reloadVersion={reloadVersion?.(entry.id) ?? null}
                    published={publishedArtboards}
                    publishedRevision={publishedRevision}
                    replaceWhileLoading
                    verifyPreview={liveShareable}
                    liveDigest={liveShareable ? (liveFrameDigests?.[entry.id] ?? null) : null}
                    focusOnLive={interaction !== null && interaction.frameId === entry.id}
                    onReadyChange={(ready, key) => setFrameReady(entry.id, ready, key)}
                    onPreviewStatusChange={(status, key, html) => onPreviewStatusChange?.(entry.id, status, key, html)}
                  />
                )}
                <FrameScenePins frame={entry} />
              </div>
            );
          })}
          {textGeometry === null || textOutline === null || interiorText === null || !controls.textBar ? null : (
            <TextEditOverlay
              frameId={artboardFrame?.id}
              edit={interiorText}
              geometry={textGeometry}
              outline={textOutline}
              onFormat={applyTextFormat}
              onStop={stopTextEdit}
            />
          )}
          {announcementAgent === null ? null : (
            <AgentReservations
              agent={announcementAgent}
              origin={layout.origin}
              scale={scale}
              creating={CREATE_TOOLS.includes(tool)}
            />
          )}
          {visibleNotes.map((node) => nodeMarkup(node, true, layout.origin))}
          {agent === null ? null : <AgentCursor agent={agent} origin={layout.origin} scale={scale} />}
          {artboardFrame === null ? null : (
            <InteriorCommentLayer
              frameId={artboardFrame.id}
              frameW={artboardFrame.w}
              frameH={artboardFrame.h}
              placement={placementOf(artboardFrame.id)}
              scale={scale}
              snapshot={interior.interiorSnapshotFrame === artboardFrame.id ? interiorSnapshot : null}
              picking={commentPicking}
              request={commentRequest}
              onDone={endCommentPicking}
              onPickPoint={requestCommentAt}
            />
          )}
          {overlayGeometry === null ? null : (
            <SelectionOverlay
              controls={controls}
              frameId={artboardFrame?.id}
              geometry={overlayGeometry}
              inverse={1 / interiorUnit}
              selectedBox={overlaySelectedBox}
              focusBox={overlayFocusBox}
              moveOffset={interiorMoveOffset}
              showHandles={overlaySelectedBox !== null && !textEditingHere && !selectionLocked}
            >
              {overlaySelectedBox === null || textEditingHere || !controls.elementBar ? null : (
                <ElementBar
                  controls={controls}
                  tag={overlaySelectedBox.hit.tag}
                  left={overlayGeometry.quickBar.left}
                  top={overlayGeometry.quickBar.top}
                  anchor={overlayGeometry.quickBar.anchor}
                  inverse={1 / interiorUnit}
                  busy={interiorInsertPending}
                  writeReason={frameIsLocked(artboardFrame) ? ARTBOARD_LOCKED_REASON : (writeReason ?? null)}
                  canSelectParent={interiorParent !== null}
                  canEditText={interiorElementHasTextOf(
                    interiorSnapshotNodeAt(interiorSnapshot, overlaySelectedBox.hit.id),
                  )}
                  onSelectParent={selectInteriorParent}
                  onEditText={() => beginTextEdit(overlaySelectedBox.hit)}
                  onInsert={applyInteriorInsert}
                  onStructure={applyInteriorStructure}
                />
              )}
            </SelectionOverlay>
          )}
        </div>
      ) : (
        <CanvasEmptyState readOnly={readOnly} onAddArtboard={() => onTool("artboard")} />
      )}
      {gestures.artboardBox === null ? null : (
        <div
          aria-hidden="true"
          className="canvas-artboard-draft"
          data-testid="canvas-artboard-draft"
          style={{
            left: gestures.artboardBox.x,
            top: gestures.artboardBox.y,
            width: gestures.artboardBox.w,
            height: gestures.artboardBox.h,
          }}
        />
      )}
      {strokePreview === null || strokePreview.length < 2 ? null : (
        <svg aria-hidden="true" className="canvas-stroke-preview" data-testid="canvas-stroke-preview">
          <path
            d={strokePathData(strokePreview)}
            fill="none"
            stroke={STROKE_COLOR}
            strokeWidth={STROKE_WIDTH * (scale === 0 ? 1 : scale)}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      )}
      <SceneCommentChrome />
    </div>
  );
}
