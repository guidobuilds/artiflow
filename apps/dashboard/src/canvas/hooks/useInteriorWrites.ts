import { useCallback, useEffect, useRef, useState } from "react";

import type { ArtboardOp } from "@artiflow/domain/artboard-edits";
import type { SceneFrame } from "@artiflow/domain/scene";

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
import type { SceneAutosave } from "../scene-autosave.ts";

import {
  artboardHtmlDigestOf,
  interiorChunksOf,
  interiorPinnedOf,
  interiorFrameWritable,
  interiorSuppressedOf,
  interiorWriteDigestOf,
  type InteriorWrittenFrame,
} from "../interior-queue.ts";
import { fetchArtboardPick } from "../artboard-source.ts";

export type { InteriorWriteStatus } from "../interior-write.ts";

type InteriorWriteStatus = "idle" | "saving" | "saved" | "conflict" | "error";

type Batch = {
  readonly frameId: string;
  ops: readonly ArtboardOp[];
  fallback: readonly ArtboardOp[] | null;
  opId: string;
  baseSeq: number;
  baseDigest: string;
  from: string;
};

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
}: {
  artifactId: string;
  frame: SceneFrame | null;
  session: { readonly current: SceneAutosave | null };
}) {
  const [status, setStatus] = useState<InteriorWriteStatus>("idle");
  const [code, setCode] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [written, setWritten] = useState<ReadonlyMap<string, InteriorWrittenFrame>>(() => new Map());
  const writtenRef = useRef<ReadonlyMap<string, InteriorWrittenFrame>>(written);
  const frameRef = useRef<SceneFrame | null>(frame);
  const queue = useRef<Batch[]>([]);
  const failed = useRef<Batch | null>(null);
  const running = useRef(false);
  const transport = useRef<InteriorWriteTransport | null>(null);
  const pickedDigests = useRef(new Map<string, string>());
  const picking = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    frameRef.current = frame;
  }, [frame]);
  useEffect(() => {
    writtenRef.current = written;
  }, [written]);

  const remember = useCallback((frameId: string, from: string, to: string) => {
    const next = new Map(writtenRef.current);
    next.set(frameId, interiorPinnedOf(next.get(frameId), from, to));
    writtenRef.current = next;
    setWritten(next);
  }, []);

  const settle = useCallback(
    (batch: Batch, outcome: InteriorWriteOutcome): boolean => {
      const settled = interiorSettledOf(outcome);
      if (settled.saved && (outcome.status === "written" || outcome.status === "unchanged")) {
        remember(batch.frameId, batch.from, outcome.htmlDigest);
        session.current?.adoptSeq(outcome.seq);
        failed.current = null;
        setStatus("saved");
        setCode(null);
        return true;
      }
      failed.current = batch;
      setStatus(settled.status);
      setCode(settled.code);
      if (settled.code === "unconfirmed")
        setNotice("The artboard edit was not confirmed. Reload from the server before editing this artboard again.");
      return false;
    },
    [remember, session],
  );

  const baseOf = useCallback(
    (batch: Batch): Batch => {
      const known = writtenRef.current.get(batch.frameId);
      const source = frameRef.current;
      const fromScene = source !== null && source.id === batch.frameId ? artboardHtmlDigestOf(source) : undefined;
      return {
        ...batch,
        baseSeq: session.current?.state.seq ?? batch.baseSeq,
        baseDigest: known?.to ?? fromScene ?? batch.baseDigest,
        from: batch.from || known?.from || fromScene || batch.baseDigest,
      };
    },
    [session],
  );

  const attempt = useCallback(
    async (batch: Batch): Promise<boolean> => {
      transport.current ??= transportOf(artifactId);
      const sessionNow = session.current;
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
          outcome.status === "rejected" &&
          (outcome.reason === "forbidden-markup" || outcome.reason === "invalid-html")
        ) {
          if (batch.fallback !== null) {
            setNotice("The formatted content could not be saved, so the text was saved without its formatting.");
            const fallbackBatch: Batch = { ...batch, ops: batch.fallback, fallback: null, opId: newOpId() };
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
    [artifactId, session, settle],
  );

  const drain = useCallback(async () => {
    if (running.current || failed.current !== null) return;
    running.current = true;
    try {
      while (queue.current.length > 0) {
        const batch = baseOf(queue.current[0] as Batch);
        queue.current[0] = batch;
        setStatus("saving");
        setCode(null);
        const settled = await attempt(batch);
        if (!settled) return;
        queue.current.shift();
      }
      setStatus((current) => (current === "saving" ? "idle" : current));
    } finally {
      running.current = false;
    }
  }, [attempt, baseOf]);

  const resolveDigest = useCallback(
    async (frameId: string): Promise<string | null> => {
      const pinned = writtenRef.current.get(frameId)?.to;
      if (pinned !== undefined) return pinned;
      const picked = pickedDigests.current.get(frameId);
      if (picked !== undefined) return picked;
      const pick = await fetchArtboardPick(artifactId, frameId);
      const digest = pick?.htmlSha256 ?? null;
      if (digest !== null) pickedDigests.current.set(frameId, digest);
      return digest;
    },
    [artifactId],
  );

  const enqueue = useCallback(
    (ops: readonly ArtboardOp[], fallback: readonly ArtboardOp[] | null = null) => {
      const target = frameRef.current;
      if (!interiorFrameWritable(target) || ops.length === 0) return;
      if (failed.current === null) setStatus("saving");
      picking.current = picking.current.then(async () => {
        const opened = frameRef.current;
        if (!interiorFrameWritable(opened) || opened.id !== target.id) return;
        const digest = interiorWriteDigestOf(opened, await resolveDigest(opened.id));
        if (digest === null) {
          setStatus("error");
          setCode("unconfirmed");
          return;
        }
        const known = writtenRef.current.get(opened.id);
        const baseDigest = known?.to ?? digest;
        const from = known?.from ?? digest;
        for (const chunk of interiorChunksOf(ops)) {
          queue.current.push({
            frameId: opened.id,
            ops: chunk,
            fallback,
            opId: newOpId(),
            baseSeq: session.current?.state.seq ?? 0,
            baseDigest,
            from,
          });
        }
        void drain();
      });
    },
    [drain, resolveDigest, session],
  );

  const retry = useCallback(async () => {
    const batch = failed.current ?? queue.current[0];
    if (batch === undefined) return;
    const current = baseOf(batch);
    queue.current[0] = current;
    transport.current ??= transportOf(artifactId);
    const sessionNow = session.current;
    sessionNow?.hold();
    setStatus("saving");
    setCode(null);
    try {
      if (sessionNow !== null) await sessionNow.flush();
      const outcome = await retryInteriorWrite({
        transport: transport.current,
        frameId: current.frameId,
        ops: current.ops,
        opId: current.opId,
        baseSeq: current.baseSeq,
        baseDigest: current.baseDigest,
        timeoutMs: INTERIOR_WRITE_TIMEOUT_MS,
      });
      if (settle(current, outcome)) {
        queue.current.shift();
      }
    } finally {
      sessionNow?.release();
    }
    void drain();
  }, [artifactId, baseOf, drain, settle, session]);

  const reset = useCallback(() => {
    queue.current = [];
    failed.current = null;
    writtenRef.current = new Map();
    setWritten(new Map());
    setStatus("idle");
    setCode(null);
    setNotice(null);
  }, []);

  const suppressed = useCallback(
    (target: SceneFrame): boolean => interiorSuppressedOf(written.get(target.id), artboardHtmlDigestOf(target)),
    [written],
  );

  return { status, code, notice, written, suppressed, enqueue, retry, reset };
}

export type InteriorWrites = ReturnType<typeof useInteriorWrites>;
