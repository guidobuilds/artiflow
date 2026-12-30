import { useEffect, useRef } from "react";

import {
  applyArtboardOps,
  artboardElementLocationAfter,
  artboardElementLocationOf,
  artboardRemovedElementOf,
  artboardRestoreLocationAfter,
  type ArtboardOp,
  type ArtboardRestore,
} from "@artiflow/domain/artboard-ops";
import { interiorEditNodeIdIsValid } from "@artiflow/domain/interior-edit";
import { SCENE_MAX_ARTBOARD_HTML_BYTES } from "@artiflow/domain/scene";
import { sha256HexOfUtf8 } from "@artiflow/domain/sha256";

export type InteriorDropReason = "conflict" | "refused" | "removed" | "reset";

export type InteriorBatchSettled = {
  readonly opId: string;
  readonly frameId: string;
  readonly ops: readonly ArtboardOp[];
  readonly baseDigest: string;
  readonly source: string | null;
} & (
  | { readonly result: "saved"; readonly htmlDigest: string; readonly removed: unknown }
  | { readonly result: "dropped"; readonly reason: InteriorDropReason }
);

export type InteriorEnqueueOptions = {
  readonly retain?: boolean;
  readonly baseDigest?: string;
  readonly restores?: string;
  readonly recorded?: boolean;
};

export type InteriorEnqueueOutcome = "saved" | "conflict" | "dropped";

export type InteriorEnqueueResult = {
  readonly settled: Promise<boolean>;
  readonly outcome?: Promise<InteriorEnqueueOutcome>;
  readonly digest?: Promise<string | null>;
};

export type InteriorEnqueue = (
  ops: readonly ArtboardOp[],
  fallback?: readonly ArtboardOp[] | null,
  frameId?: string,
  name?: string,
  options?: InteriorEnqueueOptions,
) => InteriorEnqueueResult | void | null;

export type InteriorRemovalOutcome = boolean | "conflict";

export type InteriorRemovalStep = {
  readonly frameId: string;
  readonly undo: () => Promise<InteriorRemovalOutcome>;
  readonly redo: () => Promise<InteriorRemovalOutcome>;
  readonly settled: Promise<boolean>;
  readonly forget: () => void;
};

export type InteriorRemovalDeps = {
  readonly enqueue: InteriorEnqueue;
  readonly recordInteriorStep?: (step: InteriorRemovalStep) => void;
  readonly canEditFrame?: (frameId: string) => boolean;
  readonly waitForFrame?: (frameId: string) => Promise<boolean>;
  readonly onReplayed?: (frameId: string, op: RemoveOp | RestoreOp) => void;
};

export type InteriorRemovalHandle = {
  readonly step: InteriorRemovalStep;
  readonly settled: Promise<boolean>;
  queued(result: InteriorEnqueueResult | void | null): void;
  cancel(): void;
};

export type InteriorRemovalReservation =
  | { readonly status: "reserved"; readonly handle: InteriorRemovalHandle }
  | { readonly status: "duplicate" }
  | { readonly status: "refused" };

export type InteriorRemovalRecorder = {
  readonly enabled: boolean;
  canEdit(frameId: string): boolean;
  reserve(frameId: string, nodeId: string): InteriorRemovalReservation;
  onBatchSettled(event: InteriorBatchSettled): void;
  cancelUnqueued(): void;
};

const encoder = new TextEncoder();

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const whole = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

export const parseInteriorRemovedElement = (raw: unknown): ArtboardRestore | null => {
  if (!isRecord(raw)) return null;
  const keys = Object.keys(raw);
  if (keys.length !== 4) return null;
  for (const key of ["parentId", "index", "offset", "html"]) if (!keys.includes(key)) return null;
  const { parentId, index, offset, html } = raw;
  if (typeof parentId !== "string" || !interiorEditNodeIdIsValid(parentId)) return null;
  if (!whole(index) || !whole(offset)) return null;
  if (typeof html !== "string" || html === "") return null;
  if (encoder.encode(html).length > SCENE_MAX_ARTBOARD_HTML_BYTES) return null;
  return { parentId, index, offset, html };
};

