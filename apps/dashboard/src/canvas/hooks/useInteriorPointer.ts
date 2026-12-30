import type { InteriorSession } from "./useInteriorSession.ts";
import { DRAG_THRESHOLD, type Drag, type FrameDrag } from "../stage/canvas-model.ts";
import type { PanDrag } from "./useViewport.ts";
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from "react";
import {
  interiorHoverDue,
  interiorPointOf,
  interiorRequestIdOf,
  type InteriorTextEdit,
} from "../interior-selection.ts";
import type { SceneFrame } from "@artiflow/domain/scene";
import type { InteriorTextFormat } from "@artiflow/domain/interior-text";
import { frameIsLocked } from "../scene-api.ts";

export function useInteriorPointer({
  drag,
  frameDrag,
  panDrag,
  spaceHeld,
  frameDragged,
  nodeDragged,
  readOnly,
  sceneWrites,
  scale,
  interior,
  lockedFrameOf,
  onLockedAttempt,
}: {
  drag: React.RefObject<Drag | null>;
  frameDrag: React.RefObject<FrameDrag | null>;
  panDrag: React.RefObject<PanDrag | null>;
  spaceHeld: React.RefObject<boolean>;
  frameDragged: React.RefObject<boolean>;
  nodeDragged: React.RefObject<boolean>;
  readOnly: boolean;
  sceneWrites: boolean;
  scale: number;
  interior: InteriorSession;
  lockedFrameOf?: (frameId: string) => boolean;
  onLockedAttempt?: () => void;
}) {
  const frameLocked = (entry: SceneFrame): boolean => frameIsLocked(entry) || lockedFrameOf?.(entry.id) === true;
  const {
    interiorHoverId,
    interiorHoverAt,
    setInteriorHover,
    artboardFrame,
    interiorEditing,
    interiorMoveDrag,
    requestInteriorHit,
    interiorPressPoint,
    interiorChannel,
    interiorSeq,
    interiorEditHit,
    interiorTextRef,
    setInteriorText,
    stopInteriorText,
    interiorSelection,
    interiorMoveDragged,
    setInteriorMoveRefusal,
    setInteriorMoveOffset,
    interiorMoveHit,
  } = interior;
  const interiorPointAt = (element: HTMLElement, entry: SceneFrame, clientX: number, clientY: number) => {
    const rect = element.getBoundingClientRect();
    return interiorPointOf(
      { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
      { clientX, clientY },
      { w: entry.w, h: entry.h },
    );
  };
  const clearInteriorHover = () => {
    interiorHoverId.current = null;
    interiorHoverAt.current = null;
    setInteriorHover(null);
  };
  const hoverInterior = (event: ReactPointerEvent<HTMLDivElement>) => {
    const target = artboardFrame;
    if (!interiorEditing || target === null) return;
    if (drag.current !== null || frameDrag.current !== null || panDrag.current !== null || spaceHeld.current) return;
    if (interiorMoveDrag.current !== null) return;
    const point = interiorPointAt(event.currentTarget, target, event.clientX, event.clientY);
    if (point === null) {
      clearInteriorHover();
      return;
    }
    const now = Date.now();
    if (!interiorHoverDue(interiorHoverAt.current, now)) return;
    interiorHoverAt.current = now;
    const requestId = requestInteriorHit("hover", point);
    if (requestId !== null) interiorHoverId.current = requestId;
  };
  const startInteriorPress = (event: ReactPointerEvent<HTMLDivElement>, entry: SceneFrame) => {
    interiorPressPoint.current =
      interiorEditing && entry.id === artboardFrame?.id
        ? interiorPointAt(event.currentTarget, entry, event.clientX, event.clientY)
        : null;
  };
  const selectInteriorAtPress = () => {
    const point = interiorPressPoint.current;
    const target = artboardFrame;
    interiorPressPoint.current = null;
    if (!interiorEditing || point === null || target === null) return;
    if (frameDragged.current || nodeDragged.current) return;
    requestInteriorHit("select", point);
  };
  const startTextEditAt = (event: ReactMouseEvent<HTMLDivElement>, entry: SceneFrame) => {
    if (!sceneWrites) return;
    const target = artboardFrame;
    const channel = interiorChannel.current;
    if (!interiorEditing || target === null || channel === null || entry.id !== target.id) return;
    if (frameLocked(entry)) {
      onLockedAttempt?.();
      return;
    }
    const point = interiorPointAt(event.currentTarget, entry, event.clientX, event.clientY);
    if (point === null) return;
    interiorSeq.current += 1;
    const requestId = interiorRequestIdOf("edit", interiorSeq.current);
    interiorEditHit.current = requestId;
    interior.interiorEditPoint.current = { x: point.x, y: point.y };
    channel.hitTest(requestId, point);
  };
  const applyTextFormat = (format: InteriorTextFormat) => {
    const current = interiorTextRef.current;
    const channel = interiorChannel.current;
    if (current === null || channel === null) return;
    const next: InteriorTextEdit = { ...current, notice: null };
    interiorTextRef.current = next;
    setInteriorText(next);
    channel.focus();
    channel.format(current.requestId, format);
  };
  const stopTextEdit = () => stopInteriorText({ restoreFocus: true });
  const startInteriorElementDrag = (event: ReactPointerEvent<HTMLDivElement>, entry: SceneFrame): boolean => {
    const target = artboardFrame;
    const current = interiorSelection;
    if (readOnly || !interiorEditing || target === null || current === null || entry.id !== target.id) return false;
    const point = interiorPointAt(event.currentTarget, entry, event.clientX, event.clientY);
    if (point === null) return false;
    const box = current.hit.box;
    const inside =
      point.x >= box.x && point.x <= box.x + box.width && point.y >= box.y && point.y <= box.y + box.height;
    if (!inside) return false;
    interiorMoveDrag.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      unit: scale > 0 && Number.isFinite(scale) ? scale : 1,
      point,
      ...(frameLocked(entry) ? { locked: true } : {}),
    };
    interiorMoveDragged.current = false;
    setInteriorMoveRefusal(null);
    event.currentTarget.setPointerCapture(event.pointerId);
    return true;
  };
  const moveInteriorElement = (event: ReactPointerEvent<HTMLDivElement>): boolean => {
    const pending = interiorMoveDrag.current;
    if (pending === null || pending.pointerId !== event.pointerId) return false;
    const dx = (event.clientX - pending.startX) / pending.unit;
    const dy = (event.clientY - pending.startY) / pending.unit;
    if (!interiorMoveDragged.current) {
      if (Math.abs(dx) < DRAG_THRESHOLD && Math.abs(dy) < DRAG_THRESHOLD) return true;
      interiorMoveDragged.current = true;
      if (pending.locked) {
        onLockedAttempt?.();
        return true;
      }
    }
    if (pending.locked) return true;
    setInteriorMoveOffset({ x: dx, y: dy });
    return true;
  };
  const endInteriorElementDrag = (event: ReactPointerEvent<HTMLDivElement>): boolean => {
    const pending = interiorMoveDrag.current;
    if (pending === null || pending.pointerId !== event.pointerId) return false;
    interiorMoveDrag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    const dragged = interiorMoveDragged.current;
    interiorMoveDragged.current = false;
    setInteriorMoveOffset(null);
    if (pending.locked) return dragged;
    if (!dragged) {
      selectInteriorAtPress();
      return true;
    }
    interiorPressPoint.current = null;
    const target = artboardFrame;
    const channel = interiorChannel.current;
    if (target === null || channel === null) return true;
    const point = interiorPointAt(event.currentTarget, target, event.clientX, event.clientY);
    if (point === null) return true;
    interiorSeq.current += 1;
    const requestId = interiorRequestIdOf("move", interiorSeq.current);
    interiorMoveHit.current = { requestId, point };
    channel.hitTest(requestId, point);
    return true;
  };

  return {
    clearInteriorHover,
    hoverInterior,
    startInteriorPress,
    selectInteriorAtPress,
    startTextEditAt,
    applyTextFormat,
    stopTextEdit,
    startInteriorElementDrag,
    moveInteriorElement,
    endInteriorElementDrag,
  };
}
