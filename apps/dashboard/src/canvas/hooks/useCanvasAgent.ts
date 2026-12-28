import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";

import type { Scene, SceneNode } from "@artiflow/domain/scene";

import { useActiveAnnouncement, useGenerationLive } from "@/components/chrome/agent-presence.tsx";
import type { LiveConnectionState } from "../../lib/generation-connection.ts";
import {
  agentTargetOf,
  followManual,
  followResume,
  followTarget,
  generationPhaseOf,
  initialFollow,
  isPhaseLive,
  MANUAL_KEYS_IGNORED,
  type FollowDecision,
  type FollowMode,
  type FollowState,
} from "../../lib/generation-presence.ts";
import {
  announcementPageOf,
  boxCenterPan,
  boxInView,
  canvasAnnouncementOf,
  canvasReservationsOf,
  emptyArrivals,
  followScaleOf,
  missingAgentFramesOf,
  nextArrivals,
  planKeyOf,
  reservationIdsOf,
  targetPageOf,
  type ArrivalMemory,
  type CanvasReservation,
} from "../canvas-live.ts";
import type { useViewport } from "./useViewport.ts";

export const FOLLOW_MOVE_MS = 360;
const WHEEL_BUSY_MS = 240;
const IDLE_CHECK_MS = 100;

export const reservationAreasOf = (reservations: readonly CanvasReservation[]): SceneNode[] =>
  reservations.map((reservation) => ({
    id: reservation.id,
    type: "rect",
    fill: "transparent",
    x: reservation.x,
    y: reservation.y,
    w: reservation.w,
    h: reservation.h,
  }));

export function useStageBusy(stage: RefObject<HTMLDivElement | null>): () => boolean {
  const held = useRef(false);
  const wheelUntil = useRef(0);
  useEffect(() => {
    const element = stage.current;
    if (element === null) return;
    let timer: number | undefined;
    const press = () => {
      window.clearTimeout(timer);
      held.current = true;
    };
    const free = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        held.current = false;
      }, 0);
    };
    const move = (event: PointerEvent) => {
      if (held.current && event.buttons === 0) free();
    };
    const wheel = () => {
      wheelUntil.current = performance.now() + WHEEL_BUSY_MS;
    };
    element.addEventListener("pointerdown", press, { capture: true, passive: true });
    element.addEventListener("wheel", wheel, { capture: true, passive: true });
    window.addEventListener("pointermove", move, { capture: true, passive: true });
    window.addEventListener("pointerup", free, { capture: true });
    window.addEventListener("pointercancel", free, { capture: true });
    window.addEventListener("blur", free);
    return () => {
      window.clearTimeout(timer);
      held.current = false;
      element.removeEventListener("pointerdown", press, { capture: true });
      element.removeEventListener("wheel", wheel, { capture: true });
      window.removeEventListener("pointermove", move, { capture: true });
      window.removeEventListener("pointerup", free, { capture: true });
      window.removeEventListener("pointercancel", free, { capture: true });
      window.removeEventListener("blur", free);
    };
  }, [stage]);
  return useCallback(() => held.current || performance.now() < wheelUntil.current, []);
}

export function useCanvasLive(input: {
  readonly artifactId: string;
  readonly enabled: boolean;
  readonly probe: unknown;
  readonly busy: () => boolean;
  readonly beforeArrival: RefObject<() => void>;
}): LiveConnectionState | null {
  const { artifactId, enabled, probe, busy, beforeArrival } = input;
  const live = useGenerationLive({ artifactId, tabId: "main", enabled, probe, kind: "canvas" });
  const [shown, setShown] = useState<LiveConnectionState | null>(live);
  const shownKey = useRef("");
  useEffect(() => {
    const show = () => {
      const key = planKeyOf(live?.snapshot ?? null);
      if (shownKey.current !== "" && shownKey.current !== key) beforeArrival.current();
      shownKey.current = key;
      setShown(live);
    };
    if (!busy()) {
      show();
      return;
    }
    const timer = window.setInterval(() => {
      if (busy()) return;
      window.clearInterval(timer);
      show();
    }, IDLE_CHECK_MS);
    return () => window.clearInterval(timer);
  }, [beforeArrival, busy, live]);
  return shown;
}

const NO_IDS: ReadonlySet<string> = new Set();