const MAX_LOG_ENTRIES = 100;

type RemoveOp = Extract<ArtboardOp, { kind: "remove" }>;
type RestoreOp = Extract<ArtboardOp, { kind: "restore" }>;
type SavedEvent = Extract<InteriorBatchSettled, { result: "saved" }>;

const removeOpOf = (nodeId: string): RemoveOp => ({ kind: "remove", nodeId });

const nodeIdOf = (location: ArtboardRestore): string => `${location.parentId}/${location.index}`;

const sameOp = (sent: RemoveOp | RestoreOp, op: ArtboardOp | null): boolean => {
  if (sent.kind === "remove") return op?.kind === "remove" && op.nodeId === sent.nodeId;
  return (
    op?.kind === "restore" &&
    op.parentId === sent.parentId &&
    op.index === sent.index &&
    op.offset === sent.offset &&
    op.html === sent.html
  );
};

const verifiedSourceOf = (event: InteriorBatchSettled): string | null =>
  event.source !== null && sha256HexOfUtf8(event.source) === event.baseDigest ? event.source : null;

type SentWrite = {
  readonly op: RemoveOp | RestoreOp;
  readonly digest: string | null;
  readonly html: string | null;
  readonly location: ArtboardRestore;
};

type LogEntry = {
  readonly id: number;
  readonly ops: readonly ArtboardOp[];
  readonly baseDigest: string;
  readonly resultDigest: string;
};

type RemovalState = {
  readonly frameId: string;
  readonly nodeId: string;
  readonly resolve: (value: boolean) => void;
  settled: boolean;
  queued: boolean;
  dropReason: InteriorDropReason | null;
  location: ArtboardRestore | null;
  html: string | null;
  digest: string | null;
  beforeDigest: string | null;
  afterDigest: string | null;
  present: boolean;
  cursor: number;
  sent: SentWrite | null;
  operation: Promise<InteriorRemovalOutcome> | null;
};

type RemovalFrame = { readonly states: Set<RemovalState>; log: LogEntry[] };

export function useInteriorRemovals(deps: InteriorRemovalDeps): InteriorRemovalRecorder {
  const depsRef = useRef(deps);
  depsRef.current = deps;
  const recorderRef = useRef<InteriorRemovalRecorder | null>(null);
  if (recorderRef.current === null) recorderRef.current = createInteriorRemovals(() => depsRef.current);
  const recorder = recorderRef.current;
  useEffect(() => () => recorder.cancelUnqueued(), [recorder]);
  return recorder;
}

