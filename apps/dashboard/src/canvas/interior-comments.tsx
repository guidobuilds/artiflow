import { useEffect, useRef, useState } from "react";

import type { InteriorPointAnchor } from "@artiflow/domain/comment-anchors";
import type { InteriorSnapshot } from "@artiflow/domain/interior-protocol";

import { CommentField } from "@/components/comments/comment-field.tsx";
import { useScenePins } from "./scene-comments.tsx";
import {
  INTERIOR_COMMENT_CHANGED,
  INTERIOR_COMMENT_UNAVAILABLE,
  commentDockAtOf,
  interiorCommentAnchorAtOf,
  interiorCommentPinAtOf,
} from "./interior-comments.ts";

export type InteriorCommentRequest = {
  readonly serial: number;
  readonly point: { readonly x: number; readonly y: number };
};

type LayerProps = {
  readonly artifactId: string;
  readonly revisionId: string;
  readonly frameId: string;
  readonly frameW: number;
  readonly frameH: number;
  readonly placement: { readonly x: number; readonly y: number };
  readonly scale: number;
  readonly snapshot: InteriorSnapshot | null;
  readonly savedDigest: string | null;
  readonly readOnly: boolean;
  readonly picking: boolean;
  readonly request: InteriorCommentRequest | null;
  readonly onRequestSnapshot: () => void;
  readonly onDone: () => void;
  readonly onPickPoint: (point: { readonly x: number; readonly y: number }) => void;
};

export function InteriorCommentLayer({
  frameId,
  frameW,
  frameH,
  placement,
  scale,
  snapshot,
  picking,
  request,
  onRequestSnapshot,
  onDone,
  onPickPoint,
}: LayerProps) {
  const pins = useScenePins();
  const canComment = pins?.permission.reply === true;
  const canCreate = pins?.permission.create === true;
  const [draft, setDraft] = useState<InteriorPointAnchor | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const handledRequest = useRef(0);
  const dock = useRef<HTMLDivElement>(null);
  const unit = scale > 0 && Number.isFinite(scale) ? scale : 1;
  const inverse = 1 / unit;
  const draftAt = draft === null ? null : interiorCommentPinAtOf(snapshot, draft);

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
  }, [canCreate, frameId, request, snapshot]);
  useEffect(() => {
    if (!canComment || snapshot !== null) return;
    onRequestSnapshot();
  }, [canComment, onRequestSnapshot, snapshot]);

  if (pins === null) return null;
  if (!canComment) return null;

  const pick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!picking) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (!(rect.width > 0) || !(rect.height > 0)) return;
    setNotice(null);
    onPickPoint({
      x: (event.clientX - rect.left) * (frameW / rect.width),
      y: (event.clientY - rect.top) * (frameH / rect.height),
    });
  };
  const dockAt = (at: { x: number; y: number } | null): { x: number; y: number } | null =>
    at === null ? null : commentDockAtOf({ at, frameW, frameH, inverse });
  const dockStyle = (at: { x: number; y: number }): React.CSSProperties =>
    ({
      left: at.x,
      top: at.y,
      "--canvas-comment-max-h": `${Math.max(frameH * unit - 2 * 8, 120)}px`,
    }) as React.CSSProperties;
  const draftPosition = dockAt(draftAt);
  const framePins = pins.interiorFrameId === frameId ? pins.interiorPins : [];

  return (
    <div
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
        } as React.CSSProperties
      }
    >
      {picking ? (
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
      {draft === null || draftPosition === null ? null : (
        <div
          ref={dock}
          className="canvas-comment-dock comment-new-box"
          style={dockStyle(draftPosition)}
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
            }}
          />
        </div>
      )}
      {notice !== null && draft === null ? (
        <p className="canvas-comment-notice" role="status">
          {notice}
        </p>
      ) : null}
    </div>
  );
}
