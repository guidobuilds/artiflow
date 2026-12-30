import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ArtboardInteraction } from "../artboard-interaction.ts";
import {
  INTERIOR_BRIDGE_TIMEOUT_MS,
  interiorEditingIn,
  interiorInsertedSelectionOf,
  interiorMoveRefusalOf,
  interiorFollowedSelectionOf,
  interiorMeasuredSelectionOf,
  interiorMovedSelectionOf,
  interiorPatchRequestOf,
  interiorRequestIdOf,
  interiorHitSelectsArtboard,
  interiorRequestKindOf,
  interiorSnapshotNodeAt,
  interiorTextSessionIdOf,
  type InteriorBridgeChannel,
  type InteriorBridgeReply,
  type InteriorPoint,
  type InteriorRemovalOp,
  type InteriorSelection,
  type InteriorTextEdit,
  type InteriorTextOrigin,
  type InteriorView,
} from "../interior-selection.ts";
import { ARTBOARD_OP_CONTENT_MAX_BYTES, type ArtboardOp } from "@artiflow/domain/artboard-edits";
import { interiorSnapshotTrustedOf } from "../interior-comments.ts";
import { elementTargetNameOf } from "../inspector/selection-name.ts";
import { frameHtmlOf, type SceneFrame } from "@artiflow/domain/scene";
import type {
  InteriorFailure,
  InteriorHitTest,
  InteriorNode,
  InteriorSnapshot,
} from "@artiflow/domain/interior-protocol";
import type { InteriorTextState } from "@artiflow/domain/interior-text";
import {
  interiorInlineStyleOf,
  interiorStyleDeclarationsOf,
  type InteriorPatchOp,
} from "@artiflow/domain/interior-edit";
import {
  interiorBorderOf,
  interiorColorText,
  interiorFillOf,
  interiorLayoutOf,
  interiorOpacityOf,
  interiorPaddingOf,
  interiorRadiusOf,
  interiorShadowOf,
  interiorTextStyleOf,
  type InteriorValue,
  type InteriorValueSource,
} from "@artiflow/domain/interior-values";
import type { InteriorStructureOp } from "@artiflow/domain/interior-insert";
import {
  interiorDropPlacementOf,
  interiorMoveTargetOf,
  interiorNodeAcceptsChildrenOf,
  interiorNodeOf,
  type InteriorMoveRequest,
} from "@artiflow/domain/interior-move";
import { interiorEditHistoryStep, type InteriorHistoryQueue } from "../interior-edit-history.ts";
import type { InteriorHistoryStep } from "./useSceneHistory.ts";
import { createPropertyEdits, type PropertyEdits } from "../property-edits.ts";
import {
  type InteriorEnqueueResult,
  type InteriorRemovalHandle,
  type InteriorRemovalRecorder,
} from "./useInteriorRemovals.ts";

export const INTERIOR_EDIT_TIMEOUT = "The artboard stopped answering. The change was not saved; try it again.";

export const interiorLeftIssueNoticeOf = (name: string, reason: InteriorFailure | "timeout" | "changed"): string =>
  `${name}: the change was not saved. ${reason === "missing-node" ? "That element is no longer in the artboard." : "Select it and try again."}`;

type FocusNode = {
  readonly isConnected: boolean;
  readonly disabled?: boolean;
  closest(selector: string): unknown;
  focus(options?: { readonly preventScroll?: boolean }): void;
};

type FocusDocument = {
  readonly activeElement: unknown;
  readonly body: unknown;
  querySelector(selector: string): FocusNode | null;
  addEventListener(type: string, listener: (event: { readonly target: unknown }) => void, capture?: boolean): void;
  removeEventListener(type: string, listener: (event: { readonly target: unknown }) => void, capture?: boolean): void;
};

const focusDocumentOf = (): FocusDocument | null => {
  const candidate = (globalThis as { readonly document?: unknown }).document;
  return typeof candidate === "object" && candidate !== null ? (candidate as FocusDocument) : null;
};

const savedValueText = <T>(value: InteriorValue<T>, format: (item: T) => string, missing: string): string => {
  if (value.state === "unsupported") return value.label;
  if (value.state === "none") return missing;
  return format(value.value);
};

const declaredValueOf = (inline: string, property: string): string | null => {
  for (const part of interiorStyleDeclarationsOf(inline)) {
    const separator = part.indexOf(":");
    if (separator <= 0) continue;
    const name = part.slice(0, separator).trim().toLowerCase();
    if (name !== property) continue;
    const value = part.slice(separator + 1).trim();
    return value === "" ? null : value;
  }
  return null;
};

const savedPropertyTextOf = (
  node: InteriorNode | null,
  inline: string,
  property: string,
  fallback = "",
  devicePixelRatio?: number,
): string => {
  const source: InteriorValueSource = {
    styles: node?.styles ?? {},
    inline,
    ...(devicePixelRatio === undefined ? {} : { devicePixelRatio }),
  };
  if (property === "opacity") return savedValueText(interiorOpacityOf(source), (value) => `${value}%`, "100%");
  if (property === "background-color") return savedValueText(interiorFillOf(source), interiorColorText, "None");
  if (property === "border-width" || property === "border-style" || property === "border-color")
    return savedValueText(
      interiorBorderOf(source),
      (value) => `${value.width}px ${value.style} ${interiorColorText(value.color)}`,
      "None",
    );
  if (property === "border-radius")
    return savedValueText(
      interiorRadiusOf(source),
      (value) => {
        const values = [value.topLeft, value.topRight, value.bottomRight, value.bottomLeft];
        return values.every((entry) => entry === values[0]) ? `${value.topLeft}px` : "Mixed";
      },
      "0px",
    );
  if (property === "box-shadow")
    return savedValueText(
      interiorShadowOf(source),
      (value) => `${value.x}px ${value.y}px ${value.blur}px ${interiorColorText(value.color)}`,
      "None",
    );
  if (property === "width" || property === "height") {
    const declared = declaredValueOf(inline, property);
    if (declared !== null) return declared;
    if (node === null) return fallback;
    return `${Math.round(property === "width" ? node.box.width : node.box.height)}px`;
  }
  if (property.startsWith("padding-")) {
    const side = property.slice("padding-".length) as keyof ReturnType<typeof interiorPaddingOf>;
    return savedValueText(interiorPaddingOf(source)[side], (value) => `${value}px`, "0px");
  }
  if (
    property === "gap" ||
    property === "flex-direction" ||
    property === "align-items" ||
    property === "justify-content"
  ) {
    const layout = interiorLayoutOf(source);
    if (property === "gap") return savedValueText(layout.gap, (value) => `${value}px`, "0px");
    if (property === "flex-direction") return savedValueText(layout.direction, (value) => value, "");
    if (property === "align-items") return savedValueText(layout.align, (value) => value, "");
    return savedValueText(layout.justify, (value) => value, "");
  }
  if (property === "font-size" || property === "font-weight" || property === "color" || property === "text-align") {
    const style = interiorTextStyleOf(source);
    if (property === "font-size") return savedValueText(style.size, (value) => `${value}px`, "16px");
    if (property === "font-weight") return savedValueText(style.weight, (value) => value, "400");
    if (property === "color") return savedValueText(style.color, interiorColorText, "None");
    return savedValueText(style.align, (value) => value, "left");
  }
  return declaredValueOf(inline, property) ?? node?.styles[property] ?? fallback;
};

