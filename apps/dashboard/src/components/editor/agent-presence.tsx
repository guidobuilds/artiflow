import { useEffect, useRef, useState } from "react";

import { GenerationLiveConnection, type LiveConnectionState, type SnapshotRead } from "../../generation-connection.ts";
import { generationLiveUrl, parseGenerationLiveSnapshot } from "../../generation-live.ts";
import { generationPhaseLabel, isPhaseLive, type GenerationPhase } from "../../generation-presence.ts";

const livePath = (artifactId: string) => `/api/artifacts/${encodeURIComponent(artifactId)}/generation`;

const readLiveSnapshot = async (artifactId: string, tabId: string): Promise<SnapshotRead> => {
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
      readSnapshot: () => readLiveSnapshot(artifactId, tabId),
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

export function AgentStatus({
  phase,
  following,
  canFollow,
  onFollow,
  medium = "markdown",
}: {
  phase: GenerationPhase;
  following: boolean;
  canFollow: boolean;
  onFollow: () => void;
  medium?: "markdown" | "canvas";
}) {
  const [settled, setSettled] = useState<GenerationPhase["kind"] | null>(null);
  const pill = useRef<HTMLDivElement | null>(null);
  const live = isPhaseLive(phase);
  useEffect(() => {
    if (phase.kind !== "completed") return;
    const timer = window.setTimeout(() => setSettled("completed"), 6000);
    return () => window.clearTimeout(timer);
  }, [phase.kind]);
  if (phase.kind === "none" || settled === phase.kind) return null;
  return (
    <div ref={pill} tabIndex={-1} className="agent-status" data-phase={phase.kind} data-live={live ? "true" : "false"}>
      <span className="agent-status-mark" aria-hidden="true" />
      <span className="agent-status-text" role="status" aria-live="polite">
        {generationPhaseLabel(phase, medium)}
      </span>
      {live && canFollow && !following ? (
        <button
          type="button"
          className="agent-status-follow"
          onClick={() => {
            pill.current?.focus({ preventScroll: true });
            onFollow();
          }}
        >
          Follow Agent
        </button>
      ) : null}
    </div>
  );
}
