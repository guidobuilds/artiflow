import { useCallback, useEffect, useRef, useState } from "react";

import type { ArtboardOp } from "@artiflow/domain/artboard-edits";
import { applyArtboardOps } from "@artiflow/domain/artboard-ops";
import { frameHtmlOf, type Scene, type SceneFrame } from "@artiflow/domain/scene";
import { sceneArtboardDigest } from "@artiflow/domain/scene-artboard";

import {
  INTERIOR_WRITE_TIMEOUT_MS,
  appliedReceiptOutcome,
  interiorHtmlPath,
  interiorSettledOf,
  parseInteriorWriteStateValue,
  parseInteriorWriteValue,
  retryInteriorWrite,
  sendInteriorWrite,
  type InteriorWriteBody,
  type InteriorWriteOutcome,
  type InteriorWriteState,
  type InteriorWriteTransport,
} from "../interior-write.ts";
import type { SceneAutosave, UncertainResolution } from "../scene-autosave.ts";

import { fetchArtboardPick, type ArtboardPick } from "../artboard-source.ts";
import { elementFateIn } from "../element-fate-dom.ts";
import {
  artboardHtmlDigestOf,
  artboardHtmlsEquivalent,
  interiorChunksOf,
  interiorPinnedOf,
  interiorRemovedBatches,
  interiorStructural,
  interiorFrameWritable,
  interiorEditedNodeIdsOf,
  interiorSuppressedOf,
  interiorWriteDigestOf,
  resolveInteriorLineage,
  type InteriorBatch,
  type InteriorBatchSettled,
  type InteriorDroppedReason,
  type InteriorPendingGroup,
  type InteriorPendingSlot,
  type InteriorWrittenFrame,
  type InteriorWriteFailureInfo,
  type InteriorWriteOutcomeKind,
} from "../interior-queue.ts";
import {
  interiorChannel,
  interiorChannelHoldsEdits,
  interiorRetryAllowed,
  type InteriorChannel,
} from "../interior-retention.ts";

export type { InteriorWriteStatus } from "../interior-write.ts";
export type { InteriorBatchSettled } from "../interior-queue.ts";

export type SavedArtboardVersion = string | "saving" | null;

type InteriorWriteStatus = "idle" | "saving" | "saved" | "conflict" | "error";

type EnqueueOptions = {
  readonly retain?: boolean;
  readonly baseDigest?: string;
  readonly baseHtml?: string | null;
  readonly restores?: string;
  readonly recorded?: boolean;
};

type WaitingEdit = {
  readonly frameId: string | undefined;
  readonly targetId: string;
  readonly ops: readonly ArtboardOp[];
  readonly fallback: readonly ArtboardOp[] | null;
  readonly name: string | undefined;
  readonly options: EnqueueOptions;
  readonly expectedDigest: string;
  readonly group: InteriorPendingGroup;
  readonly fixed: boolean;
  readonly recorded: boolean;
  readonly epochAtQueue: number;
};

type DigestResolution =
  | { readonly kind: "ready"; readonly digest: string | null }
  | { readonly kind: "waiting" }
  | { readonly kind: "conflict"; readonly currentDigest: string | null };

type SharedRead = { readonly epoch: number; promise: Promise<ArtboardPick | null> };

type ConfirmFailedOutcome = "landed" | "absent" | "unknown";

const UNCONFIRMED_NOTICE =
  "The artboard edit was not confirmed. Reload from the server before editing this artboard again.";

const MAX_SOURCES = 12;