export type InteriorEditTarget = {
  readonly frameId: string;
  readonly nodeId: string;
  readonly name: string;
};

export type InteriorEditMeta = {
  readonly property: string;
  readonly label: string;
  readonly savedText: string;
  readonly savedInline?: string;
  readonly attempted?: unknown;
};

export type InteriorWriteRefusal = {
  readonly frameId: string;
  readonly nodeId: string;
  readonly targetName: string;
  readonly property: string;
  readonly label: string;
  readonly savedText: string;
  readonly savedInline: string;
  readonly reason: string;
  readonly stage: "bridge" | "server";
  readonly ops?: readonly InteriorPatchOp[];
  readonly attempted?: unknown;
};

export type InteriorOpResult = {
  readonly settled?: Promise<boolean>;
  readonly outcome?: Promise<"saved" | "conflict" | "dropped">;
  readonly digest?: Promise<string | null>;
  readonly baseDigest?: Promise<string | null>;
  readonly failure?: Promise<{ readonly code: string | null; readonly frameId?: string }>;
};

type SavedEdit = {
  readonly frameId: string;
  readonly nodeId: string;
  readonly targetName: string;
  readonly property: string;
  readonly label: string;
  savedText: string;
  savedInline: string;
  readonly ops: readonly InteriorPatchOp[];
};

type WriteTracking = {
  saved: SavedEdit;
  ops: ArtboardOp[];
  discarded: boolean;
  history?: HistoryPlan;
};

type HistoryPlan =
  | {
      readonly kind: "property";
      readonly before: Readonly<Record<string, string | null>>;
      readonly after: Readonly<Record<string, string | null>>;
    }
  | { readonly kind: "text"; readonly before: string; readonly after: string }
  | { readonly kind: "content"; readonly before: string; readonly after: string; readonly afterText?: string };

type PatchOptions = {
  readonly preview?: boolean;
  readonly edit?: InteriorEditMeta;
  readonly tracking?: WriteTracking;
  readonly history?: HistoryPlan;
  readonly onPreview?: (ok: boolean) => void;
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
  readonly seq?: number;
  readonly preview?: boolean;
  readonly tracking?: WriteTracking;
  readonly history?: HistoryPlan;
  readonly edit?: InteriorEditMeta;
  readonly onPreview?: (ok: boolean) => void;
  readonly removal?: InteriorRemovalHandle;
};

type PendingRead = {
  readonly frameId: string;
  readonly sourceKey: string | null;
  readonly nonce: string | null;
  readonly late: boolean;
  readonly seq: number;
};

type QueuedPatch = {
  readonly target: InteriorEditTarget;
  readonly ops: readonly InteriorPatchOp[];
  readonly content?: string;
  readonly preview?: boolean;
  readonly tracking?: WriteTracking;
  readonly history?: HistoryPlan;
  readonly edit?: InteriorEditMeta;
  readonly onPreview?: (ok: boolean) => void;
};

