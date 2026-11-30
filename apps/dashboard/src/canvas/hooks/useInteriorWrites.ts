import { useCallback, useEffect, useRef, useState } from "react";

import type { ArtboardOp } from "@artiflow/domain/artboard-edits";
import type { SceneFrame } from "@artiflow/domain/scene";

import {
  INTERIOR_WRITE_TIMEOUT_MS,
  interiorHtmlPath,
  parseInteriorWriteStateValue,
  retryInteriorWrite,
  sendInteriorWrite,
  type InteriorWriteBody,
  type InteriorWriteOutcome,
  type InteriorWriteTransport,
} from "../interior-write.ts";
import type { SceneAutosave } from "../scene-autosave.ts";

export type InteriorWriteStatus = "idle" | "saving" | "saved" | "conflict" | "error";

export type InteriorWrittenFrame = { readonly from: string; readonly to: string };

type Batch = {
  readonly frameId: string;
  readonly ops: readonly ArtboardOp[];
  baseSeq: number;
  baseDigest: string;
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
  state: async (frameId: string) => {
    try {
      const response = await fetch(interiorHtmlPath(artifactId, frameId), {
        method: "GET",
        credentials: "same-origin",
      });
      if (!response.ok) return null;
      return parseInteriorWriteStateValue(await response.json().catch(() => null));
    } catch {
      return null;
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
  const [written, setWritten] = useState<ReadonlyMap<string, InteriorWrittenFrame>>(() => new Map());
  const writtenRef = useRef<ReadonlyMap<string, InteriorWrittenFrame>>(written);
  const frameRef = useRef<SceneFrame | null>(frame);
  const queue = useRef<Batch[]>([]);
  const failed = useRef<Batch | null>(null);
  const running = useRef(false);
  const transport = useRef<InteriorWriteTransport | null>(null);

  useEffect(() => {
    frameRef.current = frame;
  }, [frame]);
  useEffect(() => {
    writtenRef.current = written;
  }, [written]);

  const remember = useCallback((frameId: string, from: string, to: string) => {
    const next = new Map(writtenRef.current);
    next.set(frameId, { from, to });
    writtenRef.current = next;
    setWritten(next);
  }, []);

  const settle = useCallback(
    (batch: Batch, outcome: InteriorWriteOutcome): boolean => {
      if (outcome.status === "written" || outcome.status === "unchanged") {
        remember(batch.frameId, batch.baseDigest, outcome.htmlDigest);
        session.current?.adoptSeq(outcome.seq);
        failed.current = null;
        setStatus("saved");
        setCode(null);
        return true;
      }
      failed.current = { ...batch, baseDigest: batch.baseDigest, baseSeq: batch.baseSeq };
      if (outcome.status === "conflict") {
        setStatus("conflict");
        setCode(outcome.reason);
        return false;
      }
      if (outcome.status === "rejected") {
        setStatus("error");
        setCode(outcome.reason);
        return false;
      }
      if (outcome.status === "uncertain") {
        setStatus("error");
        setCode("timeout");
        return false;
      }
      setStatus("error");
      setCode(outcome.code);
      return false;
    },
    [remember, session],
  );

  const baseOf = useCallback((batch: Batch): Batch => {
    const known = writtenRef.current.get(batch.frameId);
    const source = frameRef.current;
    const fromScene = source !== null && source.id === batch.frameId ? source.source?.revisionId : undefined;
    return {
      ...batch,
      baseSeq: session.current?.state.seq ?? batch.baseSeq,
      baseDigest: known?.to ?? fromScene ?? batch.baseDigest,
    };
  }, [session]);

  const drain = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    transport.current ??= transportOf(artifactId);
    try {
      while (queue.current.length > 0) {
        const batch = baseOf(queue.current[0] as Batch);
        queue.current[0] = batch;
        setStatus("saving");
        setCode(null);
        const outcome = await sendInteriorWrite({
          transport: transport.current,
          frameId: batch.frameId,
          ops: batch.ops,
          baseSeq: batch.baseSeq,
          baseDigest: batch.baseDigest,
          timeoutMs: INTERIOR_WRITE_TIMEOUT_MS,
        });
        if (!settle(batch, outcome)) return;
        queue.current.shift();
      }
      setStatus((current) => (current === "saving" ? "idle" : current));
    } finally {
      running.current = false;
    }
  }, [artifactId, baseOf, settle]);

  const enqueue = useCallback(
    (ops: readonly ArtboardOp[]) => {
      const target = frameRef.current;
      if (target === null || target.source === undefined || ops.length === 0) return;
      if (failed.current !== null) return;
      const known = writtenRef.current.get(target.id);
      queue.current.push({
        frameId: target.id,
        ops: [...ops],
        baseSeq: session.current?.state.seq ?? 0,
        baseDigest: known?.to ?? target.source.revisionId,
      });
      void drain();
    },
    [drain, session],
  );

  const retry = useCallback(async () => {
    const batch = failed.current ?? queue.current[0];
    if (batch === undefined) return;
    const current = baseOf(batch);
    queue.current[0] = current;
    transport.current ??= transportOf(artifactId);
    setStatus("saving");
    setCode(null);
    const outcome = await retryInteriorWrite({
      transport: transport.current,
      frameId: current.frameId,
      ops: current.ops,
      baseSeq: current.baseSeq,
      baseDigest: current.baseDigest,
      timeoutMs: INTERIOR_WRITE_TIMEOUT_MS,
    });
    if (settle(current, outcome)) {
      queue.current.shift();
      void drain();
    }
  }, [artifactId, baseOf, drain, settle]);

  const reset = useCallback(() => {
    queue.current = [];
    failed.current = null;
    writtenRef.current = new Map();
    setWritten(new Map());
    setStatus("idle");
    setCode(null);
  }, []);

  const suppressed = useCallback(
    (target: SceneFrame): boolean => {
      const known = written.get(target.id);
      if (known === undefined) return false;
      return target.source?.revisionId === known.from;
    },
    [written],
  );

  return { status, code, written, suppressed, enqueue, retry, reset };
}

export type InteriorWrites = ReturnType<typeof useInteriorWrites>;
