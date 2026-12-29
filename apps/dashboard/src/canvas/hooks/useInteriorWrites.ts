import { useCallback, useEffect, useRef, useState } from "react";

import type { ArtboardOp } from "@artiflow/domain/artboard-edits";
import type { Scene, SceneFrame } from "@artiflow/domain/scene";

import {
  INTERIOR_WRITE_TIMEOUT_MS,
  interiorHtmlPath,
  interiorSettledOf,
  parseInteriorWriteStateValue,
  retryInteriorWrite,
  sendInteriorWrite,
  type InteriorWriteBody,
  type InteriorWriteOutcome,
  type InteriorWriteTransport,
} from "../interior-write.ts";
import type { SceneAutosave, UncertainResolution } from "../scene-autosave.ts";

import { fetchArtboardPick } from "../artboard-source.ts";
import { elementFateIn } from "../element-fate-dom.ts";
import {
  interiorChunksOf,
  interiorPinnedOf,
  interiorRemovedBatches,
  interiorStructural,
  interiorFrameWritable,
  interiorSuppressedOf,
  interiorWriteDigestOf,
  type InteriorBatch,
  type InteriorWrittenFrame,
} from "../interior-queue.ts";
import { interiorChannel, interiorChannelHoldsEdits, interiorRetryAllowed } from "../interior-retention.ts";

export type { InteriorWriteStatus } from "../interior-write.ts";

export type SavedArtboardVersion = string | "saving" | null;

type InteriorWriteStatus = "idle" | "saving" | "saved" | "conflict" | "error";

const UNCONFIRMED_NOTICE =
  "The artboard edit was not confirmed. Reload from the server before editing this artboard again.";

const MAX_SOURCES = 12;