type BridgeEditRequest =
  | { readonly kind: "patch"; readonly ops: readonly InteriorPatchOp[] }
  | { readonly kind: "content"; readonly html: string };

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
  recordInteriorStep,
  canEditFrame,
  historyQueue,
  onRetryWrite,
  onDiscardFailedWrite,
  focusCanvas,
  removals,
  onUseSavedConflict,
}: {
  interiorKey: string | null;
  frame: SceneFrame | null;
  artboardView: { frameId: string | null; pageId: string | null };
  interaction: ArtboardInteraction | null;
  writesSettled: boolean;
  onInteriorOp?: (
    ops: readonly ArtboardOp[],
    fallback?: readonly ArtboardOp[] | null,
    frameId?: string,
    name?: string,
    options?: { readonly recorded?: boolean },
  ) => InteriorOpResult | void;
  onLockedAttempt?: () => void;
  frameOf?: (frameId: string) => SceneFrame | null;
  recordInteriorStep?: (step: InteriorHistoryStep) => void;
  canEditFrame?: (frameId: string) => boolean;
  historyQueue?: InteriorHistoryQueue;
  onRetryWrite?: () => void | Promise<void>;
  onDiscardFailedWrite?: (options?: { readonly hold?: boolean }) => {
    readonly ops: readonly ArtboardOp[];
    readonly frameId: string;
  } | null;
  focusCanvas?: () => void;
  removals?: InteriorRemovalRecorder;
  onUseSavedConflict?: () => void;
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
  const freshDigestSeqRef = useRef(0);
  const snapshotFrameRef = useRef<string | null>(null);
  const [interiorWriteRefusal, setInteriorWriteRefusal] = useState<InteriorWriteRefusal | null>(null);
  const interiorWriteRefusalRef = useRef<InteriorWriteRefusal | null>(null);
  const savedConflictRef = useRef<InteriorWriteRefusal | null>(null);
  const savedRecordsRef = useRef(new Map<string, SavedEdit>());
  const writeTrackingsRef = useRef(new Set<WriteTracking>());
  const optimisticInlineRef = useRef(new Map<string, string>());
  const optimisticTextRef = useRef(new Map<string, string>());
  const [propertyEdits] = useState<PropertyEdits>(createPropertyEdits);
  const [interiorSelection, setInteriorSelection] = useState<InteriorSelection | null>(null);
  const interiorSelectionRef = useRef<InteriorSelection | null>(null);
  interiorSelectionRef.current = interiorSelection;
  const pendingSelectionRestoreRef = useRef<InteriorSelection | null>(null);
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
        readonly origin: InteriorTextOrigin | undefined;
        readonly restoreFocus: boolean;
      }
    >(),
  );
  const textStopWaiters = useRef(new Map<string, Set<() => void>>());
  const interiorTextOpenedRef = useRef<InteriorTextState | null>(null);
  const emitOpRef = useRef(onInteriorOp);
  useEffect(() => {
    emitOpRef.current = onInteriorOp;
  }, [onInteriorOp]);
  const recordStepRef = useRef(recordInteriorStep);
  recordStepRef.current = recordInteriorStep;
  const canEditFrameRef = useRef(canEditFrame);
  canEditFrameRef.current = canEditFrame;
  const historyQueueRef = useRef(historyQueue);
  historyQueueRef.current = historyQueue;
  const onRetryWriteRef = useRef(onRetryWrite);
  onRetryWriteRef.current = onRetryWrite;
  const onDiscardFailedWriteRef = useRef(onDiscardFailedWrite);
  onDiscardFailedWriteRef.current = onDiscardFailedWrite;
  const onUseSavedConflictRef = useRef(onUseSavedConflict);
  onUseSavedConflictRef.current = onUseSavedConflict;
  const focusCanvasRef = useRef(focusCanvas);
  focusCanvasRef.current = focusCanvas;
  const pendingTextFocusRef = useRef<{
    readonly origin: InteriorTextOrigin | undefined;
    readonly snapshot: InteriorSnapshot | null;
  } | null>(null);
  const textFocusWaiting = (): boolean => {
    const doc = focusDocumentOf();
    if (doc === null) return false;
    const active = doc.activeElement;
    if (active === null || active === doc.body) return true;
    return (
      typeof active === "object" && active !== null && (active as { readonly tagName?: unknown }).tagName === "IFRAME"
    );
  };
  const restoreTextFocus = useCallback((origin: InteriorTextOrigin | undefined) => {
    const doc = focusDocumentOf();
    if (doc === null) return;
    if (origin?.kind === "properties") {
      const element = origin.element as unknown as FocusNode | null;
      if (element !== null && element.isConnected && element.disabled !== true && element.closest("[inert]") === null) {
        element.focus({ preventScroll: true });
        return;
      }
    }
    const focus = focusCanvasRef.current;
    if (focus !== undefined) {
      focus();
      return;
    }
    doc.querySelector(".canvas-stage")?.focus({ preventScroll: true });
  }, []);
  const scheduleTextFocus = useCallback(
    (origin: InteriorTextOrigin | undefined, waitForSnapshot: boolean) => {
      if (!waitForSnapshot) {
        restoreTextFocus(origin);
        return;
      }
      const pending = { origin, snapshot: interiorSnapshotRef.current };
      pendingTextFocusRef.current = pending;
      setTimeout(() => {
        if (pendingTextFocusRef.current !== pending) return;
        pendingTextFocusRef.current = null;
        if (textFocusWaiting()) restoreTextFocus(pending.origin);
      }, INTERIOR_BRIDGE_TIMEOUT_MS);
    },
    [restoreTextFocus],
  );
  useEffect(() => {
    const pending = pendingTextFocusRef.current;
    if (pending === null || interiorSnapshot === pending.snapshot) return;
    pendingTextFocusRef.current = null;
    if (textFocusWaiting()) restoreTextFocus(pending.origin);
  }, [interiorSnapshot, restoreTextFocus]);
  const refusalState = useCallback((next: InteriorWriteRefusal | null) => {
    interiorWriteRefusalRef.current = next;
    setInteriorWriteRefusal(next);
  }, []);
  const savedKeyOf = (frameId: string, nodeId: string, property: string): string =>
    `${frameId}\u0000${nodeId}\u0000${property}`;
  const inlineKeyOf = (frameId: string, nodeId: string): string => `${frameId}\u0000${nodeId}`;
  const declarationsOf = (inline: string): Map<string, string> => {
    const map = new Map<string, string>();
    for (const part of interiorStyleDeclarationsOf(inline)) {
      const separator = part.indexOf(":");
      if (separator <= 0) continue;
      const name = part.slice(0, separator).trim().toLowerCase();
      const value = part.slice(separator + 1).trim();
      if (name !== "" && value !== "") map.set(name, value);
    }
    return map;
  };
  const patchHistoryOf = (target: InteriorEditTarget, ops: readonly InteriorPatchOp[]): HistoryPlan | undefined => {
    const key = inlineKeyOf(target.frameId, target.nodeId);
    const node = interiorSnapshotNodeAt(interiorSnapshotRef.current, target.nodeId);
    const textOp = ops.find((op): op is { readonly kind: "text"; readonly value: string } => op.kind === "text");
    if (textOp !== undefined) {
      const textBefore = optimisticTextRef.current.get(key) ?? node?.text ?? "";
      return { kind: "text", before: textBefore, after: textOp.value };
    }
    const inlineOps = ops.filter(
      (op): op is { readonly kind: "inline-style"; readonly name: string; readonly value: string | null } =>
        op.kind === "inline-style",
    );
    if (inlineOps.length === 0) return undefined;
    const inlineBefore = optimisticInlineRef.current.get(key) ?? node?.inline ?? "";
    const before = declarationsOf(inlineBefore);
    const beforeRecord: Record<string, string | null> = {};
    const afterRecord: Record<string, string | null> = {};
    for (const op of inlineOps) {
      beforeRecord[op.name] = before.get(op.name) ?? null;
      afterRecord[op.name] = op.value;
    }
    return { kind: "property", before: beforeRecord, after: afterRecord };
  };
  const savedAfterOf = (
    tracking: WriteTracking,
    plan: HistoryPlan,
  ): { readonly savedInline: string; readonly savedText: string } => {
    if (plan.kind === "text") return { savedInline: tracking.saved.savedInline, savedText: plan.after };
    if (plan.kind === "content")
      return { savedInline: tracking.saved.savedInline, savedText: plan.afterText ?? tracking.saved.savedText };
    const inlineOps = tracking.ops
      .flatMap((op) => (op.kind === "patch" ? op.ops : []))
      .filter(
        (op): op is { readonly kind: "inline-style"; readonly name: string; readonly value: string | null } =>
          op.kind === "inline-style",
      );
    const savedInline = interiorInlineStyleOf(tracking.saved.savedInline, inlineOps);
    const savedText = savedPropertyTextOf(null, savedInline, tracking.saved.property, tracking.saved.savedText);
    return { savedInline, savedText };
  };
  const markTrackingDiscarded = (
    discarded: { readonly ops: readonly ArtboardOp[]; readonly frameId: string } | null,
  ) => {
    if (discarded === null) return;
    for (const tracking of writeTrackingsRef.current) {
      if (tracking.saved.frameId !== discarded.frameId) continue;
      const same =
        tracking.ops.some((op) => discarded.ops.includes(op)) ||
        JSON.stringify(tracking.ops) === JSON.stringify(discarded.ops);
      if (same) tracking.discarded = true;
    }
  };
  const settleTracking = (tracking: WriteTracking, result: InteriorOpResult | void) => {
    if (result === undefined) return;
    const fail = (reason: string) => {
      if (tracking.discarded) return;
      const saved = tracking.saved;
      refusalState({
        frameId: saved.frameId,
        nodeId: saved.nodeId,
        targetName: saved.targetName,
        property: saved.property,
        label: saved.label,
        savedText: saved.savedText,
        savedInline: saved.savedInline,
        reason,
        stage: "server",
        ops: saved.ops,
      });
    };
    const save = () => {
      if (tracking.discarded) return;
      const key = savedKeyOf(tracking.saved.frameId, tracking.saved.nodeId, tracking.saved.property);
      if (tracking.history !== undefined) {
        const after = savedAfterOf(tracking, tracking.history);
        tracking.saved.savedText = after.savedText;
        tracking.saved.savedInline = after.savedInline;
        for (const other of writeTrackingsRef.current) {
          if (other === tracking || other.discarded) continue;
          if (savedKeyOf(other.saved.frameId, other.saved.nodeId, other.saved.property) !== key) continue;
          other.saved = { ...other.saved, ...after };
        }
      }
      savedRecordsRef.current.delete(key);
      const current = interiorWriteRefusalRef.current;
      if (
        current !== null &&
        current.frameId === tracking.saved.frameId &&
        current.nodeId === tracking.saved.nodeId &&
        current.property === tracking.saved.property
      )
        refusalState(null);
    };
    result.failure?.then(
      (info) => fail(info.code ?? "refused"),
      () => fail("refused"),
    );
    if (result.outcome !== undefined) {
      result.outcome.then(
        (outcome) => {
          if (outcome === "saved") save();
          else fail(outcome);
        },
        () => fail("refused"),
      );
    } else if (result.settled !== undefined) {
      result.settled.then(
        (ok) => {
          if (ok) save();
          else fail("refused");
        },
        () => fail("refused"),
      );
    }
    writeTrackingsRef.current.add(tracking);
  };
  const recordHistoryWrite = (
    target: InteriorEditTarget,
    nodeId: string,
    plan: HistoryPlan,
    result: InteriorOpResult | void,
  ) => {
    if (plan === undefined) return;
    if (result === undefined) return;
    const record = recordStepRef.current;
    const queue = historyQueueRef.current;
    if (record === undefined || queue === undefined) return;
    const step = interiorEditHistoryStep({
      frameId: target.frameId,
      nodeId,
      queue,
      name: target.name,
      settled: result.settled,
      canEditFrame: canEditFrameRef.current,
      digest: result.digest ?? null,
      beforeDigest: result.baseDigest ?? null,
      ...(plan.kind === "property"
        ? { kind: "property" as const, before: plan.before, after: plan.after }
        : plan.kind === "content"
          ? { kind: "content" as const, before: plan.before, after: plan.after }
          : { kind: "text" as const, before: plan.before, after: plan.after }),
    });
    record(step);
  };
  const updateOptimistic = (frameId: string, nodeId: string, artboardOps: readonly ArtboardOp[]) => {
    let inline = optimisticInlineRef.current.get(inlineKeyOf(frameId, nodeId));
    let text = optimisticTextRef.current.get(inlineKeyOf(frameId, nodeId));
    let changed = false;
    for (const op of artboardOps) {
      if (op.kind !== "patch" || op.nodeId !== nodeId) continue;
      for (const patchOp of op.ops) {
        if (patchOp.kind === "inline-style") changed = true;
        if (patchOp.kind === "text") {
          text = patchOp.value;
          optimisticTextRef.current.set(inlineKeyOf(frameId, nodeId), patchOp.value);
        }
      }
      if (op.ops.some((patchOp) => patchOp.kind === "inline-style")) {
        inline = interiorInlineStyleOf(inline ?? "", op.ops);
        optimisticInlineRef.current.set(inlineKeyOf(frameId, nodeId), inline);
      }
    }
    if (!changed && text === undefined) return;
  };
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
  const cancelPendingRemovals = useCallback((): void => {
    for (const [requestId, entry] of pendingOpRef.current) {
      if (entry.removal === undefined) continue;
      clearTimeout(entry.timer);
      pendingOpRef.current.delete(requestId);
      entry.removal.cancel();
    }
  }, []);
  useEffect(() => {
    holdInteriorSnapshot(null);
    setInteriorSnapshotFrame(null);
    setInteriorSnapshotSource(null);
    setInteriorSavedDigest(null);
    cancelPendingRemovals();
    for (const [requestId, pending] of pendingSnapshotFrameRef.current) {
      if (interiorKey === null || pending.sourceKey !== interiorKey) pendingSnapshotFrameRef.current.delete(requestId);
    }
    const retained = pendingSelectionRestoreRef.current;
    if (retained !== null && retained.frameId !== frameIdRef.current) pendingSelectionRestoreRef.current = null;
    setInteriorSelection(null);
    setInteriorReadFailure(null);
    setInteriorExport({ pending: false, notice: null, error: null });
    setInteriorEditNotice(null);
    refusalState(null);
    savedRecordsRef.current = new Map();
    writeTrackingsRef.current = new Set();
    optimisticInlineRef.current = new Map();
    optimisticTextRef.current = new Map();
    freshDigestSeqRef.current = 0;
  }, [interiorKey, holdInteriorSnapshot, refusalState, cancelPendingRemovals]);
  useEffect(() => () => cancelPendingRemovals(), [cancelPendingRemovals]);
  const artboardFrame = frame !== null && frameHtmlOf(frame) !== null ? frame : null;
  const interiorEditing = artboardFrame !== null && interiorEditingIn(artboardView, interaction);
  useEffect(() => {
    cancelPendingRemovals();
    interiorView.current = { frameId: artboardView.frameId, pageId: artboardView.pageId };
    interiorHoverId.current = null;
    interiorHoverAt.current = null;
    interiorPressPoint.current = null;
    interiorEditHit.current = null;
    interiorSelectHit.current = null;
    interiorTextRef.current = null;
    interiorInsertIdRef.current = null;
    interiorInsertNodeRef.current = null;
    pendingSelectionRestoreRef.current = null;
    setInteriorInsertPending(false);
    setInteriorSelection(null);
    setInteriorHover(null);
    setInteriorText(null);
  }, [artboardView.frameId, artboardView.pageId, cancelPendingRemovals]);
  useEffect(() => {
    interiorHoverId.current = null;
    interiorHoverAt.current = null;
    interiorEditHit.current = null;
    interiorTextRef.current = null;
    setInteriorHover(null);
    setInteriorText(null);
  }, [interaction]);
  const emit = useCallback(
    (
      ops: readonly ArtboardOp[],
      fallback: readonly ArtboardOp[] | null = null,
      frameId?: string,
      name?: string,
      options?: { readonly recorded?: boolean },
    ): InteriorOpResult | void => {
      if (ops.length === 0) return undefined;
      const targetFrame = frameId ?? interiorView.current.frameId;
      if (lockedInteriorFrame(targetFrame)) return undefined;
      return emitOpRef.current?.(ops, fallback, frameId, name, options);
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
    (entry: PendingOp | null): InteriorOpResult | void => {
      if (entry === null) return undefined;
      const queued = emit(
        entry.ops,
        null,
        entry.frameId ?? undefined,
        entry.target?.name,
        entry.target === null && entry.removal === undefined ? undefined : { recorded: true },
      );
      entry.removal?.queued(queued as InteriorEnqueueResult | undefined);
      return queued;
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
        if (entry.preview === true) {
          take(requestId);
          entry.onPreview?.(false);
        } else settle(take(requestId));
        if (interiorPatchPendingRef.current !== requestId) continue;
        interiorPatchPendingRef.current = null;
        setInteriorPatchPending(null);
      }
      const queued = queuedPatchesRef.current;
      queuedPatchesRef.current = queued.filter((entry) => !leaving(entry.target.frameId));
      for (const entry of queued)
        if (leaving(entry.target.frameId)) {
          if (entry.preview === true) {
            entry.onPreview?.(false);
            continue;
          }
          if (entry.content !== undefined) continue;
          const result = emit(
            [{ kind: "patch", nodeId: entry.target.nodeId, ops: entry.ops }],
            null,
            entry.target.frameId,
            entry.target.name,
            { recorded: true },
          );
          if (entry.tracking !== undefined) settleTracking(entry.tracking, result);
          if (entry.history !== undefined) recordHistoryWrite(entry.target, entry.target.nodeId, entry.history, result);
        }
    },
    [emit, settle, take],
  );
  useLayoutEffect(() => {
    settlePatches((frameId) => frameId !== artboardView.frameId);
  }, [artboardView.frameId, settlePatches]);
  const forgetInteriorEdits = useCallback(() => {
    propertyEdits.discard();
    for (const entry of queuedPatchesRef.current) entry.onPreview?.(false);
    queuedPatchesRef.current = [];
    for (const [requestId, entry] of pendingOpRef.current) {
      if (entry.target !== null) {
        take(requestId);
        entry.onPreview?.(false);
      } else if (entry.removal !== undefined) take(requestId)?.removal?.cancel();
    }
    for (const tracking of writeTrackingsRef.current) tracking.discarded = true;
    interiorPatchPendingRef.current = null;
    setInteriorPatchPending(null);
    refusalState(null);
    savedRecordsRef.current = new Map();
  }, [propertyEdits, refusalState, take]);
  const lockedFrameId = frame !== null && frame.locked === true ? frame.id : null;
  useEffect(() => {
    if (lockedFrameId === null) return;
    propertyEdits.discard();
    for (const entry of queuedPatchesRef.current) if (entry.target.frameId === lockedFrameId) entry.onPreview?.(false);
    queuedPatchesRef.current = queuedPatchesRef.current.filter((entry) => entry.target.frameId !== lockedFrameId);
    for (const [requestId, entry] of pendingOpRef.current) {
      if (entry.target === null || entry.target.frameId !== lockedFrameId) continue;
      take(requestId);
      entry.onPreview?.(false);
      if (interiorPatchPendingRef.current !== requestId) continue;
      interiorPatchPendingRef.current = null;
      setInteriorPatchPending(null);
    }
    refusalState(null);
  }, [lockedFrameId, propertyEdits, refusalState, take]);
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
      if (
        !pending.late &&
        pending.frameId === frameId &&
        pending.sourceKey === stampKey &&
        pending.nonce === nonce &&
        pending.seq >= freshDigestSeqRef.current
      )
        return;
    }
    interiorSeq.current += 1;
    const seq = interiorSeq.current;
    const requestId = interiorRequestIdOf("snapshot", seq);
    pendingSnapshotFrameRef.current.set(requestId, { frameId, sourceKey: stampKey, nonce, late: false, seq });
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
    (
      requestId: string,
      ops: readonly ArtboardOp[],
      target: InteriorEditTarget | null = null,
      extra: {
        readonly seq?: number;
        readonly preview?: boolean;
        readonly tracking?: WriteTracking;
        readonly history?: HistoryPlan;
        readonly edit?: InteriorEditMeta;
        readonly onPreview?: (ok: boolean) => void;
        readonly removal?: InteriorRemovalHandle;
      } = {},
    ) => {
      const frameId = target?.frameId ?? interiorView.current.frameId;
      const timer = setTimeout(() => {
        if (!pendingOpRef.current.has(requestId)) return;
        pendingOpRef.current.delete(requestId);
        extra.removal?.cancel();
        if (interiorPatchPendingRef.current === requestId) {
          interiorPatchPendingRef.current = null;
          setInteriorPatchPending(null);
        }
        if (extra.preview === true) {
          extra.onPreview?.(false);
          sendQueuedRef.current();
          requestInteriorSnapshot();
          return;
        }
        if (target !== null) {
          setInteriorEditIssue({ target, reason: "timeout" });
          if (extra.tracking !== undefined) {
            const saved = extra.tracking.saved;
            refusalState({
              frameId: saved.frameId,
              nodeId: saved.nodeId,
              targetName: saved.targetName,
              property: saved.property,
              label: saved.label,
              savedText: saved.savedText,
              savedInline: saved.savedInline,
              reason: "timeout",
              stage: "bridge",
              ops: saved.ops,
              attempted: extra.edit?.attempted,
            });
          }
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
      pendingOpRef.current.set(requestId, { ops, frameId, target, timer, ...extra });
    },
    [noteOnSelection, refusalState, requestInteriorSnapshot],
  );
  const sendPatchRef = useRef<
    (target: InteriorEditTarget, ops: readonly InteriorPatchOp[], options?: PatchOptions) => void
  >(() => undefined);
  const sendBridgeEditRef = useRef<
    (target: InteriorEditTarget, request: BridgeEditRequest, options?: PatchOptions) => void
  >(() => undefined);
  const refuseBridge = (tracking: WriteTracking, reason: string, edit: InteriorEditMeta | undefined) => {
    const saved = tracking.saved;
    refusalState({
      frameId: saved.frameId,
      nodeId: saved.nodeId,
      targetName: saved.targetName,
      property: saved.property,
      label: saved.label,
      savedText: saved.savedText,
      savedInline: saved.savedInline,
      reason,
      stage: "bridge",
      ops: saved.ops,
      attempted: edit?.attempted,
    });
  };
  sendBridgeEditRef.current = (target, request, options = {}) => {
    if (lockedInteriorFrame(target.frameId)) {
      if (options.preview === true) {
        options.onPreview?.(false);
        return;
      }
      onLockedAttemptRef.current?.();
      return;
    }
    const channel = interiorChannel.current;
    const digest = snapshotFrameRef.current === target.frameId ? (interiorSnapshotRef.current?.digest ?? null) : null;
    const current = freshDigestRef.current ?? digest;
    if (options.preview !== true) setInteriorEditIssue(null);
    const artboardOps: ArtboardOp[] =
      request.kind === "patch"
        ? [{ kind: "patch", nodeId: target.nodeId, ops: request.ops }]
        : [{ kind: "content", nodeId: target.nodeId, html: request.html }];
    if (request.kind === "patch" && options.tracking !== undefined) options.tracking.ops = artboardOps;
    if (frameIdRef.current !== target.frameId) {
      settlePatches((frameId) => frameId === target.frameId);
      if (request.kind === "content" || options.preview === true) {
        options.onPreview?.(false);
        return;
      }
      const patch = current === null ? null : interiorPatchRequestOf(target.nodeId, current, request.ops);
      interiorSeq.current += 1;
      if (patch !== null) channel?.patch(interiorRequestIdOf("patch", interiorSeq.current), patch);
      const result = emit(artboardOps, null, target.frameId, target.name, { recorded: true });
      if (options.tracking !== undefined) settleTracking(options.tracking, result);
      if (options.history !== undefined) recordHistoryWrite(target, target.nodeId, options.history, result);
      return;
    }
    if (interiorPatchPendingRef.current !== null) {
      queuedPatchesRef.current.push({
        target,
        ops: request.kind === "patch" ? request.ops : [],
        content: request.kind === "content" ? request.html : undefined,
        preview: options.preview,
        tracking: options.tracking,
        history: options.history,
        edit: options.edit,
        onPreview: options.onPreview,
      });
      return;
    }
    if (channel === null || current === null) {
      if (options.preview === true) {
        options.onPreview?.(false);
        requestInteriorSnapshot();
        return;
      }
      setInteriorEditIssue({ target, reason: "stale" });
      if (options.tracking !== undefined) refuseBridge(options.tracking, "stale", options.edit);
      requestInteriorSnapshot();
      return;
    }
    if (request.kind === "content") {
      if (channel.content === undefined || !/^[0-9a-f]{16}$/.test(current)) {
        options.onPreview?.(false);
        return;
      }
    }
    const patch = request.kind === "patch" ? interiorPatchRequestOf(target.nodeId, current, request.ops) : null;
    if (request.kind === "patch" && patch === null) {
      if (options.preview === true) {
        options.onPreview?.(false);
        return;
      }
      setInteriorEditIssue({ target, reason: "invalid-edit" });
      if (options.tracking !== undefined) refuseBridge(options.tracking, "invalid-edit", options.edit);
      return;
    }
    interiorSeq.current += 1;
    const seq = interiorSeq.current;
    const requestId = interiorRequestIdOf("patch", seq);
    interiorPatchPendingRef.current = requestId;
    if (options.preview !== true) setInteriorPatchPending(target);
    track(requestId, artboardOps, target, {
      seq,
      preview: options.preview,
      tracking: options.tracking,
      history: options.history,
      edit: options.edit,
      onPreview: options.onPreview,
    });
    if (request.kind === "patch") channel.patch(requestId, patch as NonNullable<typeof patch>);
    else channel.content?.(requestId, { nodeId: target.nodeId, digest: current, html: request.html });
  };
  sendPatchRef.current = (target, ops, options) => sendBridgeEditRef.current(target, { kind: "patch", ops }, options);
  const requestInteriorPatch = useCallback(
    (target: InteriorEditTarget, ops: readonly InteriorPatchOp[], meta?: InteriorEditMeta) => {
      if (lockedInteriorFrame(target.frameId)) {
        onLockedAttemptRef.current?.();
        return;
      }
      const node = interiorSnapshotNodeAt(interiorSnapshotRef.current, target.nodeId);
      const inlineKey = inlineKeyOf(target.frameId, target.nodeId);
      const optimisticInline = optimisticInlineRef.current.get(inlineKey);
      const optimisticText = optimisticTextRef.current.get(inlineKey);
      const inlineBefore = optimisticInline ?? node?.inline ?? "";
      const textBefore = optimisticText ?? node?.text ?? "";
      const textOp = ops.find((op): op is { readonly kind: "text"; readonly value: string } => op.kind === "text");
      const inlineOps = ops.filter(
        (op): op is { readonly kind: "inline-style"; readonly name: string; readonly value: string | null } =>
          op.kind === "inline-style",
      );
      const property = meta?.property ?? (textOp !== undefined ? "text" : (inlineOps[0]?.name ?? "value"));
      const label = meta?.label ?? property;
      const savedInline = meta?.savedInline ?? inlineBefore;
      const savedText =
        meta?.savedText ??
        (textOp !== undefined
          ? textBefore
          : (() => {
              const name = inlineOps[0]?.name;
              if (name === undefined) return "";
              return savedPropertyTextOf(node, inlineBefore, name, "", interiorSnapshotRef.current?.devicePixelRatio);
            })());
      const key = savedKeyOf(target.frameId, target.nodeId, property);
      let saved = savedRecordsRef.current.get(key);
      if (saved === undefined) {
        saved = {
          frameId: target.frameId,
          nodeId: target.nodeId,
          targetName: target.name,
          property,
          label,
          savedText,
          savedInline,
          ops,
        };
        savedRecordsRef.current.set(key, saved);
      } else if (saved.targetName !== target.name) {
        saved = { ...saved, targetName: target.name };
        savedRecordsRef.current.set(key, saved);
      }
      const tracking: WriteTracking = { saved, ops: [], discarded: false };
      const history = patchHistoryOf(target, ops);
      tracking.history = history;
      sendPatchRef.current(target, ops, {
        preview: false,
        edit: meta,
        tracking,
        history,
      });
    },
    [lockedInteriorFrame],
  );
  const sendQueuedRef = useRef<() => void>(() => undefined);
  sendQueuedRef.current = () => {
    const next = queuedPatchesRef.current.shift();
    if (next !== undefined) {
      const request: BridgeEditRequest =
        next.content === undefined ? { kind: "patch", ops: next.ops } : { kind: "content", html: next.content };
      const history =
        next.content === undefined && next.history !== undefined ? patchHistoryOf(next.target, next.ops) : undefined;
      if (next.tracking !== undefined) next.tracking.history = history;
      sendBridgeEditRef.current(next.target, request, {
        preview: next.preview,
        tracking: next.tracking,
        history,
        edit: next.edit,
        onPreview: next.onPreview,
      });
    }
  };
  const restorePreview = useCallback(
    (refusal: InteriorWriteRefusal) => {
      const channel = interiorChannel.current;
      if (channel === null || interiorView.current.frameId !== refusal.frameId) return;
      const savedMap = declarationsOf(refusal.savedInline);
      const node = interiorSnapshotNodeAt(interiorSnapshotRef.current, refusal.nodeId);
      const currentInline =
        optimisticInlineRef.current.get(inlineKeyOf(refusal.frameId, refusal.nodeId)) ?? node?.inline ?? "";
      const currentMap = declarationsOf(currentInline);
      const opNames = (refusal.ops ?? []).filter((op) => op.kind === "inline-style").map((op) => op.name);
      const textAttempt = (refusal.ops ?? []).some((op) => op.kind === "text");
      const target: InteriorEditTarget = {
        frameId: refusal.frameId,
        nodeId: refusal.nodeId,
        name: refusal.targetName,
      };
      if (textAttempt) {
        sendPatchRef.current(target, [{ kind: "text", value: refusal.savedText }], { preview: true });
        return;
      }
      const names = opNames.length > 0 ? new Set(opNames) : new Set<string>([...savedMap.keys(), ...currentMap.keys()]);
      const ops: InteriorPatchOp[] = [];
      for (const name of names) {
        const savedValue = savedMap.get(name) ?? null;
        const currentValue = currentMap.get(name) ?? null;
        if (savedValue !== currentValue) ops.push({ kind: "inline-style", name, value: savedValue });
      }
      if (ops.length === 0) {
        requestInteriorSnapshot();
        return;
      }
      sendPatchRef.current(target, ops, { preview: true });
    },
    [requestInteriorSnapshot],
  );
  const useSavedInteriorValue = useCallback(() => {
    const refusal = interiorWriteRefusalRef.current;
    if (refusal === null) return;
    const conflict = refusal.reason === "conflict";
    const discarded = onDiscardFailedWriteRef.current?.(conflict ? { hold: true } : undefined) ?? null;
    if (discarded !== null) markTrackingDiscarded(discarded);
    else {
      for (const tracking of writeTrackingsRef.current) {
        if (
          tracking.saved.frameId === refusal.frameId &&
          tracking.saved.nodeId === refusal.nodeId &&
          tracking.saved.property === refusal.property
        )
          tracking.discarded = true;
      }
    }
    refusalState(null);
    if (conflict) {
      savedConflictRef.current = refusal;
      onUseSavedConflictRef.current?.();
      return;
    }
    restorePreview(refusal);
  }, [markTrackingDiscarded, refusalState, restorePreview]);
  const restoreSavedInteriorValue = useCallback(() => {
    const refusal = savedConflictRef.current;
    savedConflictRef.current = null;
    if (refusal !== null) restorePreview(refusal);
  }, [restorePreview]);
  const retryInteriorWrite = useCallback(async () => {
    const refusal = interiorWriteRefusalRef.current;
    if (refusal === null) return;
    if (refusal.stage === "server") {
      await onRetryWriteRef.current?.();
      return;
    }
    if (refusal.ops === undefined) return;
    requestInteriorPatch({ frameId: refusal.frameId, nodeId: refusal.nodeId, name: refusal.targetName }, refusal.ops, {
      property: refusal.property,
      label: refusal.label,
      savedText: refusal.savedText,
      savedInline: refusal.savedInline,
      attempted: refusal.attempted,
    });
  }, [requestInteriorPatch]);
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
    (hit: InteriorHitTest, origin: InteriorTextOrigin = { kind: "canvas" }) => {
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
        origin,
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
                origin: pendingStop.origin,
                restoreFocus: pendingStop.restoreFocus,
              }
            : !reply.state.editing && open !== null && open.requestId === reply.requestId
              ? {
                  nodeId: open.hit.id,
                  tag: open.hit.tag,
                  frameId: open.frameId,
                  opened: interiorTextOpenedRef.current,
                  origin: open.origin,
                  restoreFocus: reply.endedBy === "escape",
                }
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
          if (ops.length > 0) {
            const closingFrame = frameOfRef.current?.(closing.frameId) ?? frameRef.current;
            const target: InteriorEditTarget = {
              frameId: closing.frameId,
              nodeId: closing.nodeId,
              name: elementTargetNameOf(
                interiorSnapshotRef.current,
                closing.nodeId,
                closingFrame !== null && closingFrame.id === closing.frameId ? closingFrame.name : null,
              ),
            };
            const node = interiorSnapshotNodeAt(interiorSnapshotRef.current, closing.nodeId);
            const key = savedKeyOf(closing.frameId, closing.nodeId, "text");
            let saved = savedRecordsRef.current.get(key);
            if (saved === undefined) {
              saved = {
                frameId: closing.frameId,
                nodeId: closing.nodeId,
                targetName: target.name,
                property: "text",
                label: "Content",
                savedText: closing.opened?.text ?? "",
                savedInline: node?.inline ?? "",
                ops: [{ kind: "text", value: closing.opened?.text ?? "" }],
              };
              savedRecordsRef.current.set(key, saved);
            }
            const tracking: WriteTracking = { saved, ops: [...ops], discarded: false };
            const hasContent = ops.some((op) => op.kind === "content");
            const hasText = ops.some((op) => op.kind === "patch" && op.ops.some((patchOp) => patchOp.kind === "text"));
            const history: HistoryPlan | undefined = hasContent
              ? {
                  kind: "content",
                  before: closing.opened?.html ?? "",
                  after: reply.state.html,
                  afterText: reply.state.text,
                }
              : hasText
                ? { kind: "text", before: closing.opened?.text ?? "", after: reply.state.text }
                : undefined;
            const result = emit(ops, fallback, closing.frameId, target.name, { recorded: true });
            settleTracking(tracking, result);
            if (history !== undefined) recordHistoryWrite(target, closing.nodeId, history, result);
            updateOptimistic(closing.frameId, closing.nodeId, ops);
          }
          if (closing.restoreFocus)
            scheduleTextFocus(closing.origin, closing.origin?.kind === "properties" && ops.length > 0);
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
      if (reply.kind === "patch") {
        const patched = take(reply.requestId);
        if (patched === null) {
          requestInteriorSnapshot();
          return;
        }
        if (patched.frameId === frameIdRef.current) {
          freshDigestRef.current = reply.digest;
          freshDigestSeqRef.current = Math.max(freshDigestSeqRef.current, patched.seq ?? interiorSeq.current);
          if (patched.frameId !== null && patched.target !== null)
            updateOptimistic(patched.frameId, patched.target.nodeId, patched.ops);
        }
        if (patched.preview === true) {
          patched.onPreview?.(true);
          if (interiorPatchPendingRef.current === reply.requestId) {
            interiorPatchPendingRef.current = null;
            setInteriorPatchPending(null);
            sendQueuedRef.current();
          }
          requestInteriorSnapshot();
          return;
        }
        setInteriorEditNotice(null);
        if (reply.changed) {
          const currentRefusal = interiorWriteRefusalRef.current;
          if (
            currentRefusal !== null &&
            currentRefusal.stage === "bridge" &&
            patched.target !== null &&
            currentRefusal.frameId === patched.target.frameId &&
            currentRefusal.nodeId === patched.target.nodeId &&
            currentRefusal.property === (patched.edit?.property ?? patched.tracking?.saved.property)
          )
            refusalState(null);
          const result = settle(patched);
          if (patched.tracking !== undefined) settleTracking(patched.tracking, result);
          if (patched.history !== undefined && patched.target !== null)
            recordHistoryWrite(patched.target, patched.target.nodeId, patched.history, result);
        }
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
        if (pending.seq < freshDigestSeqRef.current) return;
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
        setInteriorSelection((current) => interiorMeasuredSelectionOf(current, frameId, reply.snapshot));
        const retained = pendingSelectionRestoreRef.current;
        if (retained !== null) {
          pendingSelectionRestoreRef.current = null;
          if (retained.frameId === frameId)
            setInteriorSelection(
              interiorInsertedSelectionOf({ snapshot: reply.snapshot, nodeId: retained.hit.id, view }),
            );
        }
        const insertedNodeId = interiorInsertNodeRef.current;
        if (insertedNodeId === null) return;
        interiorInsertNodeRef.current = null;
        const selection = interiorInsertedSelectionOf({ snapshot: reply.snapshot, nodeId: insertedNodeId, view });
        if (selection !== null) {
          setInteriorSelection(interiorHitSelectsArtboard(selection.hit) ? null : selection);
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
        failed?.removal?.cancel();
        const unread = pendingSnapshotFrameRef.current.get(reply.requestId);
        if (unread !== undefined) {
          pendingSnapshotFrameRef.current.delete(reply.requestId);
          pendingSelectionRestoreRef.current = null;
          setInteriorReading(false);
          setInteriorReadFailure({ frameId: unread.frameId, reason: reply.reason });
          return;
        }
        if (failed?.preview === true) {
          failed.onPreview?.(false);
          if (interiorPatchPendingRef.current === reply.requestId) {
            interiorPatchPendingRef.current = null;
            setInteriorPatchPending(null);
            sendQueuedRef.current();
          }
          requestInteriorSnapshot();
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
        if (failed !== null && failed.target !== null) {
          setInteriorEditIssue({ target: failed.target, reason: reply.reason });
          if (failed.tracking !== undefined) refuseBridge(failed.tracking, reply.reason, failed.edit);
        }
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
      interiorInsertNodeRef.current = null;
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
      restoreTextFocus,
      scheduleTextFocus,
    ],
  );

  const stopInteriorText = useCallback(
    (options?: { readonly restoreFocus?: boolean }) => {
      const editingText = interiorTextRef.current;
      if (editingText === null) return;
      interiorTextRef.current = null;
      setInteriorText(null);
      pendingTextStopsRef.current.set(editingText.requestId, {
        nodeId: editingText.hit.id,
        tag: editingText.hit.tag,
        frameId: editingText.frameId,
        opened: interiorTextOpenedRef.current,
        origin: editingText.origin,
        restoreFocus: options?.restoreFocus === true,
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
    },
    [requestInteriorSnapshot, syncPendingTextStopFrames],
  );
  useEffect(() => {
    if (interiorText === null) return;
    const doc = focusDocumentOf();
    if (doc === null) return;
    const onPointerDown = (event: { readonly target: unknown }) => {
      const target = event.target as { closest?: (selector: string) => unknown } | null;
      if (
        target !== null &&
        typeof target.closest === "function" &&
        target.closest(
          '.canvas-interior[data-kind="text"], [role="toolbar"], [role="dialog"], [role="menu"], [role="listbox"]',
        ) !== null
      )
        return;
      stopInteriorText();
    };
    doc.addEventListener("pointerdown", onPointerDown, true);
    return () => doc.removeEventListener("pointerdown", onPointerDown, true);
  }, [interiorText, stopInteriorText]);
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
        if (entry.preview === true) {
          take(requestId);
          entry.onPreview?.(false);
        } else settle(take(requestId));
        if (interiorPatchPendingRef.current !== requestId) continue;
        interiorPatchPendingRef.current = null;
        setInteriorPatchPending(null);
      }
      const queued = queuedPatchesRef.current;
      queuedPatchesRef.current = queued.filter((entry) => entry.target.frameId !== frameId);
      for (const entry of queued) {
        if (entry.target.frameId !== frameId) continue;
        if (entry.preview === true) {
          entry.onPreview?.(false);
          continue;
        }
        if (entry.content !== undefined) continue;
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
  const retainInteriorSelection = useCallback((selection: InteriorSelection | null) => {
    pendingSelectionRestoreRef.current = selection;
  }, []);

  const followInteriorRemoval = useCallback(
    (frameId: string, op: InteriorRemovalOp) =>
      setInteriorSelection((current) => interiorFollowedSelectionOf(current, frameId, op)),
    [],
  );
  const forgetInteriorElement = useCallback(
    (frameId: string, nodeId: string) => {
      const here = (target: InteriorEditTarget | null) => target?.frameId === frameId && target.nodeId === nodeId;
      const selection = interiorSelectionRef.current;
      const selected = selection !== null && selection.frameId === frameId && selection.hit.id === nodeId;
      if (selected) propertyEdits.discard();
      for (const entry of queuedPatchesRef.current)
        if (here(entry.target)) {
          entry.onPreview?.(false);
          if (entry.tracking !== undefined) entry.tracking.discarded = true;
        }
      queuedPatchesRef.current = queuedPatchesRef.current.filter((entry) => !here(entry.target));
      for (const [requestId, entry] of pendingOpRef.current) {
        const removing =
          entry.removal !== undefined &&
          entry.frameId === frameId &&
          entry.ops[0]?.kind === "remove" &&
          entry.ops[0].nodeId === nodeId;
        if (!here(entry.target) && !removing) continue;
        const taken = take(requestId);
        entry.onPreview?.(false);
        if (entry.tracking !== undefined) entry.tracking.discarded = true;
        if (removing) {
          taken?.removal?.cancel();
          continue;
        }
        if (interiorPatchPendingRef.current !== requestId) continue;
        interiorPatchPendingRef.current = null;
        setInteriorPatchPending(null);
        sendQueuedRef.current();
      }
      for (const tracking of writeTrackingsRef.current) {
        if (tracking.saved.frameId === frameId && tracking.saved.nodeId === nodeId) tracking.discarded = true;
      }
      const savedPrefix = `${frameId}\u0000${nodeId}\u0000`;
      for (const key of savedRecordsRef.current.keys()) {
        if (key.startsWith(savedPrefix)) savedRecordsRef.current.delete(key);
      }
      const currentRefusal = interiorWriteRefusalRef.current;
      if (currentRefusal !== null && currentRefusal.frameId === frameId && currentRefusal.nodeId === nodeId)
        refusalState(null);
      setInteriorEditIssue((current) => (current !== null && here(current.target) ? null : current));
      const editingText = interiorTextRef.current;
      if (editingText !== null && editingText.frameId === frameId && editingText.hit.id === nodeId) {
        interiorTextRef.current = null;
        setInteriorText(null);
      }
      if (selected) clearInteriorSelection();
    },
    [clearInteriorSelection, propertyEdits, refusalState, take],
  );
  const previewWrite = useCallback(
    (input: { readonly frameId: string; readonly ops: readonly ArtboardOp[] }): Promise<boolean> => {
      const channel = interiorChannel.current;
      if (channel === null || interiorView.current.frameId !== input.frameId) return Promise.resolve(false);
      if (channel.loaded !== undefined && !channel.loaded()) return Promise.resolve(false);
      if (input.ops.length === 0) return Promise.resolve(true);
      if (!input.ops.every((op) => op.kind === "patch" || op.kind === "content")) return Promise.resolve(false);
      const run = async (): Promise<boolean> => {
        for (const op of input.ops) {
          if (op.kind !== "patch" && op.kind !== "content") return false;
          const request: BridgeEditRequest =
            op.kind === "patch" ? { kind: "patch", ops: op.ops } : { kind: "content", html: op.html };
          const target: InteriorEditTarget = { frameId: input.frameId, nodeId: op.nodeId, name: "" };
          const ok = await new Promise<boolean>((resolve) => {
            sendBridgeEditRef.current(target, request, { preview: true, onPreview: resolve });
          });
          if (!ok) return false;
        }
        return true;
      };
      return run();
    },
    [],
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
    followInteriorRemoval,
    forgetInteriorElement,
    removals,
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
    interiorWriteRefusal,
    retryInteriorWrite,
    useSavedInteriorValue,
    restoreSavedInteriorValue,
    retainInteriorSelection,
    track,
    interiorChannel,
    previewWrite,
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