const newOpId = (): string => {
  const uuid = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function" ? crypto.randomUUID() : "";
  if (uuid !== "") return `op-${uuid}`;
  return `op-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
};

const exactKey = (frameId: string, digest: string): string => `${frameId}\u0000${digest}`;

const exactHtmlOf = (channel: InteriorChannel, frameId: string, digest: string): string | null =>
  channel.exact.get(exactKey(frameId, digest)) ?? null;

const keepExactHtml = (channel: InteriorChannel, frameId: string, digest: string, html: string): void => {
  const key = exactKey(frameId, digest);
  channel.exact.delete(key);
  channel.exact.set(key, html);
  for (const oldest of channel.exact.keys()) {
    if (channel.exact.size <= MAX_SOURCES) break;
    channel.exact.delete(oldest);
  }
};

const MAX_DIGESTS = 64;
const htmlDigests = new Map<string, string>();
const frameDigests = new WeakMap<SceneFrame, { readonly html: string; readonly digest: string }>();

const digestOfHtml = (html: string): string => {
  const known = htmlDigests.get(html);
  if (known !== undefined) return known;
  const digest = sceneArtboardDigest(html);
  htmlDigests.set(html, digest);
  for (const oldest of htmlDigests.keys()) {
    if (htmlDigests.size <= MAX_DIGESTS) break;
    htmlDigests.delete(oldest);
  }
  return digest;
};

const digestOfFrame = (frame: SceneFrame | null): { readonly html: string; readonly digest: string } | null => {
  if (frame === null) return null;
  const html = frameHtmlOf(frame);
  if (html === null) return null;
  const known = frameDigests.get(frame);
  if (known !== undefined && known.html === html) return known;
  const entry = { html, digest: digestOfHtml(html) };
  frameDigests.set(frame, entry);
  return entry;
};

const lineageEpochOf = (channel: InteriorChannel, frameId: string): number => channel.frameEpochs.get(frameId) ?? 0;

const breakFrameSequence = (channel: InteriorChannel, frameId: string): void => {
  channel.lineage.delete(frameId);
  channel.frameEpochs.set(frameId, lineageEpochOf(channel, frameId) + 1);
};

const markDropped = (channel: InteriorChannel, opId: string, reason: InteriorDroppedReason): void => {
  channel.dropped.add(opId);
  channel.droppedReasons.set(opId, reason);
};

const droppedReasonOf = (
  channel: InteriorChannel,
  opId: string,
  fallback: InteriorDroppedReason,
): InteriorDroppedReason => channel.droppedReasons.get(opId) ?? fallback;

const MAX_SETTLED = 64;

const beginInFlight = (channel: InteriorChannel, opId: string): void => {
  channel.inFlight.set(opId, (channel.inFlight.get(opId) ?? 0) + 1);
};

const endInFlight = (channel: InteriorChannel, opId: string): void => {
  const count = channel.inFlight.get(opId) ?? 0;
  if (count <= 1) channel.inFlight.delete(opId);
  else channel.inFlight.set(opId, count - 1);
};

const opSettled = (channel: InteriorChannel, opId: string): boolean => channel.settled.has(opId);

const markSettled = (channel: InteriorChannel, opId: string): void => {
  channel.settled.delete(opId);
  channel.settled.add(opId);
  for (const oldest of channel.settled) {
    if (channel.settled.size <= MAX_SETTLED) break;
    if (channel.inFlight.has(oldest)) continue;
    if (channel.failed?.opId === oldest) continue;
    if (channel.batches.some((batch) => batch.opId === oldest)) continue;
    if (channel.slots.has(oldest)) continue;
    channel.settled.delete(oldest);
  }
};

const sourceForSlot = (channel: InteriorChannel, slot: InteriorPendingSlot): string | null => {
  const known = exactHtmlOf(channel, slot.frameId, slot.baseDigest);
  return known ?? (slot.sourceAtDrop !== undefined ? slot.sourceAtDrop : null);
};

const savedEventFor = (
  channel: InteriorChannel,
  slot: InteriorPendingSlot,
  htmlDigest: string,
  removed: unknown,
): InteriorBatchSettled => ({
  opId: slot.opId,
  frameId: slot.frameId,
  ops: slot.ops,
  baseDigest: slot.baseDigest,
  source: sourceForSlot(channel, slot),
  result: "saved",
  htmlDigest,
  removed: removed ?? null,
});

const droppedEventFor = (
  channel: InteriorChannel,
  slot: InteriorPendingSlot,
  reason: InteriorDroppedReason,
): InteriorBatchSettled => ({
  opId: slot.opId,
  frameId: slot.frameId,
  ops: slot.ops,
  baseDigest: slot.baseDigest,
  source: sourceForSlot(channel, slot),
  result: "dropped",
  reason,
});

const maybeResolveGroup = (channel: InteriorChannel, group: InteriorPendingGroup): void => {
  if (group.settled || group.building) return;
  for (const slot of group.slots) if (slot.state === "pending") return;
  group.settled = true;
  channel.groups.delete(group.id);
  if (!group.baseDigestResolved) {
    group.baseDigestResolved = true;
    group.resolveBaseDigest?.(null);
  }
  const outcome = group.saved ? "saved" : group.conflict ? "conflict" : "dropped";
  group.settle(group.saved);
  group.resolveOutcome(outcome);
  group.resolveDigest(outcome === "saved" ? group.confirmedDigest : null);
};

const finishSlot = (channel: InteriorChannel, slot: InteriorPendingSlot, event: InteriorBatchSettled): void => {
  if (slot.state !== "pending") return;
  slot.opId = event.opId;
  slot.frameId = event.frameId;
  slot.ops = event.ops;
  slot.baseDigest = event.baseDigest;
  slot.state = event.result === "saved" ? "saved" : "dropped";
  channel.sent.delete(event.opId);
  channel.droppedReasons.delete(event.opId);
  for (const [opId, mapped] of channel.slots) if (mapped.slot === slot) channel.slots.delete(opId);
  markSettled(channel, event.opId);
  const group = channel.groups.get(slot.groupId);
  if (group !== undefined) {
    if (!group.baseDigestResolved) {
      group.baseDigestResolved = true;
      group.resolveBaseDigest?.(event.baseDigest);
    }
    if (event.result === "saved") {
      group.saved = true;
      group.confirmedDigest = event.htmlDigest;
    } else if (event.reason === "conflict") group.conflict = true;
  }
  try {
    channel.onBatchSettled?.(event);
  } catch (error) {
    console.error(error);
  }
  if (group === undefined) return;
  maybeResolveGroup(channel, group);
};

const createPendingGroup = (
  channel: InteriorChannel,
): {
  readonly group: InteriorPendingGroup;
  readonly settled: Promise<boolean>;
  readonly outcome: Promise<InteriorWriteOutcomeKind>;
  readonly digest: Promise<string | null>;
  readonly baseDigest: Promise<string | null>;
  readonly failure: Promise<InteriorWriteFailureInfo>;
} => {
  let resolveSettled!: (value: boolean) => void;
  let resolveOutcome!: (value: InteriorWriteOutcomeKind) => void;
  let resolveDigest!: (value: string | null) => void;
  let resolveBaseDigest!: (value: string | null) => void;
  let resolveFailure!: (info: InteriorWriteFailureInfo) => void;
  const settled = new Promise<boolean>((done) => {
    resolveSettled = done;
  });
  const outcome = new Promise<InteriorWriteOutcomeKind>((done) => {
    resolveOutcome = done;
  });
  const digest = new Promise<string | null>((done) => {
    resolveDigest = done;
  });
  const baseDigest = new Promise<string | null>((done) => {
    resolveBaseDigest = done;
  });
  const failure = new Promise<InteriorWriteFailureInfo>((done) => {
    resolveFailure = done;
  });
  const group: InteriorPendingGroup = {
    id: newOpId(),
    slots: new Set(),
    settle: resolveSettled,
    resolveOutcome,
    resolveDigest,
    resolveBaseDigest,
    resolveFailure,
    baseDigestResolved: false,
    failureResolved: false,
    settled: false,
    saved: false,
    conflict: false,
    confirmedDigest: null,
    building: true,
    cancelled: false,
  };
  channel.groups.set(group.id, group);
  return { group, settled, outcome, digest, baseDigest, failure };
};

const settleDroppedSlot = async (
  channel: InteriorChannel,
  transport: InteriorWriteTransport,
  slot: InteriorPendingSlot,
): Promise<void> => {
  if (slot.state !== "pending") return;
  const receipt = await transport.state(slot.frameId, slot.opId, INTERIOR_WRITE_TIMEOUT_MS);
  if (slot.state !== "pending") return;
  if (receipt?.opApplied === true) {
    if (receipt.opSeq === null || receipt.opHtmlDigest === null) return;
    finishSlot(
      channel,
      slot,
      savedEventFor(channel, slot, receipt.opHtmlDigest, "removed" in receipt ? receipt.removed : null),
    );
    return;
  }
  if (receipt?.opApplied === false)
    finishSlot(channel, slot, droppedEventFor(channel, slot, droppedReasonOf(channel, slot.opId, "reset")));
};

const dropPendingSlot = (
  channel: InteriorChannel,
  transport: InteriorWriteTransport,
  slot: InteriorPendingSlot,
): void => {
  if (slot.state !== "pending") return;
  if (channel.inFlight.has(slot.opId)) return;
  if (slot.refused) {
    finishSlot(channel, slot, droppedEventFor(channel, slot, "refused"));
    return;
  }
  if (channel.sent.has(slot.opId)) {
    void settleDroppedSlot(channel, transport, slot);
    return;
  }
  finishSlot(channel, slot, droppedEventFor(channel, slot, droppedReasonOf(channel, slot.opId, "refused")));
};

const cancelPendingGroup = (
  channel: InteriorChannel,
  transport: InteriorWriteTransport,
  group: InteriorPendingGroup,
): void => {
  group.cancelled = true;
  group.building = false;
  for (const slot of group.slots) dropPendingSlot(channel, transport, slot);
  maybeResolveGroup(channel, group);
};

const reassignSlot = (channel: InteriorChannel, fromOpId: string, fallback: InteriorBatch): void => {
  const mapped = channel.slots.get(fromOpId);
  if (mapped === undefined) return;
  channel.slots.delete(fromOpId);
  channel.sent.delete(fromOpId);
  mapped.slot.opId = fallback.opId;
  mapped.slot.frameId = fallback.frameId;
  mapped.slot.ops = fallback.ops;
  mapped.slot.baseDigest = fallback.baseDigest;
  channel.slots.set(fallback.opId, mapped);
};

const writeErrorOf = (
  raw: unknown,
): { readonly error: string; readonly currentSeq: number | null; readonly currentHtmlDigest: string | null } | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.error !== "string") return null;
  const digest =
    typeof record.currentHtmlDigest === "string" && /^[0-9a-f]{64}$/.test(record.currentHtmlDigest)
      ? record.currentHtmlDigest
      : null;
  const seq =
    typeof record.currentSeq === "number" && Number.isSafeInteger(record.currentSeq) && record.currentSeq >= 0
      ? record.currentSeq
      : null;
  return { error: record.error, currentSeq: seq, currentHtmlDigest: digest };
};

const rejectedReasonOf = (raw: unknown, fallback: string): string => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return fallback;
  const reason = (raw as Record<string, unknown>).reason;
  return typeof reason === "string" ? reason : fallback;
};

const writtenFromReceipt = (receipt: InteriorWriteState): InteriorWriteOutcome =>
  appliedReceiptOutcome(receipt) ?? { status: "unconfirmed", htmlDigest: receipt.opHtmlDigest };

const fixedStateOutcome = async (
  transport: InteriorWriteTransport,
  frameId: string,
  opId: string,
  baseDigest: string,
): Promise<InteriorWriteOutcome> => {
  const receipt = await transport.state(frameId, opId, INTERIOR_WRITE_TIMEOUT_MS);
  if (receipt?.opApplied === true) return writtenFromReceipt(receipt);
  if (receipt !== null && receipt.opApplied === false) {
    if (receipt.htmlDigest === baseDigest) return { status: "rejected", reason: "not_applied" };
    return {
      status: "conflict",
      reason: "stale_artboard",
      currentSeq: receipt.seq,
      currentHtmlDigest: receipt.htmlDigest,
    };
  }
  return { status: "unconfirmed", htmlDigest: receipt?.htmlDigest ?? null };
};

const sendFixedInteriorWrite = async (input: {
  readonly transport: InteriorWriteTransport;
  readonly frameId: string;
  readonly ops: readonly ArtboardOp[];
  readonly opId: string;
  readonly baseSeq: number;
  readonly baseDigest: string;
}): Promise<InteriorWriteOutcome> => {
  let expectedSeq = input.baseSeq;
  let concurrentRetried = false;
  while (true) {
    const body: InteriorWriteBody = {
      ops: input.ops,
      htmlDigest: input.baseDigest,
      expectedSeq,
      opId: input.opId,
    };
    const result = await input.transport.write(input.frameId, body, INTERIOR_WRITE_TIMEOUT_MS);
    if (result.kind !== "response")
      return await fixedStateOutcome(input.transport, input.frameId, input.opId, input.baseDigest);
    const { status, body: answer } = result;
    if (status === 200) {
      const parsed = parseInteriorWriteValue(answer);
      if (parsed !== null) {
        const written = {
          seq: parsed.seq,
          htmlDigest: parsed.htmlDigest,
          ...("removed" in parsed ? { removed: parsed.removed } : {}),
        };
        return parsed.applied === 0
          ? { status: "unchanged", ...written }
          : { status: "written", ...written, applied: null };
      }
      return { status: "failed", code: "http_200" };
    }
    const error = writeErrorOf(answer);
    if (status === 409 && error !== null && error.error === "stale_artboard")
      return {
        status: "conflict",
        reason: "stale_artboard",
        currentSeq: error.currentSeq,
        currentHtmlDigest: error.currentHtmlDigest,
      };
    if (status === 409 && error !== null && error.error === "concurrent_edit") {
      if (error.currentHtmlDigest !== input.baseDigest || error.currentSeq === null || concurrentRetried)
        return {
          status: "conflict",
          reason: "concurrent_edit",
          currentSeq: error.currentSeq,
          currentHtmlDigest: error.currentHtmlDigest,
        };
      concurrentRetried = true;
      expectedSeq = error.currentSeq;
      continue;
    }
    if (status === 409 || status === 400 || status === 413)
      return { status: "rejected", reason: rejectedReasonOf(answer, error?.error ?? `http_${status}`) };
    return { status: "failed", code: error?.error ?? `http_${status}` };
  }
};

const transportOf = (artifactId: string): InteriorWriteTransport => ({
  write: async (frameId: string, body: InteriorWriteBody, timeoutMs: number) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(interiorHtmlPath(artifactId, frameId), {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        credentials: "same-origin",
        signal: controller.signal,
      });
      const parsed: unknown = await response.json().catch(() => null);
      return { kind: "response" as const, status: response.status, body: parsed };
    } catch {
      return controller.signal.aborted ? ({ kind: "timeout" } as const) : ({ kind: "network" } as const);
    } finally {
      clearTimeout(timer);
    }
  },
  state: async (frameId: string, opId: string, timeoutMs: number) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(interiorHtmlPath(artifactId, frameId, opId), {
        method: "GET",
        credentials: "same-origin",
        signal: controller.signal,
      });
      if (!response.ok) return null;
      return parseInteriorWriteStateValue(await response.json().catch(() => null));
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  },
});

export function useInteriorWrites({
  artifactId,
  frame,
  session,
  frameOf,
  canEdit,
  onBatchSettled,
  retryRemote,
  previewWrite,
  onWriteLanded,
}: {
  artifactId: string;
  frame: SceneFrame | null;
  session: { readonly current: SceneAutosave | null };
  frameOf?: (frameId: string) => SceneFrame | null;
  canEdit?: () => boolean;
  onBatchSettled?: (event: InteriorBatchSettled) => void;
  retryRemote?: () => void;
  previewWrite?: (input: { readonly frameId: string; readonly ops: readonly ArtboardOp[] }) => Promise<boolean>;
  onWriteLanded?: (input: {
    readonly frameId: string;
    readonly before: string | null;
    readonly after: string | null;
  }) => void;
}) {
  const channel = interiorChannel(artifactId);
  const [status, setStatus] = useState<InteriorWriteStatus>(channel.status);
  const [code, setCode] = useState<string | null>(channel.code);
  const [notice, setNotice] = useState<string | null>(channel.notice);
  const [written, setWritten] = useState<ReadonlyMap<string, InteriorWrittenFrame>>(() => new Map(channel.written));
  const [reloads, setReloads] = useState<ReadonlyMap<string, string>>(() => new Map(channel.reloadVersions));
  const previewWriteRef = useRef(previewWrite);
  previewWriteRef.current = previewWrite;
  const onWriteLandedRef = useRef(onWriteLanded);
  onWriteLandedRef.current = onWriteLanded;
  const frameRef = useRef<SceneFrame | null>(frame);
  const frameOfRef = useRef(frameOf);
  frameOfRef.current = frameOf;
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const retryRemoteRef = useRef(retryRemote);
  retryRemoteRef.current = retryRemote;
  const canEditRef = useRef(canEdit);
  canEditRef.current = canEdit;
  const transport = useRef<InteriorWriteTransport | null>(null);
  const boundDigests = useRef(new Map<string, string>());
  const outdatedDigests = useRef(new Set<string>());
  const remoteAsked = useRef(new Map<string, string | null>());
  const reads = useRef(new Map<string, SharedRead>());
  const waiting = useRef<WaitingEdit[]>([]);
  const unboundName = useRef<string | null>(null);
  const [bindRun, setBindRun] = useState(0);
  const picking = useRef<Promise<void>>(Promise.resolve());
  const pendingPicks = useRef(0);
  const frameWaiters = useRef(new Map<string, Set<(ok: boolean) => void>>());
  const onBatchSettledRef = useRef(onBatchSettled);
  onBatchSettledRef.current = onBatchSettled;
  const attempts = useRef(
    new Map<string, { readonly epoch: number; readonly promise: Promise<ConfirmFailedOutcome> }>(),
  );
  const confirmReads = useRef(
    new Map<string, { readonly epoch: number; readonly promise: Promise<ConfirmFailedOutcome> }>(),
  );
  const exactDone = useRef<() => void>(() => {});

  const sceneFramesFor = useCallback((frameId: string): SceneFrame[] => {
    const frames: SceneFrame[] = [];
    const sessionNow = sessionRef.current?.current ?? null;
    const stateScene = (sessionNow?.state as { scene?: Scene } | undefined)?.scene;
    const fromState = stateScene?.frames.find((entry) => entry.id === frameId);
    if (fromState !== undefined) frames.push(fromState);
    const saved = (sessionNow as { savedBase?: Scene } | null)?.savedBase;
    const fromSaved = saved?.frames.find((entry) => entry.id === frameId);
    if (fromSaved !== undefined) frames.push(fromSaved);
    const fromFrameOf = frameOfRef.current?.(frameId) ?? null;
    if (fromFrameOf !== null) frames.push(fromFrameOf);
    if (frameRef.current?.id === frameId) frames.push(frameRef.current);
    return frames;
  }, []);

  const rememberFrameExact = useCallback(
    (frameId: string, knownDigest: string): string | null => {
      const existing = exactHtmlOf(channel, frameId, knownDigest);
      if (existing !== null) return existing;
      for (const frame of sceneFramesFor(frameId)) {
        const entry = digestOfFrame(frame);
        if (entry === null || entry.digest !== knownDigest) continue;
        keepExactHtml(channel, frameId, knownDigest, entry.html);
        return entry.html;
      }
      return null;
    },
    [channel, sceneFramesFor],
  );

  const rememberSceneExact = useCallback(() => {
    const candidates = new Map<string, SceneFrame[]>();
    const add = (candidate: SceneFrame | null): void => {
      if (candidate === null) return;
      const list = candidates.get(candidate.id) ?? [];
      list.push(candidate);
      candidates.set(candidate.id, list);
    };
    const sessionNow = sessionRef.current?.current ?? null;
    const stateScene = (sessionNow?.state as { scene?: Scene } | undefined)?.scene;
    if (stateScene !== undefined) for (const entry of stateScene.frames) add(entry);
    const saved = (sessionNow as { savedBase?: Scene } | null)?.savedBase;
    if (saved !== undefined) for (const entry of saved.frames) add(entry);
    add(frameRef.current);
    for (const frameId of new Set([...channel.written.keys(), ...boundDigests.current.keys()])) {
      add(frameOfRef.current?.(frameId) ?? null);
    }
    for (const [frameId, frames] of candidates) {
      const known = channel.written.get(frameId)?.to ?? boundDigests.current.get(frameId) ?? null;
      if (known === null) continue;
      for (const candidate of frames) {
        const entry = digestOfFrame(candidate);
        if (entry === null || entry.digest !== known) continue;
        keepExactHtml(channel, frameId, known, entry.html);
        break;
      }
    }
  }, [channel]);

  useEffect(() => {
    frameRef.current = frame;
    rememberSceneExact();
  });

  useEffect(() => {
    setStatus(channel.status);
    setCode(channel.code);
    setNotice(channel.notice);
    setWritten(new Map(channel.written));
  }, [channel]);

  useEffect(() => {
    const handler = (event: InteriorBatchSettled) => {
      onBatchSettledRef.current?.(event);
    };
    channel.onBatchSettled = handler;
    return () => {
      if (channel.onBatchSettled === handler) channel.onBatchSettled = null;
    };
  }, [channel]);

  const publishStatus = useCallback(
    (next: InteriorWriteStatus, nextCode: string | null) => {
      channel.status = next;
      channel.code = nextCode;
      setStatus(next);
      setCode(nextCode);
    },
    [channel],
  );

  const publishNotice = useCallback(
    (next: string | null) => {
      channel.notice = next;
      setNotice(next);
    },
    [channel],
  );

  const settleIdleStatus = useCallback(() => {
    if (channel.paused || channel.failed !== null) return;
    if (pendingPicks.current > 0) return;
    if (channel.batches.length > 0 || channel.exactWork !== null) return;
    if (waiting.current.length > 0) return;
    if (channel.status === "saving") publishStatus("idle", null);
  }, [channel, publishStatus]);

  const remember = useCallback(
    (frameId: string, from: string, to: string) => {
      const next = new Map(channel.written);
      next.set(frameId, interiorPinnedOf(next.get(frameId), from, to));
      channel.written = next;
      setWritten(new Map(next));
    },
    [channel],
  );

  const keepSource = useCallback(
    (digest: string, html: string) => {
      channel.sources.delete(digest);
      channel.sources.set(digest, html);
      for (const oldest of channel.sources.keys()) {
        if (channel.sources.size <= MAX_SOURCES) break;
        channel.sources.delete(oldest);
      }
    },
    [channel],
  );

  const scheduleExactWork = useCallback(
    (batch: InteriorBatch, confirmedDigest: string): void => {
      const resetEpoch = channel.resetEpoch;
      const baseHtml = exactHtmlOf(channel, batch.frameId, batch.baseDigest);
      const work = (): void => {
        if (channel.resetEpoch !== resetEpoch || baseHtml === null) return;
        const applied = applyArtboardOps(baseHtml, batch.ops);
        if (applied.rejection !== null) {
          if (batch.baseOverride) breakFrameSequence(channel, batch.frameId);
          return;
        }
        if (digestOfHtml(applied.html) !== confirmedDigest) {
          if (batch.baseOverride) breakFrameSequence(channel, batch.frameId);
          return;
        }
        keepExactHtml(channel, batch.frameId, confirmedDigest, applied.html);
        if (!batch.baseOverride || batch.restores === undefined || batch.recorded === false) return;
        if (channel.resetEpoch !== resetEpoch) return;
        if (batch.lineageEpoch !== undefined && batch.lineageEpoch !== lineageEpochOf(channel, batch.frameId)) return;
        if (confirmedDigest === batch.restores) return;
        const restoresHtml = exactHtmlOf(channel, batch.frameId, batch.restores);
        if (restoresHtml === null) {
          breakFrameSequence(channel, batch.frameId);
          return;
        }
        if (!artboardHtmlsEquivalent(applied.html, restoresHtml, interiorEditedNodeIdsOf(batch.ops))) {
          breakFrameSequence(channel, batch.frameId);
          return;
        }
        const records = channel.lineage.get(batch.frameId) ?? new Map<string, string>();
        records.set(batch.restores, confirmedDigest);
        channel.lineage.set(batch.frameId, records);
      };
      let next: Promise<void>;
      next = (channel.exactWork ?? Promise.resolve())
        .then(work)
        .catch((error: unknown) => {
          console.error(error);
          if (batch.baseOverride) breakFrameSequence(channel, batch.frameId);
        })
        .then(() => {
          if (channel.exactWork === next) channel.exactWork = null;
          exactDone.current();
        });
      channel.exactWork = next;
    },
    [channel],
  );

  const schedulePreviewSync = useCallback(
    (batch: InteriorBatch, confirmedDigest: string): void => {
      const epoch = channel.resetEpoch;
      const publish = (version: string | null): void => {
        if (channel.resetEpoch !== epoch) return;
        const next = new Map(channel.reloadVersions);
        const serials = new Map(channel.reloadSerials);
        if (version === null) {
          next.delete(batch.frameId);
          serials.delete(batch.frameId);
        } else {
          next.set(batch.frameId, version);
          serials.set(batch.frameId, (serials.get(batch.frameId) ?? 0) + 1);
        }
        channel.reloadVersions = next;
        channel.reloadSerials = serials;
        setReloads(new Map(next));
      };
      const unsupported =
        interiorStructural(batch.ops) || batch.ops.some((op) => op.kind !== "patch" && op.kind !== "content");
      if (unsupported || previewWriteRef.current === undefined) {
        publish(confirmedDigest);
        return;
      }
      const run = async (): Promise<void> => {
        let shown = false;
        try {
          shown = (await previewWriteRef.current?.({ frameId: batch.frameId, ops: batch.ops })) === true;
        } catch {
          shown = false;
        }
        publish(shown === true ? null : confirmedDigest);
      };
      let next: Promise<void>;
      next = (channel.previewWork ?? Promise.resolve())
        .then(run)
        .catch((error: unknown) => {
          console.error(error);
          publish(confirmedDigest);
        })
        .then(() => {
          if (channel.previewWork === next) channel.previewWork = null;
          exactDone.current();
        });
      channel.previewWork = next;
    },
    [channel],
  );

  const settle = useCallback(
    (batch: InteriorBatch, outcome: InteriorWriteOutcome): boolean => {
      const settled = interiorSettledOf(outcome);
      if (opSettled(channel, batch.opId)) return true;
      const mapped = channel.slots.get(batch.opId);
      if (channel.dropped.has(batch.opId)) {
        const waiting = channel.batches.some((entry) => entry.opId !== batch.opId);
        if (channel.failed === null && !waiting && channel.status === "saving") publishStatus("idle", null);
        if (mapped !== undefined) {
          if (outcome.status === "written" || outcome.status === "unchanged") {
            const removed = "removed" in outcome ? outcome.removed : null;
            finishSlot(channel, mapped.slot, savedEventFor(channel, mapped.slot, outcome.htmlDigest, removed));
          } else if (outcome.status === "rejected" || outcome.status === "conflict") {
            finishSlot(
              channel,
              mapped.slot,
              droppedEventFor(
                channel,
                mapped.slot,
                droppedReasonOf(channel, batch.opId, outcome.status === "conflict" ? "conflict" : "refused"),
              ),
            );
          } else {
            transport.current ??= transportOf(artifactId);
            void settleDroppedSlot(channel, transport.current, mapped.slot);
          }
        } else markSettled(channel, batch.opId);
        return true;
      }
      if (settled.saved && (outcome.status === "written" || outcome.status === "unchanged")) {
        const fixedSync = batch.baseOverride && batch.retain === false;
        if (fixedSync) {
          const baseHtml = exactHtmlOf(channel, batch.frameId, batch.baseDigest);
          const previousSource = channel.sources.get(batch.baseDigest) ?? baseHtml;
          if (baseHtml !== null) {
            const applied = applyArtboardOps(baseHtml, batch.ops);
            if (applied.rejection === null && digestOfHtml(applied.html) === outcome.htmlDigest) {
              keepExactHtml(channel, batch.frameId, outcome.htmlDigest, applied.html);
              keepSource(outcome.htmlDigest, applied.html);
              onWriteLandedRef.current?.({
                frameId: batch.frameId,
                before: previousSource,
                after: applied.html,
              });
            }
          }
        } else {
          const source = exactHtmlOf(channel, batch.frameId, batch.baseDigest);
          if (mapped !== undefined && mapped.slot.sourceAtDrop === undefined) mapped.slot.sourceAtDrop = source;
          const legacy = channel.sources.get(batch.baseDigest) ?? null;
          if (legacy !== null && !interiorStructural(batch.ops) && !channel.sources.has(outcome.htmlDigest))
            keepSource(outcome.htmlDigest, legacy);
        }
        remember(batch.frameId, batch.from, outcome.htmlDigest);
        if (outcome.status === "written") session.current?.adoptSeq(outcome.seq);
        else session.current?.raiseWriteBase(outcome.seq);
        channel.failed = null;
        channel.notice = null;
        publishNotice(null);
        publishStatus("saved", null);
        if (fixedSync) schedulePreviewSync(batch, outcome.htmlDigest);
        if (mapped !== undefined) {
          const removed = "removed" in outcome ? outcome.removed : null;
          finishSlot(channel, mapped.slot, savedEventFor(channel, mapped.slot, outcome.htmlDigest, removed));
        } else markSettled(channel, batch.opId);
        scheduleExactWork(batch, outcome.htmlDigest);
        return true;
      }
      if (batch.baseOverride && (outcome.status === "conflict" || outcome.status === "rejected")) {
        const marked = channel.droppedReasons.get(batch.opId);
        if (outcome.status === "conflict") breakFrameSequence(channel, batch.frameId);
        const reason: InteriorDroppedReason = marked ?? (outcome.status === "rejected" ? "refused" : "conflict");
        if (mapped !== undefined) finishSlot(channel, mapped.slot, droppedEventFor(channel, mapped.slot, reason));
        else markSettled(channel, batch.opId);
        channel.batches = channel.batches.filter((entry) => entry.opId !== batch.opId);
        if (channel.failed?.opId === batch.opId) channel.failed = null;
        channel.notice = null;
        publishNotice(null);
        publishStatus(channel.batches.length > 0 ? "saving" : "idle", null);
        return true;
      }
      const retain = batch.retain !== false;
      if (!retain && (outcome.status === "rejected" || outcome.status === "conflict")) {
        if (mapped !== undefined)
          finishSlot(
            channel,
            mapped.slot,
            droppedEventFor(channel, mapped.slot, outcome.status === "conflict" ? "conflict" : "refused"),
          );
        else markSettled(channel, batch.opId);
        channel.batches = channel.batches.filter((entry) => entry.opId !== batch.opId);
        if (channel.failed?.opId === batch.opId) channel.failed = null;
        channel.notice = null;
        publishNotice(null);
        publishStatus(channel.batches.length > 0 ? "saving" : "idle", null);
        return true;
      }
      channel.failed = batch;
      if (outcome.status === "rejected" && mapped !== undefined) mapped.slot.refused = true;
      if (outcome.status === "conflict") {
        if (mapped !== undefined) finishSlot(channel, mapped.slot, droppedEventFor(channel, mapped.slot, "conflict"));
        else markSettled(channel, batch.opId);
      }
      if (
        mapped !== undefined &&
        (outcome.status === "rejected" || outcome.status === "failed" || outcome.status === "unconfirmed")
      ) {
        const group = channel.groups.get(mapped.slot.groupId);
        if (group !== undefined && !group.failureResolved) {
          group.failureResolved = true;
          group.resolveFailure?.({ code: settled.code, frameId: batch.frameId });
        }
      }
      if (settled.code === "unconfirmed") publishNotice(UNCONFIRMED_NOTICE);
      publishStatus(settled.status, settled.code);
      return false;
    },
    [
      artifactId,
      channel,
      keepSource,
      publishNotice,
      publishStatus,
      remember,
      scheduleExactWork,
      schedulePreviewSync,
      session,
    ],
  );

  const baseOf = useCallback(
    (batch: InteriorBatch): InteriorBatch => {
      const known = channel.written.get(batch.frameId);
      const next = {
        ...batch,
        baseSeq: session.current?.state.seq ?? batch.baseSeq,
        baseDigest: batch.baseOverride ? batch.baseDigest : (known?.to ?? batch.baseDigest),
        from: batch.baseOverride ? batch.from : batch.from || known?.from || batch.baseDigest,
      };
      const mapped = channel.slots.get(batch.opId);
      if (mapped !== undefined) {
        mapped.slot.baseDigest = next.baseDigest;
        mapped.slot.ops = next.ops;
      }
      return next;
    },
    [channel, session],
  );

  const prepareFixed = useCallback(
    (batch: InteriorBatch): InteriorBatch | null => {
      const frameId = batch.frameId;
      const fail = (): null => {
        const mapped = channel.slots.get(batch.opId);
        if (mapped !== undefined) finishSlot(channel, mapped.slot, droppedEventFor(channel, mapped.slot, "conflict"));
        breakFrameSequence(channel, frameId);
        channel.batches = channel.batches.filter((entry) => entry.opId !== batch.opId);
        if (channel.failed?.opId === batch.opId) channel.failed = null;
        channel.notice = null;
        publishNotice(null);
        publishStatus(channel.batches.length > 0 ? "saving" : "idle", null);
        return null;
      };
      const localKnown = channel.written.get(frameId)?.to ?? boundDigests.current.get(frameId) ?? null;
      if (localKnown === null) return fail();
      const resolved = resolveInteriorLineage(channel.lineage.get(frameId), batch.baseDigest, localKnown);
      if (resolved === null || resolved !== localKnown) return fail();
      let baseHtml = exactHtmlOf(channel, frameId, localKnown);
      if (baseHtml === null) baseHtml = rememberFrameExact(frameId, localKnown);
      if (baseHtml === null && typeof batch.baseHtml === "string" && digestOfHtml(batch.baseHtml) === localKnown) {
        keepExactHtml(channel, frameId, localKnown, batch.baseHtml);
        baseHtml = batch.baseHtml;
      }
      if (baseHtml === null) return fail();
      const mapped = channel.slots.get(batch.opId);
      if (mapped !== undefined) mapped.slot.baseDigest = localKnown;
      return { ...batch, baseDigest: localKnown, baseHtml };
    },
    [channel, publishNotice, publishStatus, rememberFrameExact],
  );

  const flushFrameWaiters = useCallback(() => {
    for (const [frameId, waiters] of frameWaiters.current) {
      if (channel.failed !== null) {
        frameWaiters.current.delete(frameId);
        for (const resolve of waiters) resolve(false);
        continue;
      }
      if (channel.status === "error" && channel.code === "unconfirmed") {
        frameWaiters.current.delete(frameId);
        for (const resolve of waiters) resolve(false);
        continue;
      }
      if (pendingPicks.current > 0) continue;
      if (channel.batches.some((batch) => batch.frameId === frameId)) continue;
      if (channel.exactWork !== null || channel.previewWork !== null) continue;
      if (channel.paused || waiting.current.length > 0) {
        frameWaiters.current.delete(frameId);
        for (const resolve of waiters) resolve(false);
        continue;
      }
      frameWaiters.current.delete(frameId);
      for (const resolve of waiters) resolve(true);
    }
  }, [channel]);
  exactDone.current = flushFrameWaiters;

  const waitForFrame = useCallback(
    (frameId: string): Promise<boolean> => {
      if (channel.failed !== null) return Promise.resolve(false);
      if (channel.status === "error" && channel.code === "unconfirmed") return Promise.resolve(false);
      if (
        pendingPicks.current === 0 &&
        channel.exactWork === null &&
        channel.previewWork === null &&
        !channel.paused &&
        waiting.current.length === 0 &&
        !channel.batches.some((batch) => batch.frameId === frameId)
      )
        return Promise.resolve(true);
      return new Promise<boolean>((resolve) => {
        const waiters = frameWaiters.current.get(frameId) ?? new Set<(ok: boolean) => void>();
        waiters.add(resolve);
        frameWaiters.current.set(frameId, waiters);
        void picking.current.then(() => {
          flushFrameWaiters();
        });
      });
    },
    [channel, flushFrameWaiters],
  );

  const ensureSceneForFrame = useCallback(
    async (frameId: string, allowRetry: boolean): Promise<boolean> => {
      const sessionNow = session.current;
      if (sessionNow === null) return true;
      const savedScene = (sessionNow as { savedBase?: Scene }).savedBase;
      const currentScene = (sessionNow.state as { scene?: Scene } | undefined)?.scene;
      if (savedScene === undefined || currentScene === undefined) return true;
      const saved = savedScene.frames.find((entry) => entry.id === frameId);
      const current = currentScene.frames.find((entry) => entry.id === frameId);
      if (saved?.locked !== true || current?.locked === true) return true;
      if (sessionNow.state.status === "error") {
        if (!allowRetry) return false;
        await sessionNow.retryNow();
      } else await sessionNow.flush();
      const after = (sessionNow as { savedBase?: Scene }).savedBase?.frames.find((entry) => entry.id === frameId);
      return after?.locked !== true;
    },
    [session],
  );

  const attempt = useCallback(
    async (batch: InteriorBatch): Promise<boolean> => {
      transport.current ??= transportOf(artifactId);
      const epoch = channel.resetEpoch;
      const sessionNow = session.current;
      const ready = await ensureSceneForFrame(batch.frameId, false);
      if (channel.resetEpoch !== epoch) return true;
      if (opSettled(channel, batch.opId)) return true;
      if (!ready) {
        channel.failed = batch;
        publishStatus("error", channel.code);
        return false;
      }
      sessionNow?.hold();
      try {
        if (sessionNow !== null) await sessionNow.flush();
        if (channel.resetEpoch !== epoch) return true;
        if (opSettled(channel, batch.opId)) return true;
        batch = {
          ...batch,
          baseSeq: session.current?.state.seq ?? batch.baseSeq,
        };
        const send = async (sent: InteriorBatch): Promise<InteriorWriteOutcome> => {
          channel.sent.add(sent.opId);
          beginInFlight(channel, sent.opId);
          try {
            if (sent.baseOverride)
              return await sendFixedInteriorWrite({
                transport: transport.current as InteriorWriteTransport,
                frameId: sent.frameId,
                ops: sent.ops,
                opId: sent.opId,
                baseSeq: sent.baseSeq,
                baseDigest: sent.baseDigest,
              });
            return await sendInteriorWrite({
              transport: transport.current as InteriorWriteTransport,
              frameId: sent.frameId,
              ops: sent.ops,
              opId: sent.opId,
              baseSeq: sent.baseSeq,
              baseDigest: sent.baseDigest,
              timeoutMs: INTERIOR_WRITE_TIMEOUT_MS,
            });
          } finally {
            endInFlight(channel, sent.opId);
          }
        };
        const outcome = await send(batch);
        if (
          !batch.baseOverride &&
          !opSettled(channel, batch.opId) &&
          !channel.dropped.has(batch.opId) &&
          outcome.status === "rejected" &&
          (outcome.reason === "forbidden-markup" || outcome.reason === "invalid-html")
        ) {
          if (batch.fallback !== null) {
            publishNotice("The formatted content could not be saved, so the text was saved without its formatting.");
            const fallbackBatch: InteriorBatch = { ...batch, ops: batch.fallback, fallback: null, opId: newOpId() };
            reassignSlot(channel, batch.opId, fallbackBatch);
            return settle(fallbackBatch, await send(fallbackBatch));
          }
        }
        return settle(batch, outcome);
      } finally {
        sessionNow?.release();
      }
    },
    [artifactId, channel, ensureSceneForFrame, publishNotice, publishStatus, session, settle],
  );

  const drain = useCallback(async () => {
    if (channel.running || channel.failed !== null || channel.paused) return;
    channel.running = true;
    const waitWork = async (): Promise<void> => {
      for (;;) {
        const exact = channel.exactWork;
        if (exact !== null) {
          await exact;
          if (channel.exactWork === exact) channel.exactWork = null;
          continue;
        }
        const preview = channel.previewWork;
        if (preview !== null) {
          await preview;
          if (channel.previewWork === preview) channel.previewWork = null;
          continue;
        }
        return;
      }
    };
    try {
      for (;;) {
        if (channel.paused) return;
        if (channel.exactWork !== null || channel.previewWork !== null) {
          await waitWork();
          continue;
        }
        if (channel.batches.length === 0) break;
        let batch = baseOf(channel.batches[0] as InteriorBatch);
        if (batch.baseOverride) {
          const prepared = prepareFixed(batch);
          if (prepared === null) continue;
          batch = prepared;
        }
        channel.batches[0] = batch;
        publishStatus("saving", null);
        const settled = await attempt(batch);
        if (!settled) return;
        channel.batches = channel.batches.filter((entry) => entry.opId !== batch.opId);
      }
      if (channel.status === "saving") publishStatus("idle", null);
    } finally {
      channel.running = false;
      flushFrameWaiters();
    }
  }, [attempt, baseOf, channel, flushFrameWaiters, prepareFixed, publishStatus]);

  const shownSceneDigestOf = useCallback((frameId: string): string | null => {
    const sessionNow = sessionRef.current?.current ?? null;
    const scene = (sessionNow?.state as { scene?: Scene } | undefined)?.scene;
    const fromSession = scene?.frames.find((entry) => entry.id === frameId) ?? null;
    if (fromSession !== null) return digestOfFrame(fromSession)?.digest ?? null;
    const fromFrameOf = frameOfRef.current?.(frameId) ?? null;
    if (fromFrameOf !== null) return digestOfFrame(fromFrameOf)?.digest ?? null;
    return frameRef.current?.id === frameId ? (digestOfFrame(frameRef.current)?.digest ?? null) : null;
  }, []);

  const requestRemoteScene = useCallback((frameId: string, digest: string | null) => {
    if (remoteAsked.current.has(frameId) && remoteAsked.current.get(frameId) === digest) return;
    remoteAsked.current.set(frameId, digest);
    retryRemoteRef.current?.();
  }, []);

  const bindPick = useCallback(
    (frameId: string, htmlSha256: string | null, html: string | null) => {
      if (htmlSha256 === null) return;
      const writtenDigest = channel.written.get(frameId)?.to ?? null;
      const sceneDigest = shownSceneDigestOf(frameId);
      if (htmlSha256 !== writtenDigest && htmlSha256 !== sceneDigest) {
        requestRemoteScene(frameId, htmlSha256);
        return;
      }
      remoteAsked.current.delete(frameId);
      const previous = boundDigests.current.get(frameId) ?? null;
      if ((previous !== null && previous !== htmlSha256) || (writtenDigest !== null && writtenDigest !== htmlSha256)) {
        breakFrameSequence(channel, frameId);
        if (writtenDigest !== null && writtenDigest !== htmlSha256) {
          const next = new Map(channel.written);
          next.delete(frameId);
          channel.written = next;
          setWritten(new Map(next));
        }
        const reload = channel.reloadVersions.get(frameId);
        if (reload !== undefined && reload !== htmlSha256) {
          const next = new Map(channel.reloadVersions);
          next.delete(frameId);
          channel.reloadVersions = next;
          const serials = new Map(channel.reloadSerials);
          serials.delete(frameId);
          channel.reloadSerials = serials;
          setReloads(new Map(next));
        }
      }
      boundDigests.current.set(frameId, htmlSha256);
      outdatedDigests.current.delete(frameId);
      if (html !== null) keepSource(htmlSha256, html);
      rememberFrameExact(frameId, htmlSha256);
    },
    [channel, keepSource, rememberFrameExact, requestRemoteScene, shownSceneDigestOf],
  );

  const bound = useCallback((frameId: string): boolean => boundDigests.current.has(frameId), []);

  const sourceOf = useCallback(
    (frameId: string): string | null =>
      channel.sources.get(channel.written.get(frameId)?.to ?? boundDigests.current.get(frameId) ?? "") ?? null,
    [channel],
  );

  const hasWritten = useCallback((frameId: string): boolean => channel.written.has(frameId), [channel]);

  const pendingStructureHtmlOf = useCallback(
    (frameId: string, sceneHtml: string | null): string | null => {
      const failed = channel.failed;
      if (failed === null || failed.frameId !== frameId) return null;
      const queued = channel.batches.filter((batch) => batch.frameId === frameId && batch.opId !== failed.opId);
      if (!interiorStructural(failed.ops) && !queued.some((batch) => interiorStructural(batch.ops))) return null;
      const baseHtml =
        exactHtmlOf(channel, frameId, failed.baseDigest) ??
        (sceneHtml !== null && digestOfHtml(sceneHtml) === failed.baseDigest ? sceneHtml : null);
      if (baseHtml === null) return null;
      let html = baseHtml;
      for (const batch of [failed, ...queued]) {
        const applied = applyArtboardOps(html, batch.ops);
        if (applied.rejection !== null) return null;
        html = applied.html;
      }
      return html;
    },
    [channel],
  );

  const forgetLineage = useCallback(
    (frameId?: string): void => {
      if (frameId !== undefined) {
        breakFrameSequence(channel, frameId);
        return;
      }
      const frames = new Set([...channel.lineage.keys(), ...channel.frameEpochs.keys()]);
      channel.lineage.clear();
      for (const frame of frames) channel.frameEpochs.set(frame, lineageEpochOf(channel, frame) + 1);
    },
    [channel],
  );

  const holdsEditsNow = useCallback(
    (): boolean => interiorChannelHoldsEdits(channel) || waiting.current.length > 0,
    [channel],
  );

  const holdsNow = useCallback(
    (): boolean =>
      interiorChannelHoldsEdits(channel) ||
      waiting.current.length > 0 ||
      channel.status === "saving" ||
      channel.running ||
      channel.previewWork !== null,
    [channel],
  );

  const resolveDigest = useCallback(
    async (frameId: string, expectedDigest: string): Promise<DigestResolution> => {
      const needsRead = (): boolean =>
        !channel.written.has(frameId) && (outdatedDigests.current.has(frameId) || !boundDigests.current.has(frameId));
      const known = (): string | null => channel.written.get(frameId)?.to ?? boundDigests.current.get(frameId) ?? null;
      const shown = (digest: string): boolean =>
        channel.written.get(frameId)?.to === digest || shownSceneDigestOf(frameId) === digest;
      if (needsRead()) {
        const epoch = channel.resetEpoch;
        const current = reads.current.get(frameId);
        let shared = current !== undefined && current.epoch === epoch ? current : null;
        if (shared === null) {
          const entry: SharedRead = { epoch, promise: fetchArtboardPick(artifactId, frameId) };
          entry.promise = entry.promise.finally(() => {
            if (reads.current.get(frameId) === entry) reads.current.delete(frameId);
          });
          reads.current.set(frameId, entry);
          shared = entry;
        }
        const pick = await shared.promise;
        if (channel.resetEpoch !== epoch) return { kind: "ready", digest: known() };
        if (needsRead()) {
          if (pick === null) return { kind: "waiting" };
          if (pick.htmlSha256 === null || !shown(pick.htmlSha256)) {
            requestRemoteScene(frameId, pick.htmlSha256);
            return { kind: "conflict", currentDigest: pick.htmlSha256 };
          }
          bindPick(frameId, pick.htmlSha256, pick.html);
        } else {
          const digest = known();
          if (digest !== expectedDigest) return { kind: "conflict", currentDigest: digest };
        }
      }
      return { kind: "ready", digest: known() };
    },
    [artifactId, bindPick, channel, requestRemoteScene, shownSceneDigestOf],
  );

  const frameFor = useCallback((frameId: string | undefined): SceneFrame | null => {
    if (frameId === undefined) return frameRef.current;
    const known = frameOfRef.current?.(frameId) ?? null;
    if (known !== null) return known;
    return frameRef.current?.id === frameId ? frameRef.current : null;
  }, []);

  const editableFrameFor = useCallback(
    (frameId: string | undefined, targetId: string): SceneFrame | null => {
      const frame = frameFor(frameId);
      if (frame === null || frame.id !== targetId) return null;
      if (!interiorFrameWritable(frame)) return null;
      if (frame.locked === true) return null;
      if (sessionRef.current.current?.state.status === "readonly") return null;
      if (canEditRef.current !== undefined && !canEditRef.current()) return null;
      return frame;
    },
    [frameFor],
  );

  const processEdit = async (item: WaitingEdit): Promise<void> => {
    const dropWaiting = (): void => {
      const index = waiting.current.indexOf(item);
      if (index >= 0) waiting.current.splice(index, 1);
    };
    const giveUp = (): void => {
      dropWaiting();
      if (item.group.settled) return;
      item.group.building = false;
      maybeResolveGroup(channel, item.group);
    };
    if (item.group.cancelled) {
      dropWaiting();
      return;
    }
    if (!waiting.current.includes(item) && waiting.current.length > 0) {
      waiting.current.push(item);
      return;
    }
    const opened = editableFrameFor(item.frameId, item.targetId);
    if (opened === null) {
      giveUp();
      return;
    }
    const build = (digestValue: string | null, conflict: { readonly currentDigest: string | null } | null): void => {
      const digest =
        conflict !== null
          ? item.expectedDigest
          : item.fixed
            ? digestValue
            : interiorWriteDigestOf(channel.written.get(opened.id)?.to ?? null, digestValue);
      if (digest === null) {
        dropWaiting();
        unboundName.current = item.name ?? null;
        publishStatus("error", "unconfirmed");
        item.group.building = false;
        maybeResolveGroup(channel, item.group);
        return;
      }
      const known = conflict === null ? channel.written.get(opened.id) : undefined;
      const baseDigest = conflict !== null ? item.expectedDigest : (item.options.baseDigest ?? known?.to ?? digest);
      const from = conflict !== null ? item.expectedDigest : (known?.from ?? digest);
      if (item.fixed && typeof item.options.baseHtml === "string" && digestOfHtml(item.options.baseHtml) === baseDigest)
        keepExactHtml(channel, opened.id, baseDigest, item.options.baseHtml);
      rememberFrameExact(opened.id, baseDigest);
      const chunks = interiorChunksOf(item.ops);
      if (item.fixed && chunks.length !== 1) {
        const opId = newOpId();
        const slot: InteriorPendingSlot = {
          groupId: item.group.id,
          opId,
          frameId: opened.id,
          ops: item.ops,
          baseDigest,
          state: "pending",
        };
        item.group.slots.add(slot);
        channel.slots.set(opId, { group: item.group, slot });
        finishSlot(channel, slot, droppedEventFor(channel, slot, "refused"));
        item.group.building = false;
        maybeResolveGroup(channel, item.group);
        return;
      }
      if (chunks.length === 0) {
        dropWaiting();
        item.group.building = false;
        maybeResolveGroup(channel, item.group);
        return;
      }
      dropWaiting();
      const built: InteriorBatch[] = [];
      for (const chunk of chunks) {
        const opId = newOpId();
        const batch: InteriorBatch = {
          frameId: opened.id,
          ops: chunk,
          fallback: item.fallback,
          opId,
          baseSeq: session.current?.state.seq ?? 0,
          baseDigest,
          from,
          ...(item.name === undefined ? {} : { name: item.name }),
          ...(item.options.retain === false ? { retain: false } : {}),
          ...(item.fixed
            ? {
                baseOverride: true,
                fixedBase: true,
                baseHtml: item.options.baseHtml ?? null,
                ...(item.options.restores === undefined ? {} : { restores: item.options.restores }),
                recorded: item.recorded,
                lineageEpoch: item.epochAtQueue,
              }
            : {}),
        };
        channel.batches.push(batch);
        built.push(batch);
        const slot: InteriorPendingSlot = {
          groupId: item.group.id,
          opId,
          frameId: opened.id,
          ops: chunk,
          baseDigest,
          state: "pending",
        };
        item.group.slots.add(slot);
        channel.slots.set(opId, { group: item.group, slot });
      }
      item.group.building = false;
      if (conflict !== null) {
        for (const batch of built)
          settle(batch, {
            status: "conflict",
            reason: "stale_artboard",
            currentSeq: null,
            currentHtmlDigest: conflict.currentDigest,
          });
        return;
      }
      maybeResolveGroup(channel, item.group);
      void drain();
    };
    if (item.fixed) {
      build(item.options.baseDigest ?? null, null);
      return;
    }
    const resolution = await resolveDigest(opened.id, item.expectedDigest);
    if (item.group.cancelled) {
      dropWaiting();
      return;
    }
    if (editableFrameFor(item.frameId, item.targetId) === null) {
      giveUp();
      return;
    }
    if (resolution.kind === "waiting") {
      if (!waiting.current.includes(item)) waiting.current.push(item);
      unboundName.current = item.name ?? null;
      publishStatus("error", "network");
      return;
    }
    if (resolution.kind === "conflict") {
      build(item.expectedDigest, { currentDigest: resolution.currentDigest });
      return;
    }
    build(resolution.digest, null);
  };

  const resumeWaiting = useCallback(async (): Promise<void> => {
    if (waiting.current.length === 0) return;
    pendingPicks.current += 1;
    publishStatus("saving", null);
    const run = picking.current.then(async () => {
      try {
        while (waiting.current.length > 0) {
          const item = waiting.current[0];
          if (item === undefined) break;
          if (item.group.cancelled) {
            waiting.current.shift();
            continue;
          }
          const before = waiting.current.length;
          await processEdit(item);
          if (waiting.current[0] === item && waiting.current.length === before) break;
        }
      } finally {
        pendingPicks.current -= 1;
        settleIdleStatus();
        flushFrameWaiters();
      }
    });
    const guarded = run.catch((error: unknown) => {
      console.error(error);
    });
    picking.current = guarded;
    await guarded;
  }, [flushFrameWaiters, processEdit, publishStatus, settleIdleStatus]);

  const enqueue = useCallback(
    (
      ops: readonly ArtboardOp[],
      fallback: readonly ArtboardOp[] | null = null,
      frameId?: string,
      name?: string,
      options: EnqueueOptions = {},
    ) => {
      const target = frameFor(frameId);
      if (!interiorFrameWritable(target) || ops.length === 0)
        return {
          settled: Promise.resolve(false),
          outcome: Promise.resolve("dropped" as const),
          digest: Promise.resolve(null),
          baseDigest: Promise.resolve(null),
          failure: new Promise<InteriorWriteFailureInfo>(() => {}),
        };
      const expectedDigest = digestOfFrame(target)?.digest ?? digestOfHtml(frameHtmlOf(target) ?? "");
      rememberSceneExact();
      rememberFrameExact(target.id, expectedDigest);
      const fixed = options.baseDigest !== undefined;
      const recorded = options.recorded === true || options.retain === false;
      if (!fixed || !recorded) breakFrameSequence(channel, target.id);
      const epochAtQueue = lineageEpochOf(channel, target.id);
      const { group, settled, outcome, digest: confirmedDigest, baseDigest, failure } = createPendingGroup(channel);
      if (channel.failed === null && waiting.current.length === 0 && !channel.paused) publishStatus("saving", null);
      const item: WaitingEdit = {
        frameId,
        targetId: target.id,
        ops,
        fallback,
        name,
        options,
        expectedDigest,
        group,
        fixed,
        recorded,
        epochAtQueue,
      };
      pendingPicks.current += 1;
      picking.current = picking.current
        .then(async () => {
          try {
            await processEdit(item);
          } finally {
            pendingPicks.current -= 1;
            settleIdleStatus();
            flushFrameWaiters();
          }
        })
        .catch((error: unknown) => {
          console.error(error);
          const index = waiting.current.indexOf(item);
          if (index >= 0) waiting.current.splice(index, 1);
          const transportNow = transport.current ?? (transport.current = transportOf(artifactId));
          cancelPendingGroup(channel, transportNow, group);
        });
      return { settled, outcome, digest: confirmedDigest, baseDigest, failure };
    },
    [
      artifactId,
      channel,
      drain,
      flushFrameWaiters,
      frameFor,
      processEdit,
      publishStatus,
      rememberFrameExact,
      rememberSceneExact,
      settleIdleStatus,
    ],
  );

  const sendUnconfirmed = useCallback(
    async (
      batch: InteriorBatch,
      flushScene: boolean,
    ): Promise<{ readonly settled: boolean; readonly result: ConfirmFailedOutcome }> => {
      const epoch = channel.resetEpoch;
      const run = async (): Promise<{ readonly settled: boolean; readonly result: ConfirmFailedOutcome }> => {
        transport.current ??= transportOf(artifactId);
        const sessionNow = session.current;
        const ready = await ensureSceneForFrame(batch.frameId, true);
        if (channel.resetEpoch !== epoch) return { settled: false, result: "unknown" };
        if (opSettled(channel, batch.opId)) return { settled: true, result: "unknown" };
        if (!ready) {
          channel.failed = batch;
          publishStatus("error", channel.code);
          return { settled: false, result: "unknown" };
        }
        sessionNow?.hold();
        publishStatus("saving", null);
        try {
          if (flushScene && sessionNow !== null) await sessionNow.flush();
          if (channel.resetEpoch !== epoch) return { settled: false, result: "unknown" };
          if (opSettled(channel, batch.opId)) return { settled: true, result: "unknown" };
          channel.sent.add(batch.opId);
          beginInFlight(channel, batch.opId);
          let outcome: InteriorWriteOutcome;
          try {
            outcome = batch.baseOverride
              ? await fixedStateOutcome(
                  transport.current as InteriorWriteTransport,
                  batch.frameId,
                  batch.opId,
                  batch.baseDigest,
                )
              : await retryInteriorWrite({
                  transport: transport.current as InteriorWriteTransport,
                  frameId: batch.frameId,
                  ops: batch.ops,
                  opId: batch.opId,
                  baseSeq: batch.baseSeq,
                  baseDigest: batch.baseDigest,
                  timeoutMs: INTERIOR_WRITE_TIMEOUT_MS,
                });
          } finally {
            endInFlight(channel, batch.opId);
          }
          const saved = interiorSettledOf(outcome).saved;
          if (!settle(batch, outcome)) {
            const definite = outcome.status === "rejected" || outcome.status === "conflict";
            return { settled: false, result: definite ? "absent" : "unknown" };
          }
          channel.batches = channel.batches.filter((entry) => entry.opId !== batch.opId);
          return { settled: true, result: saved ? "landed" : "absent" };
        } finally {
          sessionNow?.release();
        }
      };
      const promise = run();
      const confirm = promise.then(
        (attempt) => attempt.result,
        () => "unknown" as const,
      );
      attempts.current.set(batch.opId, { epoch, promise: confirm });
      try {
        return await promise;
      } finally {
        if (attempts.current.get(batch.opId)?.promise === confirm) attempts.current.delete(batch.opId);
      }
    },
    [artifactId, channel, ensureSceneForFrame, publishStatus, session, settle],
  );

  const retry = useCallback(async () => {
    const allowed = interiorRetryAllowed({
      paused: channel.paused,
      status: channel.status,
      sceneReadonly: session.current?.state.status === "readonly",
    });
    if (!allowed) return;
    if (channel.running) return;
    if (waiting.current.length > 0) {
      await resumeWaiting();
      void drain();
      return;
    }
    const batch = channel.failed ?? channel.batches[0];
    if (batch === undefined) return;
    if (opSettled(channel, batch.opId)) return;
    if (channel.inFlight.has(batch.opId)) return;
    const current = baseOf(batch);
    channel.batches[0] = current;
    await sendUnconfirmed(current, true);
    void drain();
  }, [baseOf, channel, drain, resumeWaiting, sendUnconfirmed, session]);

  const resolvePending = useCallback(async (): Promise<UncertainResolution> => {
    const batch = channel.failed ?? channel.batches[0];
    if (batch === undefined) return "none";
    const allowed = interiorRetryAllowed({
      paused: false,
      status: channel.status,
      sceneReadonly: session.current?.state.status === "readonly",
    });
    if (!allowed) return "refused";
    const current = baseOf(batch);
    channel.batches[0] = current;
    return (await sendUnconfirmed(current, false)).settled ? "settled" : "unresolved";
  }, [baseOf, channel, sendUnconfirmed, session]);

  const pause = useCallback(() => {
    channel.paused = true;
  }, [channel]);

  const resume = useCallback(() => {
    channel.paused = false;
    if (channel.failed !== null && channel.code !== "network") return;
    if (channel.failed !== null || channel.batches.length > 0) {
      void retry();
      return;
    }
    void drain();
  }, [channel, drain, retry]);

  const dropRemoved = useCallback(
    (
      htmlOf: (frameId: string) => string | null,
      onRemoved?: (frameId: string, nodeIds: readonly string[]) => void,
    ): boolean => {
      const failed = channel.failed;
      if (failed === null) return false;
      const source = channel.sources.get(failed.baseDigest);
      const now = htmlOf(failed.frameId);
      const dropped = interiorRemovedBatches({
        failed,
        batches: channel.batches,
        removed: (nodeId) => now === null || (source !== undefined && elementFateIn(source, now, nodeId) === "removed"),
      });
      if (dropped.size === 0) return false;
      if (onRemoved !== undefined) {
        const nodeIds = new Set<string>();
        for (const batch of [failed, ...channel.batches]) {
          if (!dropped.has(batch.opId)) continue;
          for (const op of batch.ops) if ("nodeId" in op) nodeIds.add(op.nodeId);
        }
        onRemoved(failed.frameId, [...nodeIds]);
      }
      breakFrameSequence(channel, failed.frameId);
      const transportNow = transport.current ?? (transport.current = transportOf(artifactId));
      for (const opId of dropped) {
        markDropped(channel, opId, "removed");
        const mapped = channel.slots.get(opId);
        if (mapped !== undefined) dropPendingSlot(channel, transportNow, mapped.slot);
      }
      channel.batches = channel.batches.filter((batch) => !dropped.has(batch.opId));
      if (!dropped.has(failed.opId)) return true;
      channel.failed = channel.batches.find((batch) => batch.frameId === failed.frameId) ?? null;
      if (channel.failed !== null) {
        publishStatus("conflict", channel.code);
        return true;
      }
      publishNotice(null);
      publishStatus(channel.batches.length > 0 ? "saving" : "idle", null);
      return true;
    },
    [artifactId, channel, publishNotice, publishStatus],
  );

  const confirmFailed = useCallback(async (): Promise<ConfirmFailedOutcome> => {
    const failed = channel.failed;
    if (failed === null) return "absent";
    if (opSettled(channel, failed.opId)) return "absent";
    if (!channel.sent.has(failed.opId)) return "absent";
    const refused = channel.slots.get(failed.opId)?.slot.refused === true;
    if (channel.status === "conflict" || refused) return "absent";
    const attempt = attempts.current.get(failed.opId);
    if (attempt !== undefined) {
      const result = await attempt.promise;
      if (channel.resetEpoch !== attempt.epoch) return "unknown";
      if (channel.failed !== null && channel.failed.opId !== failed.opId) return "unknown";
      return result;
    }
    const existing = confirmReads.current.get(failed.opId);
    if (existing !== undefined && existing.epoch === channel.resetEpoch) {
      const result = await existing.promise;
      if (channel.resetEpoch !== existing.epoch) return "unknown";
      return result;
    }
    if (channel.inFlight.has(failed.opId)) return "unknown";
    const epoch = channel.resetEpoch;
    const read = (async (): Promise<ConfirmFailedOutcome> => {
      transport.current ??= transportOf(artifactId);
      const receipt = await (transport.current as InteriorWriteTransport).state(
        failed.frameId,
        failed.opId,
        INTERIOR_WRITE_TIMEOUT_MS,
      );
      if (channel.resetEpoch !== epoch || channel.failed?.opId !== failed.opId) return "unknown";
      if (receipt?.opApplied === true) {
        if (!settle(failed, writtenFromReceipt(receipt))) return "unknown";
        channel.batches = channel.batches.filter((entry) => entry.opId !== failed.opId);
        void drain();
        return "landed";
      }
      if (receipt?.opApplied === false) return "absent";
      return "unknown";
    })();
    confirmReads.current.set(failed.opId, { epoch, promise: read });
    try {
      const result = await read;
      if (channel.resetEpoch !== epoch) return "unknown";
      if (result === "absent" && channel.failed?.opId !== failed.opId) return "unknown";
      if (result === "landed" && channel.failed !== null && channel.failed.opId !== failed.opId) return "unknown";
      return result;
    } finally {
      if (confirmReads.current.get(failed.opId)?.promise === read) confirmReads.current.delete(failed.opId);
    }
  }, [artifactId, channel, drain, settle]);

  const failedNow = useCallback((): boolean => channel.failed !== null, [channel]);

  const discardFailed = useCallback(
    (
      options: { readonly hold?: boolean } = {},
    ): { readonly ops: readonly ArtboardOp[]; readonly frameId: string } | null => {
      const failed = channel.failed;
      if (failed === null) return null;
      markDropped(channel, failed.opId, "removed");
      const mapped = channel.slots.get(failed.opId);
      if (mapped !== undefined && mapped.slot.state === "pending") {
        finishSlot(channel, mapped.slot, droppedEventFor(channel, mapped.slot, "removed"));
      }
      channel.batches = channel.batches.filter((entry) => entry.opId !== failed.opId);
      channel.failed = null;
      channel.notice = null;
      publishNotice(null);
      if (options.hold === true) {
        channel.paused = true;
        publishStatus("idle", null);
        return { ops: failed.ops, frameId: failed.frameId };
      }
      const remaining = channel.batches.length > 0 || waiting.current.length > 0;
      publishStatus(remaining ? "saving" : "idle", null);
      if (channel.batches.length > 0) void drain();
      else if (waiting.current.length > 0) void resumeWaiting();
      return { ops: failed.ops, frameId: failed.frameId };
    },
    [channel, drain, publishNotice, publishStatus, resumeWaiting],
  );

  const reset = useCallback(() => {
    channel.resetEpoch += 1;
    const transportNow = transport.current ?? (transport.current = transportOf(artifactId));
    for (const batch of channel.batches) markDropped(channel, batch.opId, "reset");
    if (channel.failed !== null) markDropped(channel, channel.failed.opId, "reset");
    for (const group of Array.from(channel.groups.values())) cancelPendingGroup(channel, transportNow, group);
    waiting.current = [];
    reads.current.clear();
    remoteAsked.current.clear();
    channel.sources = new Map();
    channel.exact = new Map();
    channel.lineage = new Map();
    channel.frameEpochs = new Map();
    channel.exactWork = null;
    channel.previewWork = null;
    channel.reloadVersions = new Map();
    channel.reloadSerials = new Map();
    for (const frameId of boundDigests.current.keys()) outdatedDigests.current.add(frameId);
    boundDigests.current = new Map();
    setBindRun((run) => run + 1);
    channel.batches = [];
    channel.failed = null;
    channel.written = new Map();
    channel.paused = false;
    channel.status = "idle";
    channel.code = null;
    channel.notice = null;
    setWritten(new Map());
    setReloads(new Map());
    setNotice(null);
    setStatus("idle");
    setCode(null);
  }, [artifactId, channel]);

  const suppressed = useCallback(
    (target: SceneFrame): boolean => {
      const entry = written.get(target.id);
      if (entry === undefined) return false;
      if (artboardHtmlDigestOf(target) === undefined) {
        const digest = digestOfFrame(target)?.digest;
        if (digest !== undefined && digest !== entry.from) return false;
      }
      return interiorSuppressedOf(entry, boundDigests.current.get(target.id));
    },
    [written],
  );

  const savedVersion = (frameId: string): SavedArtboardVersion => {
    if (channel.failed === null && channel.batches.some((batch) => batch.frameId === frameId)) return "saving";
    return written.get(frameId)?.to ?? null;
  };

  const reloadVersion = (frameId: string): string | null => {
    const version = reloads.get(frameId);
    if (version === undefined) return null;
    return `${version}:${channel.reloadSerials.get(frameId) ?? 0}`;
  };

  return {
    status,
    code,
    notice,
    savedVersion,
    reloadVersion,
    failedEdit: channel.failed?.opId ?? null,
    failedName: channel.failed === null ? unboundName.current : (channel.failed.name ?? null),
    written,
    suppressed,
    holdsEdits: interiorChannelHoldsEdits(channel) || waiting.current.length > 0,
    holdsEditsNow,
    paused: channel.paused,
    enqueue,
    retry,
    resolvePending,
    resume,
    pause,
    reset,
    bindPick,
    bindRun,
    bound,
    sourceOf,
    pendingStructureHtmlOf,
    forgetLineage,
    hasWritten,
    holdsNow,
    failedNow,
    dropRemoved,
    confirmFailed,
    discardFailed,
    waitForFrame,
  };
}
export type InteriorWrites = ReturnType<typeof useInteriorWrites>;
