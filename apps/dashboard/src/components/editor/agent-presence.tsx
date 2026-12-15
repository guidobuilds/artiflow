import { useEffect, useRef, useState } from "react";

import { GenerationLiveConnection, type LiveConnectionState, type SnapshotRead } from "../../generation-connection.ts";
import { generationLiveUrl, parseGenerationLiveSnapshot } from "../../generation-live.ts";
import type { GenerationPhase } from "../../generation-presence.ts";

const livePath = (artifactId: string) => `/api/artifacts/${encodeURIComponent(artifactId)}/generation`;

const liveSnapshotOf = async (artifactId: string, tabId: string): Promise<SnapshotRead> => {
  let response: Response;
  try {
    response = await fetch(generationLiveUrl(`${livePath(artifactId)}/live`, { tabId }), {
      credentials: "same-origin",
      headers: { accept: "application/json" },
    });
  } catch {
    return { kind: "error" };
  }
  if (response.status === 404 || response.status === 403 || response.status === 401) return { kind: "none" };
  if (!response.ok) return { kind: "error" };
  const parsed = parseGenerationLiveSnapshot(await response.json().catch(() => null));
  return parsed.ok ? { kind: "ok", snapshot: parsed.value } : { kind: "error" };
};

export function useGenerationLive(input: {
  artifactId: string;
  tabId: string;
  enabled: boolean;
  probe: unknown;
  kind?: "markdown" | "canvas";
}): LiveConnectionState | null {
  const { artifactId, tabId, enabled, probe } = input;
  const kind = input.kind ?? "markdown";
  const [state, setState] = useState<LiveConnectionState | null>(null);
  const connection = useRef<GenerationLiveConnection | null>(null);
  useEffect(() => {
    if (!enabled) return;
    const created = new GenerationLiveConnection({
      readSnapshot: () => liveSnapshotOf(artifactId, tabId),
      openStream: (lastEventId, handlers) => {
        const source = new EventSource(
          generationLiveUrl(`${livePath(artifactId)}/events`, { tabId, after: lastEventId }),
        );
        source.onmessage = (event) => handlers.onMessage(String(event.data));
        source.onerror = () => handlers.onError();
        return { close: () => source.close() };
      },
      setTimer: (callback, ms) => window.setTimeout(callback, ms),
      clearTimer: (handle) => window.clearTimeout(handle as number),
      onChange: (next) => {
        const snapshot = next.snapshot;
        if (snapshot !== null && (snapshot.generation.tabId !== tabId || snapshot.generation.kind !== kind)) return;
        setState(next);
      },
    });
    connection.current = created;
    created.start();
    const wake = () => {
      if (document.visibilityState === "visible") void created.probe();
    };
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("online", wake);
    return () => {
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("online", wake);
      created.stop();
      connection.current = null;
      setState(null);
    };
  }, [artifactId, tabId, enabled, kind]);
  useEffect(() => {
    void connection.current?.probe();
  }, [probe]);
  return state;
}

export const AGENT_FINISHED_HOLD_MS = 6000;

export function useAgentStatusPhase(phase: GenerationPhase): GenerationPhase {
  const [settled, setSettled] = useState<GenerationPhase["kind"] | null>(null);
  useEffect(() => {
    if (phase.kind !== "completed") {
      setSettled(null);
      return;
    }
    const timer = window.setTimeout(() => setSettled("completed"), AGENT_FINISHED_HOLD_MS);
    return () => window.clearTimeout(timer);
  }, [phase.kind]);
  return phase.kind === "completed" && settled === "completed" ? { kind: "none" } : phase;
}
