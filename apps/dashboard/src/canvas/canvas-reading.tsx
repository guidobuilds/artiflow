import { useRef } from "react";

import { TooltipProvider } from "@/components/ui/tooltip.tsx";
import type { Scene } from "@artiflow/domain/scene";

import type { CanvasFocusRoute } from "./canvas-focus.ts";
import { canvasActionsOf } from "./canvas-actions.ts";
import { canvasControlsOf, type CanvasAccess } from "./canvas-access.ts";
import { CanvasWorkspace } from "./canvas-workspace.tsx";
import { useCanvasNavigationShortcuts } from "./hooks/useCanvasNavigationShortcuts.ts";
import { canvasSceneViewOf, useCanvasView } from "./hooks/useCanvasView.ts";
import { useInteriorSession } from "./hooks/useInteriorSession.ts";
import { useSceneActions } from "./hooks/useSceneActions.ts";
import { useStageGestures } from "./hooks/useStageGestures.ts";
import { useViewport } from "./hooks/useViewport.ts";
import { interiorKeyOf } from "./interior-queue.ts";

const noSession = { current: null };

const noScene = () => {};

const noSelection = () => {};

export function ReadingCanvas({
  artifactId,
  scene,
  documentTitle,
  revisionNumber,
  revisionId,
  capabilities,
  access = "view",
  present = null,
  focus = null,
}: {
  artifactId: string;
  scene: Scene;
  documentTitle: string;
  revisionNumber: number | null;
  revisionId: string | null;
  capabilities: Parameters<typeof canvasActionsOf>[0];
  access?: Exclude<CanvasAccess, "edit">;
  present?: string | null;
  focus?: CanvasFocusRoute | null;
}) {
  const canvas = useCanvasView({ firstFrame: scene.frames[0]?.id ?? null });
  const { pages, page, frames, frame, visibleNotes } = canvasSceneViewOf(scene, canvas.activePage, canvas.activeFrame);
  const stage = useRef<HTMLDivElement>(null);
  const viewport = useViewport({ stage, frames, visibleNotes });
  const { scale, placementOf, view: stageView } = viewport;
  const controls = canvasControlsOf({ access, readOnly: true });
  const actions = canvasActionsOf(capabilities);
  const interior = useInteriorSession({
    interiorKey: interiorKeyOf(frame),
    frame,
    artboardView: { frameId: frame?.id ?? null, pageId: page?.id ?? null },
    interaction: canvas.interaction,
    writesSettled: true,
  });
  const navigation = useSceneActions({
    setActivePage: canvas.setActivePage,
    setSelected: canvas.setSelected,
    scene,
    pages,
    setActiveFrame: canvas.setActiveFrame,
    editScene: noScene,
    page,
    frame,
    selected: canvas.selected,
    readOnly: true,
    session: noSession,
    endTextEdit: noSelection,
    frames,
    activeFrame: canvas.activeFrame,
  });
  useCanvasNavigationShortcuts({ stepFrame: navigation.stepFrame, setUtility: canvas.setUtility });
  const gestures = useStageGestures({
    stage,
    scale,
    placementOf,
    view: stageView,
    layout: viewport.layout,
    visibleNotes,
    frame,
    readOnly: true,
    allowEdits: false,
    endTextEdit: noSelection,
    isSelected: (id) => canvas.selected.includes(id),
    selected: canvas.selected,
    setSelected: canvas.setSelected,
    session: noSession,
    scene,
    update: noScene,
    commitEdit: noScene,
    spaceHeld: viewport.spaceHeld,
    startPan: viewport.startPan,
    panDrag: viewport.panDrag,
    onPanMove: viewport.onPanMove,
    endPan: viewport.endPan,
    setMarquee: canvas.setMarquee,
    setArtboardSelected: canvas.setArtboardSelected,
    interaction: canvas.interaction,
    setInteraction: canvas.setInteraction,
    showFrame: navigation.showFrame,
    freezeView: viewport.freezeView,
    interior,
  });
  return (
    <TooltipProvider>
      <div className="min-w-0 flex-1">
        <CanvasWorkspace
          present={present}
          focus={focus}
          controls={controls}
          documentTitle={documentTitle}
          revisionNumber={revisionNumber}
          canShare={actions.share}
          canDelete={actions.delete}
          published
          artifactId={artifactId}
          revisionId={revisionId}
          scene={scene}
          stage={stage}
          viewport={viewport}
          view={canvas}
          navigation={navigation}
          interior={interior}
          gestures={gestures}
          editScene={noScene}
          session={noSession}
          update={noScene}
          trackTextEdit={noSelection}
          endTextEdit={noSelection}
          commitOverrides={noScene}
          publishedArtboards
        />
      </div>
    </TooltipProvider>
  );
}