export function createInteriorRemovals(current: () => InteriorRemovalDeps): InteriorRemovalRecorder {
  const frames = new Map<string, RemovalFrame>();
  let entries = 0;

  const trimLog = (frame: RemovalFrame): void => {
    let needed = entries;
    for (const state of frame.states) needed = Math.min(needed, state.cursor);
    frame.log = frame.log.filter((entry) => entry.id > needed).slice(-MAX_LOG_ENTRIES);
  };

  const forget = (state: RemovalState): void => {
    const frame = frames.get(state.frameId);
    if (frame === undefined || !frame.states.delete(state)) return;
    if (frame.states.size === 0) frames.delete(state.frameId);
    else trimLog(frame);
  };

  const settle = (state: RemovalState, saved: boolean): void => {
    if (state.settled) return;
    state.settled = true;
    state.resolve(saved);
    if (!saved) forget(state);
  };

  const lose = (state: RemovalState): void => {
    state.location = null;
    state.html = null;
  };

  const advance = (state: RemovalState): boolean => {
    const frame = frames.get(state.frameId);
    if (state.location === null || state.digest === null || frame === undefined) return false;
    let { html, digest } = state;
    let location: ArtboardRestore | null = state.location;
    const unread = frame.log.filter((entry) => entry.id > state.cursor);
    const returned = unread.findLastIndex((entry) => entry.resultDigest === digest);
    for (const entry of unread.slice(returned + 1)) {
      if (entry.baseDigest !== digest) continue;
      if (html === null) return false;
      let written = { html, digest };
      for (const op of entry.ops) {
        if (location !== null)
          location = state.present
            ? artboardElementLocationAfter(written.html, nodeIdOf(location), op)
            : artboardRestoreLocationAfter(written.html, location, op);
        const next = applyArtboardOps(written.html, [op]);
        if (next.rejection !== null) {
          lose(state);
          return false;
        }
        written = next;
      }
      if (location === null || written.digest !== entry.resultDigest) {
        lose(state);
        return false;
      }
      ({ html, digest } = written);
    }
    state.html = html;
    state.digest = digest;
    state.location = location;
    state.cursor = frame.log.at(-1)?.id ?? state.cursor;
    trimLog(frame);
    return true;
  };

  const writeOf = (state: RemovalState, direction: "undo" | "redo"): SentWrite | null => {
    const location = state.location!;
    const op: RemoveOp | RestoreOp =
      direction === "undo" ? { kind: "restore", ...location } : removeOpOf(nodeIdOf(location));
    if (state.html === null)
      return { op, location, html: null, digest: direction === "undo" ? state.beforeDigest : state.afterDigest };
    if (op.kind === "remove" && artboardElementLocationOf(state.html, op.nodeId)?.html !== location.html) return null;
    const written = applyArtboardOps(state.html, [op]);
    if (written.rejection !== null) return null;
    const next =
      op.kind === "remove"
        ? artboardRemovedElementOf(state.html, op)
        : artboardRemovedElementOf(written.html, removeOpOf(nodeIdOf(location)));
    return next === null ? null : { op, location: next, html: written.html, digest: written.digest };
  };

  const run = async (
    state: RemovalState,
    settled: Promise<boolean>,
    direction: "undo" | "redo",
  ): Promise<InteriorRemovalOutcome> => {
    if (!(await settled)) return state.dropReason === "conflict" ? "conflict" : false;
    if ((await current().waitForFrame?.(state.frameId)) === false) return false;
    if (!canEdit(state.frameId)) return false;
    if (!advance(state)) return "conflict";
    if (state.present === (direction === "undo")) return direction === "undo" ? true : "conflict";
    const write = writeOf(state, direction);
    if (write === null) return "conflict";
    const baseDigest = state.digest!;
    const target = direction === "undo" ? state.beforeDigest : state.afterDigest;
    const proved = write.html !== null && target !== null && write.digest === target;
    state.sent = write;
    try {
      const result = current().enqueue([write.op], null, state.frameId, undefined, {
        retain: false,
        recorded: true,
        baseDigest,
        ...(proved ? { restores: target } : {}),
      });
      if (result === null || result === undefined) return false;
      const outcome =
        result.outcome === undefined ? ((await result.settled) ? "saved" : "dropped") : await result.outcome;
      if (outcome !== "saved") return outcome === "conflict" ? "conflict" : false;
      if (state.sent === write) {
        const htmlDigest = (await result.digest) ?? write.digest;
        if (htmlDigest === null) lose(state);
        else
          onBatchSettled({
            opId: "",
            frameId: state.frameId,
            ops: [write.op],
            baseDigest,
            source: null,
            result: "saved",
            htmlDigest,
            removed: null,
          });
      }
      return true;
    } catch {
      return false;
    } finally {
      if (state.sent === write) state.sent = null;
    }
  };

  const canEdit = (frameId: string): boolean => current().canEditFrame?.(frameId) ?? true;

  const reserve = (frameId: string, nodeId: string): InteriorRemovalReservation => {
    const { recordInteriorStep } = current();
    if (recordInteriorStep === undefined || !canEdit(frameId)) return { status: "refused" };
    const frame = frames.get(frameId) ?? { states: new Set(), log: [] };
    for (const state of frame.states) if (!state.settled && state.nodeId === nodeId) return { status: "duplicate" };
    let resolve: (value: boolean) => void = () => undefined;
    const settled = new Promise<boolean>((done) => {
      resolve = done;
    });
    const state: RemovalState = {
      frameId,
      nodeId,
      resolve,
      settled: false,
      queued: false,
      dropReason: null,
      location: null,
      html: null,
      digest: null,
      beforeDigest: null,
      afterDigest: null,
      present: false,
      cursor: entries,
      sent: null,
      operation: null,
    };
    frame.states.add(state);
    frames.set(frameId, frame);
    const start = (direction: "undo" | "redo"): Promise<InteriorRemovalOutcome> => {
      state.operation ??= run(state, settled, direction).finally(() => {
        state.operation = null;
      });
      return state.operation;
    };
    const step: InteriorRemovalStep = {
      frameId,
      undo: () => start("undo"),
      redo: () => start("redo"),
      settled,
      forget: () => forget(state),
    };
    recordInteriorStep(step);
    return {
      status: "reserved",
      handle: {
        step,
        settled,
        queued: (result) => {
          state.queued = true;
          if (result === null || result === undefined) settle(state, false);
          else
            result.settled.then(
              (saved) => settle(state, saved),
              () => settle(state, false),
            );
        },
        cancel: () => settle(state, false),
      },
    };
  };

  const placeRemoval = (state: RemovalState, event: SavedEvent, op: RemoveOp): void => {
    const source = verifiedSourceOf(event);
    const local = source === null ? null : applyArtboardOps(source, [op]);
    const proved = local !== null && local.rejection === null && local.digest === event.htmlDigest;
    state.location =
      parseInteriorRemovedElement(event.removed) ??
      (source !== null && proved ? artboardRemovedElementOf(source, op) : null);
    state.html = proved ? local.html : null;
    state.digest = event.htmlDigest;
    state.beforeDigest = event.baseDigest;
    state.afterDigest = event.htmlDigest;
    settle(state, true);
  };

  const moveAfterWrite = (state: RemovalState, event: SavedEvent, sent: SentWrite): void => {
    state.sent = null;
    if (event.baseDigest !== state.digest || event.htmlDigest !== sent.digest) {
      lose(state);
      return;
    }
    state.location = sent.location;
    state.html = sent.html;
    state.digest = sent.digest;
    state.present = sent.op.kind === "restore";
  };

  const onBatchSettled = (event: InteriorBatchSettled): void => {
    const frame = frames.get(event.frameId);
    if (frame === undefined) return;
    const op = event.ops.length === 1 ? (event.ops[0] ?? null) : null;
    const states = [...frame.states];
    const sender = states.find((state) => state.sent !== null && sameOp(state.sent.op, op));
    const removing =
      sender === undefined && op?.kind === "remove"
        ? states.find((state) => state.queued && !state.settled && state.nodeId === op.nodeId)
        : undefined;
    if (event.result === "dropped") {
      if (sender !== undefined) sender.sent = null;
      if (removing === undefined) return;
      removing.dropReason = event.reason;
      settle(removing, false);
      return;
    }
    const unread = states.filter(
      (state) => state.html === null && state.location !== null && state.digest === event.baseDigest,
    );
    const source = unread.length === 0 ? null : verifiedSourceOf(event);
    if (source !== null) for (const state of unread) state.html = source;
    entries += 1;
    frame.log.push({
      id: entries,
      ops: event.ops,
      baseDigest: event.baseDigest,
      resultDigest: event.htmlDigest,
    });
    if (sender?.sent) {
      const { op: replayed } = sender.sent;
      moveAfterWrite(sender, event, sender.sent);
      sender.cursor = entries;
      current().onReplayed?.(event.frameId, replayed);
    }
    if (removing !== undefined && op?.kind === "remove") {
      placeRemoval(removing, event, op);
      removing.cursor = entries;
    }
    trimLog(frame);
  };

  const cancelUnqueued = (): void => {
    for (const frame of frames.values()) for (const state of frame.states) if (!state.queued) settle(state, false);
  };

  return {
    get enabled() {
      return current().recordInteriorStep !== undefined;
    },
    canEdit,
    reserve,
    onBatchSettled,
    cancelUnqueued,
  };
}
