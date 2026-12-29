import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ArtboardInteraction } from "../artboard-interaction.ts";
import {
  INTERIOR_BRIDGE_TIMEOUT_MS,
  interiorEditingIn,
  interiorInsertedSelectionOf,
  interiorMoveRefusalOf,
  interiorMovedSelectionOf,
  interiorPatchRequestOf,
  interiorRequestIdOf,
  interiorHitSelectsArtboard,
  interiorRequestKindOf,
  interiorTextSessionIdOf,
  type InteriorBridgeChannel,
  type InteriorBridgeReply,
  type InteriorPoint,
  type InteriorSelection,
  type InteriorTextEdit,
  type InteriorView,
} from "../interior-selection.ts";
import { ARTBOARD_OP_CONTENT_MAX_BYTES, type ArtboardOp } from "@artiflow/domain/artboard-edits";
import { interiorSnapshotTrustedOf } from "../interior-comments.ts";
import { frameHtmlOf, type SceneFrame } from "@artiflow/domain/scene";
import type { InteriorFailure, InteriorHitTest, InteriorSnapshot } from "@artiflow/domain/interior-protocol";
import type { InteriorTextState } from "@artiflow/domain/interior-text";
import type { InteriorPatchOp } from "@artiflow/domain/interior-edit";
import type { InteriorStructureOp } from "@artiflow/domain/interior-insert";
import {
  interiorDropPlacementOf,
  interiorMoveTargetOf,
  interiorNodeAcceptsChildrenOf,
  interiorNodeOf,
  type InteriorMoveRequest,
} from "@artiflow/domain/interior-move";
import { INTERIOR_EDIT_TIMEOUT } from "../interior-properties.ts";
import { createPropertyEdits, type PropertyEdits } from "../property-edits.ts";
import type { InteriorStylePatch } from "@artiflow/domain/interior-appearance";
import { interiorAppearanceRequestIdOf } from "../interior-appearance-panel.ts";

export type InteriorEditTarget = {
  readonly frameId: string;
  readonly nodeId: string;
  readonly name: string;
};

export type InteriorEditIssue = {
  readonly target: InteriorEditTarget;
  readonly reason: InteriorFailure | "timeout" | "changed";
};

export type InteriorEditNotice = {
  readonly frameId: string | null;
  readonly nodeId: string | null;
  readonly text: string;
};

export type InteriorReadFailure = { readonly frameId: string; readonly reason: InteriorFailure | "timeout" };

type PendingOp = {
  readonly ops: readonly ArtboardOp[];
  readonly frameId: string | null;
  readonly target: InteriorEditTarget | null;
  readonly timer: ReturnType<typeof setTimeout>;
};

type PendingRead = {
  readonly frameId: string;
  readonly sourceKey: string | null;
  readonly nonce: string | null;
  readonly late: boolean;
};

type QueuedPatch = { readonly target: InteriorEditTarget; readonly ops: readonly InteriorPatchOp[] };

const textOpsOf = (
  state: InteriorTextState,
  nodeId: string,
  originalTag: string,
  opened: InteriorTextState | null,
): { ops: ArtboardOp[]; fallback: ArtboardOp[] } => {
  const plain: ArtboardOp = { kind: "patch", nodeId, ops: [{ kind: "text", value: state.text }] };
  const contentChanged = opened === null || opened.html !== state.html || opened.text !== state.text;
  const contentBytes = new TextEncoder().encode(state.html).length;
  const ops: ArtboardOp[] = [];
  if (contentChanged) {
    if (state.html !== "" && !state.htmlOmitted && contentBytes <= ARTBOARD_OP_CONTENT_MAX_BYTES)
      ops.push({ kind: "content", nodeId, html: state.html });
    else ops.push(plain);
  }
  if (state.tag !== "" && state.tag !== originalTag) ops.push({ kind: "tag", nodeId, tag: state.tag });
  const fallback: ArtboardOp[] = contentChanged ? [plain] : [];
  if (state.tag !== "" && state.tag !== originalTag) fallback.push({ kind: "tag", nodeId, tag: state.tag });
  return { ops, fallback };
};

