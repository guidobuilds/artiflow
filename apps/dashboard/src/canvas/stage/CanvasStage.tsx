import { useLayoutEffect, useRef, useState } from "react";

import type { InteriorEdits } from "../hooks/useInteriorEdits.ts";
import type { StageGestures } from "../hooks/useStageGestures.ts";
import type { InteriorSession } from "../hooks/useInteriorSession.ts";
import { interiorElementHasTextOf, interiorSnapshotNodeAt } from "../interior-selection.ts";
import {
  frameNodesOf,
  type Scene,
  type SceneCanvasNode,
  type SceneFrame,
  type SceneNode,
  type ScenePage,
  type SurfaceLayout,
  type SurfacePlacement,
} from "@artiflow/domain/scene";
import type { Point } from "../hooks/useViewport.ts";
import { useInteriorCommentShortcut } from "../hooks/useInteriorCommentShortcut.ts";
import { useArtifactComments } from "@/components/comments/use-artifact-comments.ts";
import { usePointerHold } from "../hooks/usePointerHold.ts";
import { ArtboardCard } from "../artboard-frame.tsx";
import { frameIsInteractive, type ArtboardInteraction } from "../artboard-interaction.ts";
import { SelectionOverlay, TextEditOverlay } from "./SelectionOverlay.tsx";
import { InteriorCommentLayer, type InteriorCommentRequest } from "../interior-comments.tsx";
import { interiorCommentPickingOf } from "../interior-comments.ts";
import { FrameScenePins, SceneCommentChrome, useScenePins } from "../scene-comments.tsx";
import { ArtboardHeader } from "./ArtboardHeader.tsx";
import { ElementBar } from "./ElementBar.tsx";
import {
  assignFramePage,
  frameCarriesInlineArtboard,
  frameIsLocked,
  guideLines,
  setFrameLocked,
} from "../scene-api.ts";
import type { CanvasControls } from "../canvas-access.ts";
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
  page,
  pages,
  onFocus,
  onPresent,
  toggleInteraction,
  editScene,
  showFrame,
  setArtboardSelected,
  setInspectorClosedFor,
  nodeMarkup,
  artifactId,
  revisionId,
  visibleNotes,
  interior,
  gestures,
  edits,
  systemSignature,
  suppressedReload,
  publishedArtboards = false,
  publishedRevision = null,
  agent = null,
}: {
  stageRef?: React.RefObject<HTMLDivElement | null>;
  controls: CanvasControls;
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
  page: ScenePage | null;
  pages: ScenePage[];
  onFocus: (frameId: string) => void;
  onPresent: (frameId: string) => void;
  toggleInteraction: (frameId: string) => void;
  editScene: (next: Scene) => void;
  showFrame: (id: string) => void;
  setArtboardSelected: React.Dispatch<React.SetStateAction<string | null>>;
  setInspectorClosedFor: React.Dispatch<React.SetStateAction<string | null>>;
  nodeMarkup: (node: SceneNode, active: boolean, offset?: Point) => React.JSX.Element;
  artifactId: string;
  revisionId: string;
  visibleNotes: SceneCanvasNode[];
  interior: InteriorSession;
  gestures: StageGestures;
  edits?: InteriorEdits;
  systemSignature: string;
  suppressedReload?: (frame: SceneFrame) => boolean;
  publishedArtboards?: boolean;
  publishedRevision?: string | null;
  agent?: CanvasAgentView | null;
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
    onInteriorReply,
    interiorMoveOffset,
    interiorInsertPending,
    interiorSnapshot,
    beginTextEdit,
  } = interior;
  const held = usePointerHold();
  const comments = useArtifactComments({ artifactId, revisionId, commentLocked: readOnly });
  const scenePins = useScenePins();
  const commentSerial = useRef(0);
  const [commentRequest, setCommentRequest] = useState<InteriorCommentRequest | null>(null);
  const commentPicking = interiorCommentPickingOf({
    selecting: scenePins?.selecting === true,
    canComment: comments.canComment,
  });
  const endCommentPicking = () => scenePins?.setSelecting(false);
  const commentBox = interiorSelectedBox === null ? null : interiorSelectedBox.hit.box;
  const requestCommentAt = (point: Point) => {
    commentSerial.current += 1;
    setCommentRequest({ serial: commentSerial.current, point });
  };
  const requestComment = () => {
    if (commentBox === null) return;
    commentSerial.current += 1;
    setCommentRequest({
      serial: commentSerial.current,
      point: { x: commentBox.x + commentBox.width / 2, y: commentBox.y + commentBox.height / 2 },
    });
  };
  useInteriorCommentShortcut({
    enabled: controls.elementBar && comments.canComment && commentBox !== null && !textEditingHere,
    onComment: requestComment,
  });
  useLayoutEffect(() => claimTool(tool), [claimTool, tool]);
  return (
    <div
      ref={stageRef}
      className="canvas-stage"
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
          {agent === null || agent.reservations.length === 0 ? null : (
            <AgentReservations
              agent={agent}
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
            return (
              <div
                key={entry.id}
                className={`canvas-frame${active ? " canvas-frame-active" : ""}`}
                data-frame-id={entry.id}
                style={{ left: at.x, top: at.y, width: entry.w, height: entry.h }}
                onPointerDown={(event) => startFrameDrag(event, entry)}
                onDoubleClick={tool === "select" ? (event) => startTextEditAt(event, entry) : undefined}
                onPointerMove={onFramePointerMove}
                onPointerUp={onFramePointerUp}
                onPointerCancel={onFramePointerCancel}
                onPointerLeave={() => {
                  if (entry.id === artboardFrame?.id) clearInteriorHover();
                }}
              >
                {frameCarriesInlineArtboard(entry) ? (
                  <ArtboardHeader
                    controls={controls}
                    name={entry.name}
                    width={entry.w}
                    scale={scale}
                    shown={artboardSelected === entry.id || frameIsInteractive(interaction, entry.id)}
                    selected={artboardSelected === entry.id}
                    locked={frameIsLocked(entry)}
                    live={frameIsInteractive(interaction, entry.id)}
                    ready
                    writeReason={writeReason ?? null}
                    pageId={entry.page ?? page?.id ?? ""}
                    pages={pages}
                    onFocus={() => onFocus(entry.id)}
                    onInteract={() => toggleInteraction(entry.id)}
                    onPresent={() => onPresent(entry.id)}
                    onToggleLock={() => editScene(setFrameLocked(scene, entry.id, !frameIsLocked(entry)))}
                    onMoveToPage={(pageId) => editScene(assignFramePage(scene, entry.id, pageId))}
                    onExport={() => {
                      showFrame(entry.id);
                      setArtboardSelected(entry.id);
                      setInspectorClosedFor(null);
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
                    interiorPicking={entry.id === artboardFrame?.id && commentPicking}
                    onInteriorReply={onInteriorReply}
                    suppressed={suppressedReload?.(entry) ?? false}
                    published={publishedArtboards}
                    publishedRevision={publishedRevision}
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
              onRequestSnapshot={interior.requestInteriorSnapshot}
              onDone={endCommentPicking}
              onPickPoint={requestCommentAt}
            />
          )}
          {interiorGeometry === null ? null : (
            <SelectionOverlay
              controls={controls}
              frameId={artboardFrame?.id}
              geometry={interiorGeometry}
              inverse={1 / interiorUnit}
              selectedBox={interiorSelectedBox}
              focusBox={interiorFocusBox}
              moveOffset={interiorMoveOffset}
              showHandles={interiorSelectedBox !== null && !textEditingHere}
            >
              {interiorSelectedBox === null || textEditingHere ? null : (
                <ElementBar
                  controls={controls}
                  tag={interiorSelectedBox.hit.tag}
                  left={interiorGeometry.quickBar.left}
                  top={interiorGeometry.quickBar.top}
                  anchor={interiorGeometry.quickBar.anchor}
                  inverse={1 / interiorUnit}
                  busy={interiorInsertPending}
                  writeReason={writeReason ?? null}
                  canSelectParent={interiorParent !== null}
                  canEditText={interiorElementHasTextOf(
                    interiorSnapshotNodeAt(interiorSnapshot, interiorSelectedBox.hit.id),
                  )}
                  onSelectParent={selectInteriorParent}
                  onEditText={() => beginTextEdit(interiorSelectedBox.hit)}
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