export function useCanvasAgent(input: {
  readonly live: LiveConnectionState | null;
  readonly scene: Scene;
  readonly pageId: string | null;
  readonly hidden?: ReadonlySet<string>;
  readonly dismissed?: ReadonlySet<string>;
}) {
  const { live, scene, pageId, hidden = NO_IDS, dismissed = NO_IDS } = input;
  const snapshot = live?.snapshot ?? null;
  const [arrivals, setArrivals] = useState<ArrivalMemory>(emptyArrivals);
  const remembered = nextArrivals(arrivals, snapshot, scene, dismissed);
  if (remembered !== arrivals) setArrivals(remembered);
  const activeAnnouncement = useActiveAnnouncement(snapshot, "canvas", "main");
  const announcement = activeAnnouncement === null ? null : canvasAnnouncementOf(snapshot, Date.now());
  const announcementId = activeAnnouncement === null ? null : `ann_${activeAnnouncement.announcementId}`;
  const reservations = useMemo(
    () =>
      canvasReservationsOf(snapshot, scene, pageId, remembered.waiting, Date.now()).filter(
        (entry) => !hidden.has(entry.id),
      ),
    [activeAnnouncement, hidden, pageId, remembered, scene, snapshot],
  );
  const areas = useMemo(() => reservationAreasOf(reservations), [reservations]);
  const agentIds = useMemo(() => reservationIdsOf(snapshot), [snapshot]);
  const missing = useMemo(() => missingAgentFramesOf(snapshot, scene).join(","), [snapshot, scene]);
  const target = agentTargetOf(snapshot);
  const intentTargetId = target === null || hidden.has(target.reservationId) ? null : target.reservationId;
  const announcementTargetId =
    announcement === null || announcementId === null || hidden.has(announcementId) ? null : announcementId;
  const targetId = announcementTargetId ?? intentTargetId;
  return {
    reservations,
    areas,
    agentIds,
    missing,
    phase: generationPhaseOf(snapshot),
    announcement,
    targetId,
    targetPage:
      targetId === null
        ? null
        : announcementTargetId !== null
          ? announcementPageOf(announcement, scene)
          : targetPageOf(snapshot, scene),
    shareableSeq: snapshot?.shareableSeq ?? null,
    initial: live?.initial ?? true,
  };
}

export type CanvasAgent = ReturnType<typeof useCanvasAgent>;

type Viewport = ReturnType<typeof useViewport>;

export function useAgentFollow(input: {
  readonly stage: RefObject<HTMLDivElement | null>;
  readonly viewport: Viewport;
  readonly agent: CanvasAgent;
  readonly pageId: string | null;
  readonly openPage: (pageId: string) => void;
}) {
  const { stage, viewport, agent, pageId, openPage } = input;
  const { targetId, targetPage } = agent;
  const follow = useRef<FollowState>(initialFollow());
  const [mode, setMode] = useState<FollowMode>("paused");
  const [moving, setMoving] = useState(false);
  const moveTimer = useRef<number | undefined>(undefined);
  const engaged = isPhaseLive(agent.phase) || agent.announcement != null;
  const latest = useRef({ viewport, agent, engaged });
  latest.current = { viewport, agent, engaged };

  const reveal = useCallback((reservationId: string) => {
    const { viewport: view, agent: current } = latest.current;
    const box = current.reservations.find((entry) => entry.id === reservationId);
    const size = view.viewport;
    if (box === undefined || size.w === 0 || size.h === 0) return;
    const origin = view.layout.origin;
    const scale = followScaleOf(box, view.scale, size);
    if (scale === view.scale && boxInView({ box, origin, view: view.view, scale, viewport: size })) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    window.clearTimeout(moveTimer.current);
    if (!reduced && !current.initial) {
      setMoving(true);
      moveTimer.current = window.setTimeout(() => setMoving(false), FOLLOW_MOVE_MS);
    }
    view.showArea(box, scale, boxCenterPan({ box, origin, scale, viewport: size }));
  }, []);

  const apply = useCallback(
    (decision: FollowDecision) => {
      follow.current = decision.state;
      setMode(decision.state.mode);
      if (decision.scrollTo !== null) reveal(decision.scrollTo);
    },
    [reveal],
  );

  const reachable =
    targetId !== null && viewport.viewport.w > 0 && agent.reservations.some((entry) => entry.id === targetId);
  const otherPage = targetPage !== null && pageId !== null && targetPage !== pageId ? targetPage : null;
  useEffect(() => {
    apply(followTarget(follow.current, reachable ? targetId : null));
  }, [apply, reachable, targetId]);
  useEffect(() => {
    if (mode === "following" && otherPage !== null) openPage(otherPage);
  }, [mode, openPage, otherPage]);

  useEffect(() => {
    const element = stage.current;
    if (element === null) return;
    const manual = (event: Event) => {
      if (!latest.current.engaged || follow.current.mode === "paused") return;
      if (event instanceof KeyboardEvent && MANUAL_KEYS_IGNORED.has(event.key)) return;
      window.clearTimeout(moveTimer.current);
      setMoving(false);
      apply(followManual(follow.current));
    };
    element.addEventListener("pointerdown", manual, { capture: true, passive: true });
    element.addEventListener("wheel", manual, { capture: true, passive: true });
    window.addEventListener("keydown", manual, { capture: true });
    return () => {
      element.removeEventListener("pointerdown", manual, { capture: true });
      element.removeEventListener("wheel", manual, { capture: true });
      window.removeEventListener("keydown", manual, { capture: true });
    };
  }, [apply, stage]);

  useEffect(() => () => window.clearTimeout(moveTimer.current), []);

  const resume = useCallback(() => apply(followResume(follow.current)), [apply]);
  return { following: mode === "following", moving, resume };
}
