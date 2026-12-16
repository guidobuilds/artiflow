import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";

import type { InteriorPointAnchor } from "@artiflow/domain/comment-anchors";
import type { InteriorSnapshot } from "@artiflow/domain/interior-protocol";

import { CommentField } from "@/components/comments/comment-field.tsx";
import { useScenePins } from "./scene-comments.tsx";
import {
  INTERIOR_COMMENT_CHANGED,
  INTERIOR_COMMENT_UNAVAILABLE,
  canvasCommentBoxPlacement,
  interiorCommentAnchorAtOf,
  interiorCommentPinAtOf,
} from "./interior-comments.ts";

export type InteriorCommentRequest = {
  readonly serial: number;
  readonly point: { readonly x: number; readonly y: number };
  readonly frameId?: string;
  readonly pickEpoch?: number;
  readonly mode?: "pick" | "shortcut";
};

type LayerProps = {
  readonly frameId: string;
  readonly frameW: number;
  readonly frameH: number;
  readonly placement: { readonly x: number; readonly y: number };
  readonly scale: number;
  readonly snapshot: InteriorSnapshot | null;
  readonly picking: boolean;
  readonly request: InteriorCommentRequest | null;
  readonly onDone: () => void;
  readonly onPickPoint: (point: { readonly x: number; readonly y: number }) => void;
};

const COMMENT_BOX_WIDTH = 270;

