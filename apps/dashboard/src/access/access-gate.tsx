import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { accessFailureOf, type AccessReason } from "@artiflow/domain/artifact-access";
import { useOnline } from "@/lib/use-online.ts";
import { getArtifactDetail } from "../lib/editor-api.ts";
import { queryKeys } from "../query/keys.ts";
import { sessionQueryOptions } from "../query/session.ts";
import { getArtifactAccess } from "./access-api.ts";
import { accessGateView, type GateDetail, type GateProbe, type GateSession } from "./access-decision.ts";
import { AccessScreen } from "./access-screen.tsx";

const ACCESS_POLL_MS = 30_000;

const currentAddress = (): string =>
  typeof window === "undefined" ? "/" : `${window.location.pathname}${window.location.search}${window.location.hash}`;

function AccessBusy() {
  return <div className="min-h-dvh bg-bg" aria-busy="true" />;
}

export function ArtifactAccessGate({ artifactId, children }: { artifactId: string; children: ReactNode }) {
  const online = useOnline();
  const client = useQueryClient();
  const [opened, setOpened] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const previousOnline = useRef(online);
  const previousScreen = useRef<AccessReason | null>(null);
  const retryInFlight = useRef(false);
  const session = useQuery({
    ...sessionQueryOptions,
    refetchOnWindowFocus: opened,
    refetchInterval: opened ? ACCESS_POLL_MS : false,
    refetchIntervalInBackground: false,
    networkMode: "always",
  });
  const signedIn = session.data != null;
  const detail = useQuery({
    queryKey: queryKeys.artifact.detail(artifactId),
    queryFn: () => getArtifactDetail(artifactId),
    enabled: signedIn,
    refetchOnWindowFocus: opened,
    refetchInterval: opened ? ACCESS_POLL_MS : false,
    refetchIntervalInBackground: false,
    staleTime: 0,
    networkMode: "always",
  });
  const detailFailure = detail.data !== undefined && !detail.data.ok ? detail.data : null;
  const needsProbe =
    detailFailure !== null && accessFailureOf({ code: detailFailure.code, state: "closed" }).kind === "ask";
  const probe = useQuery({
    queryKey: ["artifact", artifactId, "access", detail.dataUpdatedAt, detailFailure?.code ?? "none"],
    queryFn: () => getArtifactAccess(artifactId),
    enabled: signedIn && needsProbe,
    retry: false,
    staleTime: 0,
    networkMode: "always",
  });
  const containerRef = useRef<HTMLDivElement>(null);
  const lastFocused = useRef<HTMLElement | null>(null);
  const wasHidden = useRef(false);
  const retryGate = () => {
    if (retryInFlight.current) return;
    retryInFlight.current = true;
    setRetrying(true);
    void (async () => {
      try {
        if (!signedIn) {
          const result = await session.refetch();
          if (result.data == null) return;
        } else {
          void session.refetch();
        }
        const detailResult = await detail.refetch();
        const failure = detailResult.data !== undefined && !detailResult.data.ok ? detailResult.data : null;
        if (failure !== null && accessFailureOf({ code: failure.code, state: "closed" }).kind === "ask") {
          await client.fetchQuery({
            queryKey: ["artifact", artifactId, "access", detailResult.dataUpdatedAt, failure.code],
            queryFn: () => getArtifactAccess(artifactId),
            staleTime: 0,
            networkMode: "always",
            retry: false,
          });
        }
      } finally {
        retryInFlight.current = false;
        setRetrying(false);
      }
    })();
  };
  const retryRef = useRef(retryGate);
  retryRef.current = retryGate;

  useEffect(() => {
    setOpened(false);
    wasHidden.current = false;
    lastFocused.current = null;
  }, [artifactId]);

  useEffect(() => {
    if (signedIn && detail.data?.ok === true) setOpened(true);
  }, [detail.data, signedIn]);

  useEffect(() => {
    const changed = previousOnline.current !== online;
    previousOnline.current = online;
    if (changed && online) retryRef.current();
  }, [online]);

  const sessionState: GateSession = session.isPending
    ? "pending"
    : signedIn
      ? "signed-in"
      : session.isError
        ? "failed"
        : "signed-out";
  const detailState: GateDetail = detail.isError
    ? { kind: "failed", code: "http_500" }
    : detail.data === undefined
      ? { kind: "pending" }
      : detail.data.ok
        ? { kind: "ok" }
        : { kind: "failed", code: detail.data.code };
  const probeState: GateProbe = !needsProbe
    ? { kind: "none" }
    : probe.isError
      ? { kind: "failed", code: "unreadable_answer" }
      : probe.data === undefined
        ? { kind: "pending" }
        : probe.data.ok
          ? { kind: "answered", access: probe.data.value.access }
          : { kind: "failed", code: probe.data.code };
  const reconnected = online && !previousOnline.current;
  const holdNet = (retrying || reconnected) && previousScreen.current === "net";
  const view = accessGateView({
    session: sessionState,
    detail: detailState,
    probe: probeState,
    opened,
    online,
    retrying: holdNet,
  });

  useEffect(() => {
    previousScreen.current = view.screen;
  }, [view.screen]);

  useEffect(() => {
    if (!opened) return;
    if (view.hidden) {
      wasHidden.current = true;
      return;
    }
    if (!wasHidden.current) return;
    wasHidden.current = false;
    const container = containerRef.current;
    if (container === null) return;
    const saved = lastFocused.current;
    lastFocused.current = null;
    if (saved !== null && saved.isConnected && container.contains(saved)) {
      saved.focus({ preventScroll: true });
      return;
    }
    const target = container.querySelector<HTMLElement>(
      "[contenteditable='true'], [tabindex], iframe, button, a[href], input, select, textarea",
    );
    if (target !== null) target.focus({ preventScroll: true });
    else container.focus({ preventScroll: true });
  }, [opened, view.hidden]);

  const content =
    view.children === "mounted" ? (
      <div
        ref={containerRef}
        data-access-view=""
        tabIndex={-1}
        className={view.hidden ? "hidden" : "contents"}
        hidden={view.hidden || undefined}
        inert={view.hidden || undefined}
        aria-hidden={view.hidden || undefined}
        onFocusCapture={(event) => {
          if (event.target instanceof HTMLElement) lastFocused.current = event.target;
        }}
      >
        {children}
      </div>
    ) : null;

  return (
    <>
      {content}
      {view.screen !== null ? (
        <AccessScreen
          reason={view.screen}
          email={session.data?.email ?? null}
          returnTo={currentAddress()}
          focusTitle={view.focusTitle}
          onRetry={retryGate}
        />
      ) : view.busy ? (
        <AccessBusy />
      ) : null}
    </>
  );
}
