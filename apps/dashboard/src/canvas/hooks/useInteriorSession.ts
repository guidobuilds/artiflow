import { useCallback, useEffect, useRef, useState } from "react";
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
}: {
  interiorKey: string | null;
  frame: SceneFrame | null;
  artboardView: { frameId: string | null; pageId: string | null };
  interaction: ArtboardInteraction | null;
  writesSettled: boolean;
  onInteriorOp?: (ops: readonly ArtboardOp[], fallback: readonly ArtboardOp[] | null, frameId?: string) => void;
}) {
  const [interiorSnapshot, setInteriorSnapshot] = useState<InteriorSnapshot | null>(null);
  const [interiorSnapshotFrame, setInteriorSnapshotFrame] = useState<string | null>(null);
  const [interiorSnapshotSource, setInteriorSnapshotSource] = useState<string | null>(null);
  const [interiorSavedDigest, setInteriorSavedDigest] = useState<string | null>(null);
  const interiorSnapshotRef = useRef<InteriorSnapshot | null>(null);
  const interiorPatchPendingRef = useRef<string | null>(null);
  const interiorInsertIdRef = useRef<string | null>(null);
  const interiorInsertNodeRef = useRef<string | null>(null);
  const [interiorPatchPending, setInteriorPatchPending] = useState(false);
  const [interiorInsertPending, setInteriorInsertPending] = useState(false);
  const [interiorPatchRefusal, setInteriorPatchRefusal] = useState<InteriorFailure | null>(null);
  const [interiorSelection, setInteriorSelection] = useState<InteriorSelection | null>(null);
  const [interiorHover, setInteriorHover] = useState<InteriorSelection | null>(null);
  const [interiorExport, setInteriorExport] = useState<{
    readonly pending: boolean;
    readonly notice: string | null;
    readonly error: string | null;
  }>({ pending: false, notice: null, error: null });
  const [interiorText, setInteriorText] = useState<InteriorTextEdit | null>(null);
  const [pendingTextStopFrames, setPendingTextStopFrames] = useState<readonly string[]>([]);
  const [interiorEditNotice, setInteriorEditNotice] = useState<string | null>(null);
  const pendingOpRef = useRef(new Map<string, { ops: readonly ArtboardOp[]; timer: ReturnType<typeof setTimeout> }>());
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
  const interiorTextOpenedRef = useRef<InteriorTextState | null>(null);
  const emitOpRef = useRef(onInteriorOp);
  useEffect(() => {
    emitOpRef.current = onInteriorOp;
  }, [onInteriorOp]);
  const interiorChannel = useRef<InteriorBridgeChannel | null>(null);
  const interiorView = useRef<InteriorView>({ frameId: null, pageId: null });
  const interiorSeq = useRef(0);
  const pendingSnapshotFrameRef = useRef(
    new Map<string, { readonly frameId: string; readonly sourceKey: string | null; readonly nonce: string | null }>(),
  );
  const interiorKeyRef = useRef<string | null>(interiorKey);
  interiorKeyRef.current = interiorKey;
  const bridgeReadyRef = useRef(false);
  const readyKeyRef = useRef<string | null | undefined>(undefined);
  const frameIdRef = useRef<string | null>(null);
  frameIdRef.current = artboardView.frameId;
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
  } | null>(null);
  const interiorMoveDragged = useRef(false);
  const interiorMoveHit = useRef<{ requestId: string; point: InteriorPoint } | null>(null);
  const interiorMovePending = useRef<string | null>(null);
  const [interiorMoveOffset, setInteriorMoveOffset] = useState<InteriorPoint | null>(null);
  const [interiorMoveRefusal, setInteriorMoveRefusal] = useState<string | null>(null);
  const holdInteriorSnapshot = useCallback((next: InteriorSnapshot | null) => {
    interiorSnapshotRef.current = next;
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
    setInteriorPatchRefusal(null);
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
    (ops: readonly ArtboardOp[], fallback: readonly ArtboardOp[] | null = null, frameId?: string) => {
      if (ops.length === 0) return;
      emitOpRef.current?.(ops, fallback, frameId);
    },
    [],
  );
  const syncPendingTextStopFrames = useCallback(() => {
    const frames = [...new Set([...pendingTextStopsRef.current.values()].map((entry) => entry.frameId))];
    setPendingTextStopFrames((current) =>
      current.length === frames.length && current.every((entry, index) => entry === frames[index]) ? current : frames,
    );
  }, []);
  const take = useCallback((requestId: string): readonly ArtboardOp[] | null => {
    const entry = pendingOpRef.current.get(requestId);
    if (entry === undefined) return null;
    clearTimeout(entry.timer);
    pendingOpRef.current.delete(requestId);
    return entry.ops;
  }, []);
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
      if (pending.frameId === frameId && pending.sourceKey === stampKey && pending.nonce === nonce) return;
    }
    interiorSeq.current += 1;
    const requestId = interiorRequestIdOf("snapshot", interiorSeq.current);
    pendingSnapshotFrameRef.current.set(requestId, { frameId, sourceKey: stampKey, nonce });
    channel.snapshot(requestId);
  }, []);
  const settledBefore = useRef(writesSettled);
  useEffect(() => {
    if (writesSettled && !settledBefore.current) requestInteriorSnapshot();
    settledBefore.current = writesSettled;
  }, [writesSettled, requestInteriorSnapshot]);
  const track = useCallback(
    (requestId: string, ops: readonly ArtboardOp[]) => {
      const timer = setTimeout(() => {
        if (!pendingOpRef.current.has(requestId)) return;
        pendingOpRef.current.delete(requestId);
        interiorPatchPendingRef.current = null;
        interiorMovePending.current = null;
        interiorInsertIdRef.current = null;
        interiorInsertNodeRef.current = null;
        setInteriorPatchPending(false);
        setInteriorInsertPending(false);
        setInteriorEditNotice("The artboard stopped answering. The change was not saved; try it again.");
        requestInteriorSnapshot();
      }, INTERIOR_BRIDGE_TIMEOUT_MS);
      pendingOpRef.current.set(requestId, { ops, timer });
    },
    [requestInteriorSnapshot],
  );
  const requestInteriorPatch = useCallback(
    (nodeId: string, ops: readonly InteriorPatchOp[]) => {
      const channel = interiorChannel.current;
      const digest = interiorSnapshotRef.current?.digest ?? null;
      if (channel === null || digest === null) {
        setInteriorPatchRefusal("stale");
        requestInteriorSnapshot();
        return;
      }
      const request = interiorPatchRequestOf(nodeId, digest, ops);
      if (request === null) {
        setInteriorPatchRefusal("invalid-edit");
        return;
      }
      interiorSeq.current += 1;
      const requestId = interiorRequestIdOf("patch", interiorSeq.current);
      interiorPatchPendingRef.current = requestId;
      setInteriorPatchPending(true);
      setInteriorPatchRefusal(null);
      track(requestId, [{ kind: "patch", nodeId, ops }]);
      channel.patch(requestId, request);
    },
    [requestInteriorSnapshot, track],
  );
  const requestInteriorMove = useCallback(
    (request: InteriorMoveRequest) => {
      const channel = interiorChannel.current;
      if (channel === null) return;
      interiorSeq.current += 1;
      const requestId = interiorRequestIdOf("move", interiorSeq.current);
      interiorMovePending.current = requestId;
      setInteriorMoveRefusal(null);
      track(requestId, [{ kind: "move", nodeId: request.nodeId, parentId: request.parentId, index: request.index }]);
      channel.move(requestId, request);
    },
    [track],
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
  const beginTextEdit = useCallback((hit: InteriorHitTest) => {
    const channel = interiorChannel.current;
    const view = interiorView.current;
    if (channel === null || view.frameId === null) return;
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
  }, []);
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
            setInteriorEditNotice("This text is too large to keep its formatting. It is saved as plain text.");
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
        const ops = take(reply.requestId);
        interiorPatchPendingRef.current = null;
        setInteriorPatchPending(false);
        setInteriorPatchRefusal(null);
        setInteriorEditNotice(null);
        if (ops !== null && (reply.kind === "patched" || reply.changed)) emit(ops);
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
          setInteriorPatchRefusal(null);
        }
        return;
      }
      if (reply.kind === "structured") {
        if (interiorInsertIdRef.current !== reply.requestId) return;
        const structuredOps = take(reply.requestId);
        if (structuredOps !== null) emit(structuredOps);
        interiorInsertIdRef.current = null;
        interiorInsertNodeRef.current = reply.nodeId;
        setInteriorInsertPending(false);
        requestInteriorSnapshot();
        return;
      }
      if (reply.kind === "inserted") {
        if (interiorInsertIdRef.current !== reply.requestId) return;
        const insertedOps = take(reply.requestId);
        if (insertedOps !== null) emit(insertedOps);
        interiorInsertIdRef.current = null;
        interiorInsertNodeRef.current = reply.nodeId;
        setInteriorInsertPending(false);
        requestInteriorSnapshot();
        return;
      }
      if (reply.kind === "move") {
        if (interiorMovePending.current === reply.requestId) interiorMovePending.current = null;
        const movedOps = take(reply.requestId);
        if (!reply.changed) return;
        if (movedOps !== null) emit(movedOps);
        setInteriorSelection((current) => interiorMovedSelectionOf(current, reply.nodeId));
        setInteriorMoveRefusal(null);
        requestInteriorSnapshot();
        return;
      }
      if (reply.kind === "error") {
        take(reply.requestId);
        const pendingText = interiorTextRef.current;
        if (pendingText !== null && pendingText.requestId === reply.requestId) {
          interiorTextRef.current = null;
          setInteriorText(null);
          interiorTextOpenedRef.current = null;
          setInteriorEditNotice("That element cannot be edited as text.");
        }
        const wasInsert = interiorInsertIdRef.current === reply.requestId;
        if (wasInsert) {
          interiorInsertIdRef.current = null;
          interiorInsertNodeRef.current = null;
          setInteriorInsertPending(false);
          setInteriorEditNotice("That element could not be added.");
        }
        const wasMove = interiorMovePending.current === reply.requestId;
        if (wasMove) {
          interiorMovePending.current = null;
          setInteriorMoveRefusal(interiorMoveRefusalOf(reply.reason));
        }
        const wasPatch = interiorPatchPendingRef.current === reply.requestId;
        if (wasPatch) {
          interiorPatchPendingRef.current = null;
          setInteriorPatchPending(false);
          setInteriorPatchRefusal(reply.reason);
        }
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
      setInteriorSelection(hit === null ? null : { frameId: view.frameId, pageId: view.pageId, hit });
      setInteriorPatchRefusal(null);
      if (hit === null) {
        holdInteriorSnapshot(null);
        setInteriorSnapshotFrame(null);
      } else requestInteriorSnapshot();
    },
    [beginTextEdit, holdInteriorSnapshot, requestInteriorSnapshot, resolveInteriorDrop],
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
      setInteriorEditNotice("The artboard stopped answering. The text edit was not saved; try it again.");
      requestInteriorSnapshot();
    }, INTERIOR_BRIDGE_TIMEOUT_MS);
  }, [requestInteriorSnapshot, syncPendingTextStopFrames]);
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

  return {
    stopInteriorText,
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
    interiorPatchRefusal,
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
    requestInteriorMove,
    beginTextEdit,
    onInteriorReply,
  };
}

export type InteriorSession = ReturnType<typeof useInteriorSession>;