export function InteriorCommentLayer({
  frameId,
  frameW,
  frameH,
  placement,
  scale,
  snapshot,
  picking,
  request,
  onDone,
  onPickPoint,
}: LayerProps) {
  const pins = useScenePins();
  const canCreate = pins?.permission.create === true;
  const setInteriorComposing = pins?.setInteriorComposing;
  const layoutKey = pins?.layoutKey ?? null;
  const sceneDraftOpen = pins?.draft != null;
  const interiorComposing = pins?.interiorComposing === true;
  const [draft, setDraft] = useState<InteriorPointAnchor | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [portal, setPortal] = useState<HTMLElement | null>(null);
  const [dockStyle, setDockStyle] = useState<CSSProperties | null>(null);
  const handledRequest = useRef(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const dock = useRef<HTMLDivElement>(null);
  const unit = scale > 0 && Number.isFinite(scale) ? scale : 1;
  const inverse = 1 / unit;
  const draftAt = draft === null ? null : interiorCommentPinAtOf(snapshot, draft);

  useEffect(() => {
    setPortal(rootRef.current?.closest<HTMLElement>(".canvas-stage") ?? null);
  }, []);
  useEffect(() => {
    if (setInteriorComposing === undefined) return;
    setInteriorComposing(draft !== null);
    return () => setInteriorComposing(false);
  }, [draft, setInteriorComposing]);

  const pickingBefore = useRef(picking);
  useEffect(() => {
    const ended = pickingBefore.current && !picking;
    pickingBefore.current = picking;
    if (!ended) return;
    setNotice(null);
    setDraft(null);
  }, [picking]);
  useEffect(() => {
    setDraft(null);
    setNotice(null);
  }, [frameId]);
  useEffect(() => {
    if (request === null || request.serial <= handledRequest.current) return;
    if (request.frameId !== undefined && request.frameId !== frameId) {
      handledRequest.current = request.serial;
      return;
    }
    if (request.pickEpoch !== undefined && request.pickEpoch !== (pins?.pickEpoch ?? 0)) {
      handledRequest.current = request.serial;
      return;
    }
    if (request.mode === "pick" && !picking) {
      handledRequest.current = request.serial;
      return;
    }
    if (draft !== null || sceneDraftOpen || interiorComposing) {
      handledRequest.current = request.serial;
      return;
    }
    if (!canCreate) return;
    if (snapshot === null) return;
    handledRequest.current = request.serial;
    const anchor = interiorCommentAnchorAtOf({ snapshot, frameId, point: request.point });
    if (anchor === null) {
      setNotice(INTERIOR_COMMENT_UNAVAILABLE);
      return;
    }
    setNotice(null);
    setDraft(anchor);
  }, [canCreate, draft, frameId, interiorComposing, picking, pins?.pickEpoch, request, sceneDraftOpen, snapshot]);

  useLayoutEffect(() => {
    if (portal === null || draft === null || draftAt === null) {
      setDockStyle(null);
      return;
    }
    const layer = rootRef.current;
    if (layer === null || !(frameW > 0) || !(frameH > 0)) {
      setDockStyle(null);
      return;
    }
    const place = () => {
      const stageRect = portal.getBoundingClientRect();
      const layerRect = layer.getBoundingClientRect();
      if (!(layerRect.width > 0) || !(layerRect.height > 0)) {
        setDockStyle(null);
        return;
      }
      const box = dock.current;
      const height = box?.offsetHeight ?? 0;
      const anchorX = layerRect.left - stageRect.left + draftAt.x * (layerRect.width / frameW);
      const anchorY = layerRect.top - stageRect.top + draftAt.y * (layerRect.height / frameH);
      const placed = canvasCommentBoxPlacement({
        anchorX,
        anchorY,
        stageWidth: stageRect.width,
        stageHeight: stageRect.height,
        width: COMMENT_BOX_WIDTH,
        height,
      });
      setDockStyle({
        position: "absolute",
        left: placed.left,
        top: placed.top,
        width: COMMENT_BOX_WIDTH,
        zIndex: 11,
      });
    };
    place();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(place) : null;
    observer?.observe(portal);
    if (dock.current !== null) observer?.observe(dock.current);
    window.addEventListener("resize", place);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [
    draft,
    draftAt?.x,
    draftAt?.y,
    frameH,
    frameId,
    frameW,
    layoutKey,
    placement.x,
    placement.y,
    portal,
    scale,
    setDockStyle,
  ]);

  if (pins === null) return null;

  const pick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!picking || draft !== null || sceneDraftOpen || interiorComposing) return;
    if (pins === null) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (!(rect.width > 0) || !(rect.height > 0)) return;
    setNotice(null);
    onPickPoint({
      x: (event.clientX - rect.left) * (frameW / rect.width),
      y: (event.clientY - rect.top) * (frameH / rect.height),
    });
  };
  const framePins = pins.interiorFrameId === frameId ? pins.interiorPins : [];
  const composing = draft !== null && draftAt !== null && portal !== null;

  return (
    <>
      <div
        ref={rootRef}
        className="canvas-comments"
        data-interior-frame={frameId}
        data-commenting={picking ? "true" : undefined}
        style={
          {
            left: placement.x,
            top: placement.y,
            width: frameW,
            height: frameH,
            "--canvas-interior-inverse": String(inverse),
          } as CSSProperties
        }
      >
        {picking && canCreate ? (
          <div
            className="canvas-comments-catcher"
            role="button"
            tabIndex={0}
            aria-label="Pick the element under the cursor to comment on it"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={pick}
          />
        ) : null}
        {framePins.map((pin) => (
          <div key={pin.id} className="canvas-comment-anchor" style={{ left: pin.left, top: pin.top }}>
            <button
              type="button"
              className="canvas-comment-pin"
              data-changed={pin.changed ? "true" : undefined}
              data-active={pins.openId === pin.id ? "true" : undefined}
              data-thread-id={pin.id}
              aria-label={`Comment ${pin.number}${pin.changed ? `, ${INTERIOR_COMMENT_CHANGED}` : ""}`}
              title={pin.changed ? `${INTERIOR_COMMENT_CHANGED} · Comment ${pin.number}` : `Comment ${pin.number}`}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation();
                setNotice(null);
                pins.openThread(pin.id);
              }}
            >
              {pin.changed ? "!" : pin.number}
            </button>
          </div>
        ))}
        {notice !== null && draft === null ? (
          <p className="canvas-comment-notice" role="status">
            {notice}
          </p>
        ) : null}
      </div>
      {composing
        ? createPortal(
            <div
              ref={dock}
              className="canvas-comment-dock comment-new-box"
              style={dockStyle ?? undefined}
              onPointerDown={(event) => event.stopPropagation()}
            >
              <CommentField
                key={`draft:${draft.nodeId}:${draft.point.x}:${draft.point.y}`}
                mode="new"
                bare
                autoFocus
                onSubmit={async (text) => {
                  const failure = await pins.createThread(draft, text);
                  if (failure === null) {
                    setDraft(null);
                    onDone();
                  }
                  return failure;
                }}
                onCancel={() => {
                  setNotice(null);
                  setDraft(null);
                  pins.cancelDraft();
                }}
              />
            </div>,
            portal,
          )
        : null}
    </>
  );
}