const newOpId = (): string => {
  const uuid = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function" ? crypto.randomUUID() : "";
  if (uuid !== "") return `op-${uuid}`;
  return `op-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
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
}: {
  artifactId: string;
  frame: SceneFrame | null;
  session: { readonly current: SceneAutosave | null };
  frameOf?: (frameId: string) => SceneFrame | null;
}) {
  const channel = interiorChannel(artifactId);
  const [status, setStatus] = useState<InteriorWriteStatus>(channel.status);
  const [code, setCode] = useState<string | null>(channel.code);
  const [notice, setNotice] = useState<string | null>(channel.notice);
  const [written, setWritten] = useState<ReadonlyMap<string, InteriorWrittenFrame>>(() => new Map(channel.written));
  const frameRef = useRef<SceneFrame | null>(frame);
  const frameOfRef = useRef(frameOf);
  frameOfRef.current = frameOf;
  const transport = useRef<InteriorWriteTransport | null>(null);
  const boundDigests = useRef(new Map<string, string>());
  const outdatedDigests = useRef(new Set<string>());
  const unboundName = useRef<string | null>(null);
  const [bindRun, setBindRun] = useState(0);
  const picking = useRef<Promise<void>>(Promise.resolve());
  const pendingPicks = useRef(0);
  const frameWaiters = useRef(new Map<string, Set<(ok: boolean) => void>>());

  useEffect(() => {
    frameRef.current = frame;
  }, [frame]);

  useEffect(() => {
    setStatus(channel.status);
    setCode(channel.code);
    setNotice(channel.notice);
    setWritten(new Map(channel.written));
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

  const settle = useCallback(
    (batch: InteriorBatch, outcome: InteriorWriteOutcome): boolean => {
      const settled = interiorSettledOf(outcome);
      if (settled.saved && (outcome.status === "written" || outcome.status === "unchanged")) {
        const source = channel.sources.get(batch.baseDigest);
        if (source !== undefined && !interiorStructural(batch.ops) && !channel.sources.has(outcome.htmlDigest))
          keepSource(outcome.htmlDigest, source);
        remember(batch.frameId, batch.from, outcome.htmlDigest);
        session.current?.adoptSeq(outcome.seq);
        channel.failed = null;
        channel.notice = null;
        publishNotice(null);
        publishStatus("saved", null);
        return true;
      }
      if (channel.dropped.has(batch.opId)) {
        const waiting = channel.batches.some((entry) => entry.opId !== batch.opId);
        if (channel.failed === null && !waiting && channel.status === "saving") publishStatus("idle", null);
        return true;
      }
      channel.failed = batch;
      if (settled.code === "unconfirmed") publishNotice(UNCONFIRMED_NOTICE);
      publishStatus(settled.status, settled.code);
      return false;
    },
    [channel, keepSource, publishNotice, publishStatus, remember, session],
  );

  const baseOf = useCallback(
    (batch: InteriorBatch): InteriorBatch => {
      const known = channel.written.get(batch.frameId);
      return {
        ...batch,
        baseSeq: session.current?.state.seq ?? batch.baseSeq,
        baseDigest: known?.to ?? batch.baseDigest,
        from: batch.from || known?.from || batch.baseDigest,
      };
    },
    [channel, session],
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
      if (channel.paused) {
        frameWaiters.current.delete(frameId);
        for (const resolve of waiters) resolve(false);
        continue;
      }
      frameWaiters.current.delete(frameId);
      for (const resolve of waiters) resolve(true);
    }
  }, [channel]);

  const waitForFrame = useCallback(
    (frameId: string): Promise<boolean> => {
      if (channel.failed !== null) return Promise.resolve(false);
      if (channel.status === "error" && channel.code === "unconfirmed") return Promise.resolve(false);
      if (pendingPicks.current === 0 && !channel.paused && !channel.batches.some((batch) => batch.frameId === frameId))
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
      const sessionNow = session.current;
      const ready = await ensureSceneForFrame(batch.frameId, false);
      if (!ready) {
        channel.failed = batch;
        publishStatus("error", channel.code);
        return false;
      }
      sessionNow?.hold();
      try {
        if (sessionNow !== null) await sessionNow.flush();
        const outcome = await sendInteriorWrite({
          transport: transport.current,
          frameId: batch.frameId,
          ops: batch.ops,
          opId: batch.opId,
          baseSeq: batch.baseSeq,
          baseDigest: batch.baseDigest,
          timeoutMs: INTERIOR_WRITE_TIMEOUT_MS,
        });
        if (
          !channel.dropped.has(batch.opId) &&
          outcome.status === "rejected" &&
          (outcome.reason === "forbidden-markup" || outcome.reason === "invalid-html")
        ) {
          if (batch.fallback !== null) {
            publishNotice("The formatted content could not be saved, so the text was saved without its formatting.");
            const fallbackBatch: InteriorBatch = { ...batch, ops: batch.fallback, fallback: null, opId: newOpId() };
            return settle(
              fallbackBatch,
              await sendInteriorWrite({
                transport: transport.current,
                frameId: fallbackBatch.frameId,
                ops: fallbackBatch.ops,
                opId: fallbackBatch.opId,
                baseSeq: fallbackBatch.baseSeq,
                baseDigest: fallbackBatch.baseDigest,
                timeoutMs: INTERIOR_WRITE_TIMEOUT_MS,
              }),
            );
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
    try {
      while (channel.batches.length > 0) {
        if (channel.paused) return;
        const batch = baseOf(channel.batches[0] as InteriorBatch);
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
  }, [attempt, baseOf, channel, flushFrameWaiters, publishStatus]);

  const bindPick = useCallback(
    (frameId: string, htmlSha256: string | null, html: string | null) => {
      if (htmlSha256 === null) return;
      boundDigests.current.set(frameId, htmlSha256);
      outdatedDigests.current.delete(frameId);
      if (html !== null) keepSource(htmlSha256, html);
    },
    [keepSource],
  );

  const bound = useCallback((frameId: string): boolean => boundDigests.current.has(frameId), []);

  const sourceOf = useCallback(
    (frameId: string): string | null =>
      channel.sources.get(channel.written.get(frameId)?.to ?? boundDigests.current.get(frameId) ?? "") ?? null,
    [channel],
  );

  const hasWritten = useCallback((frameId: string): boolean => channel.written.has(frameId), [channel]);

  const holdsNow = useCallback(
    (): boolean => interiorChannelHoldsEdits(channel) || channel.status === "saving" || channel.running,
    [channel],
  );

  const resolveDigest = useCallback(
    async (frameId: string): Promise<string | null> => {
      if (!channel.written.has(frameId) && outdatedDigests.current.has(frameId)) {
        const pick = await fetchArtboardPick(artifactId, frameId);
        if (outdatedDigests.current.has(frameId)) bindPick(frameId, pick?.htmlSha256 ?? null, pick?.html ?? null);
      }
      return channel.written.get(frameId)?.to ?? boundDigests.current.get(frameId) ?? null;
    },
    [artifactId, bindPick, channel],
  );

  const frameFor = useCallback((frameId: string | undefined): SceneFrame | null => {
    if (frameId === undefined) return frameRef.current;
    const known = frameOfRef.current?.(frameId) ?? null;
    if (known !== null) return known;
    return frameRef.current?.id === frameId ? frameRef.current : null;
  }, []);
  const enqueue = useCallback(
    (ops: readonly ArtboardOp[], fallback: readonly ArtboardOp[] | null = null, frameId?: string, name?: string) => {
      const target = frameFor(frameId);
      if (!interiorFrameWritable(target) || ops.length === 0) return;
      if (channel.failed === null && !channel.paused) publishStatus("saving", null);
      pendingPicks.current += 1;
      picking.current = picking.current.then(async () => {
        try {
          const opened = frameFor(frameId);
          if (!interiorFrameWritable(opened) || opened.id !== target.id) return;
          const resolved = await resolveDigest(opened.id);
          const digest = interiorWriteDigestOf(channel.written.get(opened.id)?.to ?? null, resolved);
          if (digest === null) {
            unboundName.current = name ?? null;
            publishStatus("error", "unconfirmed");
            return;
          }
          const known = channel.written.get(opened.id);
          const baseDigest = known?.to ?? digest;
          const from = known?.from ?? digest;
          for (const chunk of interiorChunksOf(ops)) {
            channel.batches.push({
              frameId: opened.id,
              ops: chunk,
              fallback,
              opId: newOpId(),
              baseSeq: session.current?.state.seq ?? 0,
              baseDigest,
              from,
              ...(name === undefined ? {} : { name }),
            });
          }
          void drain();
        } finally {
          pendingPicks.current -= 1;
          flushFrameWaiters();
        }
      });
    },
    [channel, drain, flushFrameWaiters, frameFor, publishStatus, resolveDigest, session],
  );

  const sendUnconfirmed = useCallback(
    async (batch: InteriorBatch, flushScene: boolean): Promise<boolean> => {
      transport.current ??= transportOf(artifactId);
      const sessionNow = session.current;
      const ready = await ensureSceneForFrame(batch.frameId, true);
      if (!ready) {
        channel.failed = batch;
        publishStatus("error", channel.code);
        return false;
      }
      sessionNow?.hold();
      publishStatus("saving", null);
      try {
        if (flushScene && sessionNow !== null) await sessionNow.flush();
        const outcome = await retryInteriorWrite({
          transport: transport.current,
          frameId: batch.frameId,
          ops: batch.ops,
          opId: batch.opId,
          baseSeq: batch.baseSeq,
          baseDigest: batch.baseDigest,
          timeoutMs: INTERIOR_WRITE_TIMEOUT_MS,
        });
        if (!settle(batch, outcome)) return false;
        channel.batches = channel.batches.filter((entry) => entry.opId !== batch.opId);
        return true;
      } finally {
        sessionNow?.release();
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
    const batch = channel.failed ?? channel.batches[0];
    if (batch === undefined) return;
    const current = baseOf(batch);
    channel.batches[0] = current;
    await sendUnconfirmed(current, true);
    void drain();
  }, [baseOf, channel, drain, sendUnconfirmed, session]);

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
    return (await sendUnconfirmed(current, false)) ? "settled" : "unresolved";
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
    (htmlOf: (frameId: string) => string | null): boolean => {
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
      for (const opId of dropped) channel.dropped.add(opId);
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
    [channel, publishNotice, publishStatus],
  );

  const failedNow = useCallback((): boolean => channel.failed !== null, [channel]);

  const reset = useCallback(() => {
    for (const batch of channel.batches) channel.dropped.add(batch.opId);
    channel.sources = new Map();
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
    setNotice(null);
    setStatus("idle");
    setCode(null);
  }, [channel]);

  const suppressed = useCallback(
    (target: SceneFrame): boolean => interiorSuppressedOf(written.get(target.id), boundDigests.current.get(target.id)),
    [written],
  );

  const savedVersion = (frameId: string): SavedArtboardVersion => {
    if (channel.failed === null && channel.batches.some((batch) => batch.frameId === frameId)) return "saving";
    return written.get(frameId)?.to ?? null;
  };

  return {
    status,
    code,
    notice,
    savedVersion,
    failedEdit: channel.failed?.opId ?? null,
    failedName: channel.failed === null ? unboundName.current : (channel.failed.name ?? null),
    written,
    suppressed,
    holdsEdits: interiorChannelHoldsEdits(channel),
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
    hasWritten,
    holdsNow,
    failedNow,
    dropRemoved,
    waitForFrame,
  };
}
export type InteriorWrites = ReturnType<typeof useInteriorWrites>;