export function useInteriorSession({
  interiorKey,
  frame,
  artboardView,
  interaction,
  writesSettled,
  onInteriorOp,
  onLockedAttempt,
  frameOf,
}: {
  interiorKey: string | null;
  frame: SceneFrame | null;
  artboardView: { frameId: string | null; pageId: string | null };
  interaction: ArtboardInteraction | null;
  writesSettled: boolean;
  onInteriorOp?: (
    ops: readonly ArtboardOp[],
    fallback: readonly ArtboardOp[] | null,
    frameId?: string,
    name?: string,
  ) => void;
  onLockedAttempt?: () => void;
  frameOf?: (frameId: string) => SceneFrame | null;
}) {
  const [interiorSnapshot, setInteriorSnapshot] = useState<InteriorSnapshot | null>(null);
  const [interiorSnapshotFrame, setInteriorSnapshotFrame] = useState<string | null>(null);
  const [interiorSnapshotSource, setInteriorSnapshotSource] = useState<string | null>(null);
  const [interiorSavedDigest, setInteriorSavedDigest] = useState<string | null>(null);
  const interiorSnapshotRef = useRef<InteriorSnapshot | null>(null);
  const interiorPatchPendingRef = useRef<string | null>(null);
  const interiorInsertIdRef = useRef<string | null>(null);
  const interiorInsertNodeRef = useRef<string | null>(null);
  const [interiorPatchPending, setInteriorPatchPending] = useState<InteriorEditTarget | null>(null);
  const [interiorInsertPending, setInteriorInsertPending] = useState(false);
  const [interiorEditIssue, setInteriorEditIssue] = useState<InteriorEditIssue | null>(null);
  const [interiorReadFailure, setInteriorReadFailure] = useState<InteriorReadFailure | null>(null);
  const [interiorReading, setInteriorReading] = useState(false);
  const queuedPatchesRef = useRef<QueuedPatch[]>([]);
  const freshDigestRef = useRef<string | null>(null);
  const snapshotFrameRef = useRef<string | null>(null);
  const [propertyEdits] = useState<PropertyEdits>(createPropertyEdits);
  const [interiorSelection, setInteriorSelection] = useState<InteriorSelection | null>(null);
  const interiorSelectionRef = useRef<InteriorSelection | null>(null);
  interiorSelectionRef.current = interiorSelection;
  const [interiorHover, setInteriorHover] = useState<InteriorSelection | null>(null);
  const [interiorExport, setInteriorExport] = useState<{
    readonly pending: boolean;
    readonly notice: string | null;
    readonly error: string | null;
  }>({ pending: false, notice: null, error: null });
  const [interiorText, setInteriorText] = useState<InteriorTextEdit | null>(null);
  const [pendingTextStopFrames, setPendingTextStopFrames] = useState<readonly string[]>([]);
  const [interiorEditNotice, setInteriorEditNotice] = useState<InteriorEditNotice | null>(null);
  const pendingOpRef = useRef(new Map<string, PendingOp>());
  const pendingTextStopsRef = useRef(
    new Map<
      string,
      {
        readonly nodeId: string;
        readonly tag: string;
        readonly frameId: string;
        readonly opened: InteriorTextState | null;
      }
    >(),
  );
  const textStopWaiters = useRef(new Map<string, Set<() => void>>());
  const interiorTextOpenedRef = useRef<InteriorTextState | null>(null);
  const emitOpRef = useRef(onInteriorOp);
  useEffect(() => {
    emitOpRef.current = onInteriorOp;
  }, [onInteriorOp]);
  const interiorChannel = useRef<InteriorBridgeChannel | null>(null);
  const interiorView = useRef<InteriorView>({ frameId: null, pageId: null });
  const interiorSeq = useRef(0);
  const pendingSnapshotFrameRef = useRef(new Map<string, PendingRead>());
  const interiorKeyRef = useRef<string | null>(interiorKey);
  interiorKeyRef.current = interiorKey;
  const bridgeReadyRef = useRef(false);
  const readyKeyRef = useRef<string | null | undefined>(undefined);
  const frameIdRef = useRef<string | null>(null);
  frameIdRef.current = artboardView.frameId;
  const frameRef = useRef<SceneFrame | null>(frame);
  frameRef.current = frame;
  const frameOfRef = useRef(frameOf);
  frameOfRef.current = frameOf;
  const onLockedAttemptRef = useRef(onLockedAttempt);
  onLockedAttemptRef.current = onLockedAttempt;
  const lockedInteriorFrame = useCallback((frameId: string | null | undefined): boolean => {
    if (frameId === null || frameId === undefined) return false;
    const fromScene = frameOfRef.current?.(frameId) ?? null;
    if (fromScene !== null) return fromScene.locked === true;
    const active = frameRef.current;
    return active !== null && active.id === frameId && active.locked === true;
  }, []);
  if (readyKeyRef.current !== interiorKey) {
    readyKeyRef.current = interiorKey;
    bridgeReadyRef.current = false;
  }
  const writesSettledRef = useRef(writesSettled);
  writesSettledRef.current = writesSettled;
  const interiorStructureRef = useRef<(op: InteriorStructureOp) => void>(() => undefined);
  const interiorHoverId = useRef<string | null>(null);
  const interiorHoverAt = useRef<number | null>(null);
  const interiorPressPoint = useRef<InteriorPoint | null>(null);
  const interiorEditHit = useRef<string | null>(null);
  const interiorSelectHit = useRef<string | null>(null);
  const interiorEditPoint = useRef<{ readonly x: number; readonly y: number } | null>(null);
  const interiorTextRef = useRef<InteriorTextEdit | null>(null);
  const interiorMoveDrag = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    unit: number;
    point: InteriorPoint;
    locked?: boolean;
  } | null>(null);
  const interiorMoveDragged = useRef(false);
  const interiorMoveHit = useRef<{ requestId: string; point: InteriorPoint } | null>(null);
  const interiorMovePending = useRef<string | null>(null);
  const [interiorMoveOffset, setInteriorMoveOffset] = useState<InteriorPoint | null>(null);
  const [interiorMoveRefusal, setInteriorMoveRefusal] = useState<string | null>(null);
  const holdInteriorSnapshot = useCallback((next: InteriorSnapshot | null) => {
    interiorSnapshotRef.current = next;
    freshDigestRef.current = null;
    if (next === null) snapshotFrameRef.current = null;
    setInteriorSnapshot(next);
  }, []);
  useEffect(() => {
    holdInteriorSnapshot(null);
    setInteriorSnapshotFrame(null);
    setInteriorSnapshotSource(null);
    setInteriorSavedDigest(null);
    for (const [requestId, pending] of pendingSnapshotFrameRef.current) {
      if (interiorKey === null || pending.sourceKey !== interiorKey) pendingSnapshotFrameRef.current.delete(requestId);
    }
    setInteriorSelection(null);
    setInteriorReadFailure(null);
    setInteriorExport({ pending: false, notice: null, error: null });
    setInteriorEditNotice(null);
  }, [interiorKey, holdInteriorSnapshot]);
  const artboardFrame = frame !== null && frameHtmlOf(frame) !== null ? frame : null;
  const interiorEditing = artboardFrame !== null && interiorEditingIn(artboardView, interaction);
  useEffect(() => {
    interiorView.current = { frameId: artboardView.frameId, pageId: artboardView.pageId };
    interiorHoverId.current = null;
    interiorHoverAt.current = null;
    interiorPressPoint.current = null;
    interiorEditHit.current = null;
    interiorSelectHit.current = null;
    interiorTextRef.current = null;
    interiorInsertIdRef.current = null;
    interiorInsertNodeRef.current = null;
    setInteriorInsertPending(false);
    setInteriorSelection(null);
    setInteriorHover(null);
    setInteriorText(null);
  }, [artboardView.frameId, artboardView.pageId]);
  useEffect(() => {
    interiorHoverId.current = null;
    interiorHoverAt.current = null;
    interiorEditHit.current = null;
    interiorTextRef.current = null;
    setInteriorHover(null);
    setInteriorText(null);
  }, [interaction]);
  const emit = useCallback(
    (ops: readonly ArtboardOp[], fallback: readonly ArtboardOp[] | null = null, frameId?: string, name?: string) => {
      if (ops.length === 0) return;
      const targetFrame = frameId ?? interiorView.current.frameId;
      if (lockedInteriorFrame(targetFrame)) return;
      emitOpRef.current?.(ops, fallback, frameId, name);
    },
    [lockedInteriorFrame],
  );
  const syncPendingTextStopFrames = useCallback(() => {
    const frames = [...new Set([...pendingTextStopsRef.current.values()].map((entry) => entry.frameId))];
    for (const [frameId, waiters] of textStopWaiters.current) {
      if (frames.includes(frameId)) continue;
      textStopWaiters.current.delete(frameId);
      for (const resolve of waiters) resolve();
    }
    setPendingTextStopFrames((current) =>
      current.length === frames.length && current.every((entry, index) => entry === frames[index]) ? current : frames,
    );
  }, []);
  const take = useCallback((requestId: string): PendingOp | null => {
    const entry = pendingOpRef.current.get(requestId);
    if (entry === undefined) return null;
    clearTimeout(entry.timer);
    pendingOpRef.current.delete(requestId);
    return entry;
  }, []);
  const settle = useCallback(
    (entry: PendingOp | null) => {
      if (entry !== null) emit(entry.ops, null, entry.frameId ?? undefined, entry.target?.name);
    },
    [emit],
  );
  const noteOnSelection = useCallback((text: string) => {
    const selection = interiorSelectionRef.current;
    setInteriorEditNotice({
      frameId: selection?.frameId ?? interiorView.current.frameId,
      nodeId: selection?.hit.id ?? null,
      text,
    });
  }, []);
  const settlePatches = useCallback(
    (leaving: (frameId: string) => boolean) => {
      for (const [requestId, entry] of pendingOpRef.current) {
        if (entry.target === null || !leaving(entry.target.frameId)) continue;
        settle(take(requestId));
        if (interiorPatchPendingRef.current !== requestId) continue;
        interiorPatchPendingRef.current = null;
        setInteriorPatchPending(null);
      }
      const queued = queuedPatchesRef.current;
      queuedPatchesRef.current = queued.filter((entry) => !leaving(entry.target.frameId));
      for (const entry of queued)
        if (leaving(entry.target.frameId))
          emit(
            [{ kind: "patch", nodeId: entry.target.nodeId, ops: entry.ops }],
            null,
            entry.target.frameId,
            entry.target.name,
          );
    },
    [emit, settle, take],
  );
  useLayoutEffect(() => {
    settlePatches((frameId) => frameId !== artboardView.frameId);
  }, [artboardView.frameId, settlePatches]);
  const forgetInteriorEdits = useCallback(() => {
    propertyEdits.discard();
    queuedPatchesRef.current = [];
    for (const [requestId, entry] of pendingOpRef.current) if (entry.target !== null) take(requestId);
    interiorPatchPendingRef.current = null;
    setInteriorPatchPending(null);
  }, [propertyEdits, take]);
  const lockedFrameId = frame !== null && frame.locked === true ? frame.id : null;
  useEffect(() => {
    if (lockedFrameId === null) return;
    propertyEdits.discard();
    queuedPatchesRef.current = queuedPatchesRef.current.filter((entry) => entry.target.frameId !== lockedFrameId);
    for (const [requestId, entry] of pendingOpRef.current) {
      if (entry.target === null || entry.target.frameId !== lockedFrameId) continue;
      take(requestId);
      if (interiorPatchPendingRef.current !== requestId) continue;
      interiorPatchPendingRef.current = null;
      setInteriorPatchPending(null);
    }
  }, [lockedFrameId, propertyEdits, take]);
  const contentRef = useRef({ frameId: artboardView.frameId, key: interiorKey });
  useLayoutEffect(() => {
    const previous = contentRef.current;
    contentRef.current = { frameId: artboardView.frameId, key: interiorKey };
    if (previous.frameId === artboardView.frameId && previous.key !== interiorKey) forgetInteriorEdits();
  }, [artboardView.frameId, forgetInteriorEdits, interiorKey]);
  const beforeInteriorStructure = useCallback(
    (op: InteriorStructureOp | "insert" | "move") => {
      if (op === "remove") propertyEdits.discard();
      else propertyEdits.flush();
      settlePatches(() => true);
    },
    [propertyEdits, settlePatches],
  );
  const requestInteriorHit = (kind: "hover" | "select", point: InteriorPoint): string | null => {
    const channel = interiorChannel.current;
    if (channel === null) return null;
    interiorSeq.current += 1;
    const requestId = interiorRequestIdOf(kind, interiorSeq.current);
    if (kind === "select") interiorSelectHit.current = requestId;
    channel.hitTest(requestId, point);
    return requestId;
  };
  const requestInteriorSnapshot = useCallback(() => {
    const channel = interiorChannel.current;
    const frameId = frameIdRef.current;
    const sourceKey = interiorKeyRef.current;
    if (channel === null || frameId === null || sourceKey === null) return;
    if (channel.sourceKey !== undefined) {
      if (channel.sourceKey !== sourceKey) return;
      if (channel.loaded !== undefined && !channel.loaded()) return;
    }
    const stampKey = channel.sourceKey ?? sourceKey;
    const nonce = channel.nonce ?? null;
    for (const pending of pendingSnapshotFrameRef.current.values()) {
      if (!pending.late && pending.frameId === frameId && pending.sourceKey === stampKey && pending.nonce === nonce)
        return;
    }
    interiorSeq.current += 1;
    const requestId = interiorRequestIdOf("snapshot", interiorSeq.current);
    pendingSnapshotFrameRef.current.set(requestId, { frameId, sourceKey: stampKey, nonce, late: false });
    setInteriorReadFailure(null);
    setInteriorReading(true);
    setTimeout(() => {
      const waiting = pendingSnapshotFrameRef.current.get(requestId);
      if (waiting === undefined) return;
      pendingSnapshotFrameRef.current.set(requestId, { ...waiting, late: true });
      setInteriorReading(false);
      setInteriorReadFailure({ frameId, reason: "timeout" });
    }, INTERIOR_BRIDGE_TIMEOUT_MS);
    channel.snapshot(requestId);
  }, []);
  const settledBefore = useRef(writesSettled);
  useEffect(() => {
    if (writesSettled && !settledBefore.current) requestInteriorSnapshot();
    settledBefore.current = writesSettled;
  }, [writesSettled, requestInteriorSnapshot]);
  const track = useCallback(
    (requestId: string, ops: readonly ArtboardOp[], target: InteriorEditTarget | null = null) => {
      const frameId = target?.frameId ?? interiorView.current.frameId;
      const timer = setTimeout(() => {
        if (!pendingOpRef.current.has(requestId)) return;
        pendingOpRef.current.delete(requestId);
        if (interiorPatchPendingRef.current === requestId) {
          interiorPatchPendingRef.current = null;
          setInteriorPatchPending(null);
        }
        if (target !== null) {
          setInteriorEditIssue({ target, reason: "timeout" });
          sendQueuedRef.current();
        } else {
          interiorMovePending.current = null;
          interiorInsertIdRef.current = null;
          interiorInsertNodeRef.current = null;
          setInteriorInsertPending(false);
          noteOnSelection(INTERIOR_EDIT_TIMEOUT);
        }
        requestInteriorSnapshot();
      }, INTERIOR_BRIDGE_TIMEOUT_MS);
      pendingOpRef.current.set(requestId, { ops, frameId, target, timer });
    },
    [noteOnSelection, requestInteriorSnapshot],
  );
  const requestInteriorPatch = useCallback(
    (target: InteriorEditTarget, ops: readonly InteriorPatchOp[]) => {
      if (lockedInteriorFrame(target.frameId)) {
        onLockedAttemptRef.current?.();
        return;
      }
      const channel = interiorChannel.current;
      const digest = snapshotFrameRef.current === target.frameId ? (interiorSnapshotRef.current?.digest ?? null) : null;
      const current = freshDigestRef.current ?? digest;
      setInteriorEditIssue(null);
      if (frameIdRef.current !== target.frameId) {
        settlePatches((frameId) => frameId === target.frameId);
        const request = current === null ? null : interiorPatchRequestOf(target.nodeId, current, ops);
        interiorSeq.current += 1;
        if (request !== null) channel?.patch(interiorRequestIdOf("patch", interiorSeq.current), request);
        emit([{ kind: "patch", nodeId: target.nodeId, ops }], null, target.frameId, target.name);
        return;
      }
      if (interiorPatchPendingRef.current !== null) {
        queuedPatchesRef.current.push({ target, ops });
        return;
      }
      if (channel === null || current === null) {
        setInteriorEditIssue({ target, reason: "stale" });
        requestInteriorSnapshot();
        return;
      }
      const request = interiorPatchRequestOf(target.nodeId, current, ops);
      if (request === null) {
        setInteriorEditIssue({ target, reason: "invalid-edit" });
        return;
      }
      interiorSeq.current += 1;
      const requestId = interiorRequestIdOf("patch", interiorSeq.current);
      interiorPatchPendingRef.current = requestId;
      setInteriorPatchPending(target);
      track(requestId, [{ kind: "patch", nodeId: target.nodeId, ops }], target);
      channel.patch(requestId, request);
    },
    [emit, lockedInteriorFrame, requestInteriorSnapshot, settlePatches, track],
  );
  const sendQueuedRef = useRef<() => void>(() => undefined);
  sendQueuedRef.current = () => {
    const next = queuedPatchesRef.current.shift();
    if (next !== undefined) requestInteriorPatch(next.target, next.ops);
  };
  const requestInteriorStyle = useCallback(
    (target: InteriorEditTarget, style: InteriorStylePatch) => {
      if (lockedInteriorFrame(target.frameId)) {
        onLockedAttemptRef.current?.();
        return;
      }
      const channel = interiorChannel.current;
      const ops: readonly ArtboardOp[] = [
        {
          kind: "patch",
          nodeId: target.nodeId,
          ops: Object.entries(style).map(([name, value]) => ({ kind: "inline-style" as const, name, value })),
        },
      ];
      interiorSeq.current += 1;
      const requestId = interiorAppearanceRequestIdOf("patch", interiorSeq.current);
      setInteriorEditIssue(null);
      if (frameIdRef.current !== target.frameId) {
        settlePatches((frameId) => frameId === target.frameId);
        if (snapshotFrameRef.current === target.frameId) channel?.patchAppearance(requestId, target.nodeId, style);
        emit(ops, null, target.frameId, target.name);
        return;
      }
      if (channel === null) return;
      track(requestId, ops, target);
      channel.patchAppearance(requestId, target.nodeId, style);
      requestInteriorSnapshot();
    },
    [emit, lockedInteriorFrame, requestInteriorSnapshot, settlePatches, track],
  );
  const requestInteriorMove = useCallback(
    (request: InteriorMoveRequest) => {
      if (lockedInteriorFrame(interiorView.current.frameId ?? frameIdRef.current)) {
        onLockedAttemptRef.current?.();
        return;
      }
      const channel = interiorChannel.current;
      if (channel === null) return;
      beforeInteriorStructure("move");
      interiorSeq.current += 1;
      const requestId = interiorRequestIdOf("move", interiorSeq.current);
      interiorMovePending.current = requestId;
      setInteriorMoveRefusal(null);
      track(requestId, [{ kind: "move", nodeId: request.nodeId, parentId: request.parentId, index: request.index }]);
      channel.move(requestId, request);
    },
    [beforeInteriorStructure, lockedInteriorFrame, track],
  );
  const resolveInteriorDrop = useCallback(
    (hit: InteriorHitTest | null, point: InteriorPoint) => {
      const current = interiorSelection;
      const snapshot = interiorSnapshotRef.current;
      if (hit === null || current === null) return;
      if (snapshot === null) {
        requestInteriorSnapshot();
        return;
      }
      const node = interiorNodeOf(snapshot.root, hit.id);
      const placement = interiorDropPlacementOf({
        pointer: point,
        box: hit.box,
        container: node === null ? true : interiorNodeAcceptsChildrenOf(node),
      });
      const resolved = interiorMoveTargetOf({ snapshot, nodeId: current.hit.id, targetId: hit.id, placement });
      if (!resolved.ok) {
        if (resolved.failure === "unchanged" || resolved.failure === "same-node") return;
        setInteriorMoveRefusal(interiorMoveRefusalOf(resolved.failure));
        return;
      }
      requestInteriorMove(resolved.request);
    },
    [interiorSelection, requestInteriorMove, requestInteriorSnapshot],
  );
  const beginTextEdit = useCallback(
    (hit: InteriorHitTest) => {
      const channel = interiorChannel.current;
      const view = interiorView.current;
      if (view.frameId !== null && lockedInteriorFrame(view.frameId)) {
        onLockedAttemptRef.current?.();
        return;
      }
      if (channel === null || view.frameId === null) return;
      propertyEdits.flush();
      interiorSeq.current += 1;
      const requestId = interiorTextSessionIdOf(interiorSeq.current);
      const next: InteriorTextEdit = {
        frameId: view.frameId,
        pageId: view.pageId,
        hit,
        requestId,
        state: null,
        text: "",
        notice: null,
      };
      interiorTextRef.current = next;
      setInteriorText(next);
      interiorTextOpenedRef.current = null;
      const point = interiorEditPoint.current;
      interiorEditPoint.current = null;
      channel.editText(requestId, {
        on: true,
        id: hit.id,
        ...(point === null ? {} : { x: point.x, y: point.y }),
      });
      channel.focus();
    },
    [lockedInteriorFrame, propertyEdits],
  );
  const onInteriorReply = useCallback(
    (reply: InteriorBridgeReply) => {
      if (reply.kind === "ready") {
        bridgeReadyRef.current = true;
        requestInteriorSnapshot();
        return;
      }
      if (reply.kind === "text-state") {
        const pendingStop = pendingTextStopsRef.current.get(reply.requestId);
        const open = interiorTextRef.current;
        const closing =
          !reply.state.editing && pendingStop !== undefined
            ? {
                nodeId: pendingStop.nodeId,
                tag: pendingStop.tag,
                frameId: pendingStop.frameId,
                opened: pendingStop.opened,
              }
            : !reply.state.editing && open !== null && open.requestId === reply.requestId
              ? { nodeId: open.hit.id, tag: open.hit.tag, frameId: open.frameId, opened: interiorTextOpenedRef.current }
              : null;
        if (closing !== null) {
          if (pendingStop !== undefined) {
            pendingTextStopsRef.current.delete(reply.requestId);
            syncPendingTextStopFrames();
          }
          if (open !== null && open.requestId === reply.requestId) {
            interiorTextRef.current = null;
            setInteriorText(null);
            interiorTextOpenedRef.current = null;
          }
          const { ops, fallback } = textOpsOf(reply.state, closing.nodeId, closing.tag, closing.opened);
          if (ops.length > 0 && reply.state.htmlOmitted)
            setInteriorEditNotice({
              frameId: closing.frameId,
              nodeId: closing.nodeId,
              text: "This text is too large to keep its formatting. It is saved as plain text.",
            });
          emit(ops, fallback, closing.frameId);
          return;
        }
        const current = interiorTextRef.current;
        if (current === null || reply.requestId !== current.requestId) return;
        if (!reply.state.editing) {
          interiorTextRef.current = null;
          setInteriorText(null);
          return;
        }
        if (interiorTextOpenedRef.current === null) interiorTextOpenedRef.current = reply.state;
        const next: InteriorTextEdit = { ...current, state: reply.state, text: reply.state.text, notice: null };
        interiorTextRef.current = next;
        setInteriorText(next);
        return;
      }
      if (reply.kind === "text") {
        const current = interiorTextRef.current;
        if (current === null || reply.requestId !== current.requestId) return;
        const next: InteriorTextEdit = { ...current, text: reply.text };
        interiorTextRef.current = next;
        setInteriorText(next);
        return;
      }
      if (reply.kind === "format") {
        const current = interiorTextRef.current;
        if (current === null || reply.requestId !== current.requestId) return;
        if (reply.outcome === "applied") return;
        const notice =
          reply.outcome === "no-selection"
            ? "Select the text you want to format first."
            : reply.outcome === "not-editing"
              ? "The element left text editing. Double click it again."
              : "That formatting is not available in this element.";
        const next: InteriorTextEdit = { ...current, notice };
        interiorTextRef.current = next;
        setInteriorText(next);
        return;
      }
      if (reply.kind === "patch" || reply.kind === "patched") {
        const patched = take(reply.requestId);
        if (patched === null) {
          requestInteriorSnapshot();
          return;
        }
        if (reply.kind === "patch" && patched.frameId === frameIdRef.current) freshDigestRef.current = reply.digest;
        setInteriorEditNotice(null);
        if (reply.kind === "patched" || reply.changed) settle(patched);
        if (interiorPatchPendingRef.current === reply.requestId) {
          interiorPatchPendingRef.current = null;
          setInteriorPatchPending(null);
          sendQueuedRef.current();
        }
        requestInteriorSnapshot();
        return;
      }
      if (reply.kind === "snapshot") {
        const view = interiorView.current;
        const pending = pendingSnapshotFrameRef.current.get(reply.requestId);
        pendingSnapshotFrameRef.current.delete(reply.requestId);
        const activeChannel = interiorChannel.current;
        if (
          pending === undefined ||
          pending.frameId !== view.frameId ||
          pending.sourceKey !== interiorKeyRef.current ||
          pending.sourceKey === null
        )
          return;
        if (pending.nonce !== null) {
          if (activeChannel === null || activeChannel.nonce !== pending.nonce) return;
          if (activeChannel.loaded !== undefined && !activeChannel.loaded()) return;
        }
        const frameId = pending.frameId;
        holdInteriorSnapshot(reply.snapshot);
        setInteriorReading(false);
        snapshotFrameRef.current = frameId;
        setInteriorReadFailure(null);
        setInteriorSnapshotFrame(frameId);
        setInteriorSnapshotSource(pending.sourceKey);
        if (
          interiorSnapshotTrustedOf({
            bridgeReady: bridgeReadyRef.current,
            writesSettled: writesSettledRef.current,
            pendingOperations: pendingOpRef.current.size,
            snapshot: reply.snapshot,
          })
        )
          setInteriorSavedDigest(reply.snapshot.digest);
        const insertedNodeId = interiorInsertNodeRef.current;
        if (insertedNodeId === null) return;
        interiorInsertNodeRef.current = null;
        const selection = interiorInsertedSelectionOf({ snapshot: reply.snapshot, nodeId: insertedNodeId, view });
        if (selection !== null) {
          setInteriorSelection(selection);
        }
        return;
      }
      if (reply.kind === "structured") {
        if (interiorInsertIdRef.current !== reply.requestId) return;
        settle(take(reply.requestId));
        interiorInsertIdRef.current = null;
        interiorInsertNodeRef.current = reply.nodeId;
        setInteriorInsertPending(false);
        requestInteriorSnapshot();
        return;
      }
      if (reply.kind === "inserted") {
        if (interiorInsertIdRef.current !== reply.requestId) return;
        settle(take(reply.requestId));
        interiorInsertIdRef.current = null;
        interiorInsertNodeRef.current = reply.nodeId;
        setInteriorInsertPending(false);
        requestInteriorSnapshot();
        return;
      }
      if (reply.kind === "move") {
        if (interiorMovePending.current === reply.requestId) interiorMovePending.current = null;
        const moved = take(reply.requestId);
        if (!reply.changed) return;
        settle(moved);
        setInteriorSelection((current) => interiorMovedSelectionOf(current, reply.nodeId));
        setInteriorMoveRefusal(null);
        requestInteriorSnapshot();
        return;
      }
      if (reply.kind === "error") {
        const failed = take(reply.requestId);
        const unread = pendingSnapshotFrameRef.current.get(reply.requestId);
        if (unread !== undefined) {
          pendingSnapshotFrameRef.current.delete(reply.requestId);
          setInteriorReading(false);
          setInteriorReadFailure({ frameId: unread.frameId, reason: reply.reason });
          return;
        }
        const pendingText = interiorTextRef.current;
        if (pendingText !== null && pendingText.requestId === reply.requestId) {
          interiorTextRef.current = null;
          setInteriorText(null);
          interiorTextOpenedRef.current = null;
          noteOnSelection("That element cannot be edited as text.");
        }
        const wasInsert = interiorInsertIdRef.current === reply.requestId;
        if (wasInsert) {
          interiorInsertIdRef.current = null;
          interiorInsertNodeRef.current = null;
          setInteriorInsertPending(false);
          noteOnSelection("That element could not be added.");
        }
        const wasMove = interiorMovePending.current === reply.requestId;
        if (wasMove) {
          interiorMovePending.current = null;
          setInteriorMoveRefusal(interiorMoveRefusalOf(reply.reason));
        }
        const wasPatch = interiorPatchPendingRef.current === reply.requestId;
        if (wasPatch) {
          interiorPatchPendingRef.current = null;
          setInteriorPatchPending(null);
        }
        if (failed !== null && failed.target !== null)
          setInteriorEditIssue({ target: failed.target, reason: reply.reason });
        if (wasPatch) sendQueuedRef.current();
        if (!wasInsert && !wasMove && !wasPatch) return;
        requestInteriorSnapshot();
        return;
      }
      if (reply.kind !== "hit") return;
      const kind = interiorRequestKindOf(reply.requestId);
      const view = interiorView.current;
      if (view.frameId === null) return;
      if (kind === "edit") {
        if (reply.requestId !== interiorEditHit.current) return;
        interiorEditHit.current = null;
        if (reply.hit !== null) beginTextEdit(reply.hit);
        return;
      }
      if (kind === "move") {
        const pending = interiorMoveHit.current;
        if (pending === null || reply.requestId !== pending.requestId) return;
        interiorMoveHit.current = null;
        setInteriorMoveOffset(null);
        resolveInteriorDrop(reply.hit, pending.point);
        return;
      }
      if (kind === "hover") {
        if (reply.requestId !== interiorHoverId.current) return;
        setInteriorHover(reply.hit === null ? null : { frameId: view.frameId, pageId: view.pageId, hit: reply.hit });
        return;
      }
      if (kind !== "select") return;
      if (reply.requestId !== interiorSelectHit.current) return;
      interiorSelectHit.current = null;
      const hit = interiorHitSelectsArtboard(reply.hit) ? null : reply.hit;
      if (hit === null || hit.id !== interiorSelectionRef.current?.hit.id) propertyEdits.flush();
      setInteriorSelection(hit === null ? null : { frameId: view.frameId, pageId: view.pageId, hit });
      if (hit === null) {
        holdInteriorSnapshot(null);
        setInteriorSnapshotFrame(null);
      } else requestInteriorSnapshot();
    },
    [
      beginTextEdit,
      emit,
      holdInteriorSnapshot,
      noteOnSelection,
      propertyEdits,
      requestInteriorSnapshot,
      resolveInteriorDrop,
      settle,
      syncPendingTextStopFrames,
      take,
    ],
  );

  const stopInteriorText = useCallback(() => {
    const editingText = interiorTextRef.current;
    if (editingText === null) return;
    interiorTextRef.current = null;
    setInteriorText(null);
    pendingTextStopsRef.current.set(editingText.requestId, {
      nodeId: editingText.hit.id,
      tag: editingText.hit.tag,
      frameId: editingText.frameId,
      opened: interiorTextOpenedRef.current,
    });
    interiorTextOpenedRef.current = null;
    syncPendingTextStopFrames();
    interiorChannel.current?.editText(editingText.requestId, { on: false, id: editingText.hit.id });
    setTimeout(() => {
      if (!pendingTextStopsRef.current.has(editingText.requestId)) return;
      pendingTextStopsRef.current.delete(editingText.requestId);
      syncPendingTextStopFrames();
      setInteriorEditNotice({
        frameId: editingText.frameId,
        nodeId: editingText.hit.id,
        text: "The artboard stopped answering. The text edit was not saved; try it again.",
      });
      requestInteriorSnapshot();
    }, INTERIOR_BRIDGE_TIMEOUT_MS);
  }, [requestInteriorSnapshot, syncPendingTextStopFrames]);
  const settleFrameForLock = useCallback(
    async (frameId: string): Promise<void> => {
      propertyEdits.flush();
      const editing = interiorTextRef.current;
      if (editing !== null && editing.frameId === frameId) stopInteriorText();
      const pendingText = [...pendingTextStopsRef.current.values()].some((entry) => entry.frameId === frameId);
      if (pendingText) {
        await new Promise<void>((resolve) => {
          const waiters = textStopWaiters.current.get(frameId) ?? new Set<() => void>();
          waiters.add(resolve);
          textStopWaiters.current.set(frameId, waiters);
        });
      }
      for (const [requestId, entry] of pendingOpRef.current) {
        if (entry.frameId !== frameId) continue;
        settle(take(requestId));
        if (interiorPatchPendingRef.current !== requestId) continue;
        interiorPatchPendingRef.current = null;
        setInteriorPatchPending(null);
      }
      const queued = queuedPatchesRef.current;
      queuedPatchesRef.current = queued.filter((entry) => entry.target.frameId !== frameId);
      for (const entry of queued) {
        if (entry.target.frameId !== frameId) continue;
        emit(
          [{ kind: "patch", nodeId: entry.target.nodeId, ops: entry.ops }],
          null,
          entry.target.frameId,
          entry.target.name,
        );
      }
    },
    [emit, propertyEdits, settle, stopInteriorText, take],
  );
  const expireInteriorPick = useCallback(() => {
    interiorSelectHit.current = null;
    interiorHoverId.current = null;
    interiorHoverAt.current = null;
    setInteriorHover(null);
  }, []);
  const clearInteriorSelection = useCallback(() => {
    interiorHoverId.current = null;
    interiorHoverAt.current = null;
    interiorSelectHit.current = null;
    interiorEditHit.current = null;
    setInteriorHover(null);
    setInteriorSelection(null);
  }, []);

  const forgetInteriorElement = useCallback(
    (frameId: string, nodeId: string) => {
      const here = (target: InteriorEditTarget | null) => target?.frameId === frameId && target.nodeId === nodeId;
      propertyEdits.discard();
      queuedPatchesRef.current = queuedPatchesRef.current.filter((entry) => !here(entry.target));
      for (const [requestId, entry] of pendingOpRef.current) {
        if (!here(entry.target)) continue;
        take(requestId);
        if (interiorPatchPendingRef.current !== requestId) continue;
        interiorPatchPendingRef.current = null;
        setInteriorPatchPending(null);
        sendQueuedRef.current();
      }
      if (interiorTextRef.current !== null) {
        interiorTextRef.current = null;
        setInteriorText(null);
      }
      setInteriorEditIssue(null);
      clearInteriorSelection();
    },
    [clearInteriorSelection, propertyEdits, take],
  );
  const holdsInteriorEdits = useCallback(
    (): boolean =>
      propertyEdits.holding() ||
      queuedPatchesRef.current.length > 0 ||
      pendingOpRef.current.size > 0 ||
      pendingTextStopsRef.current.size > 0 ||
      interiorTextRef.current !== null,
    [propertyEdits],
  );

  return {
    stopInteriorText,
    settleFrameForLock,
    pendingTextStopFrames,
    clearInteriorSelection,
    expireInteriorPick,
    interiorSnapshot,
    interiorSnapshotFrame,
    interiorSnapshotSource,
    interiorSavedDigest,
    interiorSnapshotRef,
    interiorInsertIdRef,
    interiorPatchPending,
    interiorInsertPending,
    setInteriorInsertPending,
    interiorEditIssue,
    setInteriorEditIssue,
    interiorReadFailure,
    interiorReading,
    forgetInteriorEdits,
    forgetInteriorElement,
    holdsInteriorEdits,
    propertyEdits,
    beforeInteriorStructure,
    interiorSelection,
    setInteriorSelection,
    interiorHover,
    setInteriorHover,
    interiorExport,
    setInteriorExport,
    interiorText,
    setInteriorText,
    interiorEditNotice,
    setInteriorEditNotice,
    track,
    interiorChannel,
    interiorView,
    interiorSeq,
    interiorStructureRef,
    interiorHoverId,
    interiorHoverAt,
    interiorPressPoint,
    interiorEditHit,
    interiorEditPoint,
    interiorTextRef,
    interiorMoveDrag,
    interiorMoveDragged,
    interiorMoveHit,
    interiorMoveOffset,
    setInteriorMoveOffset,
    interiorMoveRefusal,
    setInteriorMoveRefusal,
    artboardFrame,
    interiorEditing,
    requestInteriorHit,
    requestInteriorSnapshot,
    requestInteriorPatch,
    requestInteriorStyle,
    requestInteriorMove,
    beginTextEdit,
    onInteriorReply,
  };
}

export type InteriorSession = ReturnType<typeof useInteriorSession>;
