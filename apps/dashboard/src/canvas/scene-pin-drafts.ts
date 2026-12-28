import type { ArtboardPointAnchor } from "@artiflow/domain/comment-anchors";
import { frameHtmlOf, frameNodesOf, type SceneFrame } from "@artiflow/domain/scene";
import {
  sceneNodeAnchorAt,
  sceneThreadPlacement,
  type ScenePinFrameIdentity,
} from "@artiflow/domain/scene-thread-placement";

import { canvasCommentPickAllowedOf } from "./interior-comments.ts";
import type { ScenePinContextValue, ScenePinDraft } from "./scene-comments.tsx";
import type { ScenePinFrameEvent } from "./scene-pin-bridge.ts";

export function artboardDraftAnchor(
  frameId: string,
  identity: ScenePinFrameIdentity,
  selection: Extract<ScenePinFrameEvent, { type: "select" }>,
): ArtboardPointAnchor {
  const shared = {
    kind: "artboard-point" as const,
    boardId: frameId,
    selector: selection.selector,
    textHint: selection.textHint,
    x: selection.x,
    y: selection.y,
    viewportWidth: selection.viewportWidth,
  };
  return identity.kind === "inline"
    ? { ...shared, htmlDigest: identity.htmlDigest }
    : { ...shared, revisionId: identity.revisionId };
}

export function sceneFrameDraftAt({
  pins,
  frame,
  point,
}: {
  pins: Pick<ScenePinContextValue, "kind" | "permission" | "selecting" | "draft" | "interiorComposing">;
  frame: SceneFrame;
  point: { readonly x: number; readonly y: number };
}): ScenePinDraft | null {
  if (frameHtmlOf(frame) !== null) return null;
  if (pins.kind === "canvas") {
    const allowed = canvasCommentPickAllowedOf({
      selecting: pins.selecting,
      canComment: pins.permission.create,
      sceneDraft: pins.draft !== null,
      interiorComposing: pins.interiorComposing,
    });
    if (!allowed) return null;
  } else if (!pins.selecting || !pins.permission.create) return null;
  const anchor = sceneNodeAnchorAt(
    pins.kind === "deck" ? "slide-point" : "board-point",
    frame.id,
    frameNodesOf(frame),
    point,
  );
  if (anchor === null) return null;
  const placed = sceneThreadPlacement({ frames: [frame] }, [{ id: "draft", anchor }]).pins[0];
  return {
    frameId: frame.id,
    left: placed?.left ?? point.x,
    top: placed?.top ?? point.y,
    label: pins.kind === "deck" ? "Slide" : "Canvas",
    anchor,
  };
}
