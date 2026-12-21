import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { Editor } from "@tiptap/react";

import { useAgentStatusPhase } from "../components/editor/agent-presence.tsx";
import {
  createScrollGuard,
  followKeep,
  followManual,
  followResume,
  followTarget,
  generationPhaseLabel,
  initialFollow,
  isPhaseLive,
  MANUAL_KEYS_IGNORED,
  type FollowState,
  type GenerationPhase,
} from "../generation-presence.ts";
import type { GenerationLiveSnapshot } from "../generation-live.ts";
import type { DocV2SyncClient } from "../doc-v2-sync-client.ts";
import {
  docV2McpSessionPresenceOf,
  docV2PeoplePresenceOf,
  docV2PresenceScrollTopOf,
  type DocV2PersonPresence,
} from "./doc-v2-presence.ts";

const EMPTY_PHASE: GenerationPhase = { kind: "none" };

const findPresenceTarget = (root: HTMLElement, targetId: string): HTMLElement | null => {
  for (const element of root.querySelectorAll<HTMLElement>("[data-node-id]")) {
    if (element.dataset.nodeId === targetId) return element;
  }
  for (const element of root.querySelectorAll<HTMLElement>("[data-reservation-id]")) {
    if (element.dataset.reservationId !== targetId) continue;
    return element.closest<HTMLElement>("[data-node-id]") ?? element;
  }
  return null;
};

export function useDocV2PeoplePresence(
  client: DocV2SyncClient | null,
  artifactId: string,
  tabId: string,
): DocV2PersonPresence[] {
  const [people, setPeople] = useState<DocV2PersonPresence[]>([]);
  useEffect(() => {
    if (client === null) {
      setPeople([]);
      return;
    }
    const update = (): void => {
      setPeople(
        docV2PeoplePresenceOf(client.awareness.getStates(), {
          artifactId,
          tabId,
          selfConnectionId: client.doc.clientID,
        }),
      );
    };
    update();
    client.awareness.on("change", update);
    return () => {
      client.awareness.off("change", update);
    };
  }, [client, artifactId, tabId]);
  return people;
}

export type DocV2PresenceFollowInput = {
  targetId: string | null;
  contentKey: number | string;
  live: boolean;
  enabled: boolean;
  editor: Editor | null;
  scrollerRef: RefObject<HTMLDivElement | null>;
};

export type DocV2PresenceFollow = {
  following: boolean;
  follow: () => void;
  stopFollowing: () => void;
};

export function useDocV2PresenceFollow(input: DocV2PresenceFollowInput): DocV2PresenceFollow {
  const { targetId, contentKey, live, enabled, editor, scrollerRef } = input;
  const [following, setFollowing] = useState(false);
  const followState = useRef<FollowState>(initialFollow());
  const [scrollGuard] = useState(() => createScrollGuard(() => performance.now()));

  const scrollToTarget = useCallback(
    (id: string): void => {
      const scroller = scrollerRef.current;
      if (scroller === null || editor === null || editor.isDestroyed) return;
      const target = findPresenceTarget(editor.view.dom, id);
      if (target === null) return;
      const scrollerRect = scroller.getBoundingClientRect();
      const targetRect = target.getBoundingClientRect();
      const nextTop = docV2PresenceScrollTopOf({
        target: { top: targetRect.top, bottom: targetRect.bottom, height: targetRect.height },
        scroller: { top: scrollerRect.top, bottom: scrollerRect.bottom, height: scrollerRect.height },
        scrollTop: scroller.scrollTop,
      });
      if (nextTop === null) return;
      const reducedMotion =
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches === true;
      scrollGuard.own();
      scroller.scrollTo({ top: nextTop, behavior: reducedMotion ? "auto" : "smooth" });
    },
    [editor, scrollerRef, scrollGuard],
  );

  useEffect(() => {
    if (!enabled) return;
    if (followState.current.mode !== "following") {
      followState.current = followTarget(followState.current, targetId).state;
      return;
    }
    const moved = followTarget(followState.current, targetId);
    const decision = moved.scrollTo === null ? followKeep(moved.state) : moved;
    followState.current = decision.state;
    if (decision.scrollTo === null) return;
    const scrollTo = decision.scrollTo;
    window.requestAnimationFrame(() => scrollToTarget(scrollTo));
  }, [enabled, targetId, contentKey, scrollToTarget]);

  useEffect(() => {
    if (!enabled || !live) return;
    const pause = (event?: Event): void => {
      if (event?.target instanceof Element && event.target.closest("[data-docv2-presence]") !== null) return;
      if (followState.current.mode === "paused") return;
      followState.current = followManual(followState.current).state;
      setFollowing(false);
    };
    const onKey = (event: KeyboardEvent): void => {
      if (MANUAL_KEYS_IGNORED.has(event.key)) return;
      pause(event);
    };
    const onPointer = (event: Event): void => pause(event);
    const onScroll = (): void => {
      if (scrollGuard.isManual()) pause();
    };
    const scroller = scrollerRef.current;
    window.addEventListener("wheel", onPointer, { passive: true });
    window.addEventListener("touchmove", onPointer, { passive: true });
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onPointer, true);
    scroller?.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("wheel", onPointer);
      window.removeEventListener("touchmove", onPointer);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onPointer, true);
      scroller?.removeEventListener("scroll", onScroll);
    };
  }, [enabled, live, scrollGuard, scrollerRef]);

  useEffect(() => {
    if (live || followState.current.mode === "paused") return;
    followState.current = followManual(followState.current).state;
    setFollowing(false);
  }, [live]);

  const follow = useCallback((): void => {
    const decision = followResume(followState.current);
    followState.current = decision.state;
    setFollowing(true);
    if (decision.scrollTo === null) return;
    const scrollTo = decision.scrollTo;
    window.requestAnimationFrame(() => scrollToTarget(scrollTo));
  }, [scrollToTarget]);

  const stopFollowing = useCallback((): void => {
    followState.current = followManual(followState.current).state;
    setFollowing(false);
  }, []);

  return { following, follow, stopFollowing };
}

export type DocV2PresenceBarProps = {
  artifactId: string;
  tabId: string;
  client: DocV2SyncClient | null;
  snapshot: GenerationLiveSnapshot | null;
  saveLabel: string;
  following: boolean;
  onFollow: () => void;
  onStopFollowing: () => void;
};

export function DocV2PresenceBar({
  artifactId,
  tabId,
  client,
  snapshot,
  saveLabel,
  following,
  onFollow,
  onStopFollowing,
}: DocV2PresenceBarProps) {
  const people = useDocV2PeoplePresence(client, artifactId, tabId);
  const rawMcp = docV2McpSessionPresenceOf(snapshot, { artifactId, tabId, kind: "markdown" });
  const statusPhase = useAgentStatusPhase(rawMcp?.phase ?? EMPTY_PHASE);
  const mcp =
    rawMcp === null || statusPhase.kind === "none"
      ? null
      : { ...rawMcp, phase: statusPhase, label: generationPhaseLabel(statusPhase, "markdown") };
  const canFollow = mcp !== null && isPhaseLive(mcp.phase) && (mcp.targetId !== null || following);
  const generationText = mcp === null ? "No MCP session" : mcp.label;
  return (
    <section
      className="docv2-presence-bar"
      aria-label="Document activity"
      data-docv2-presence=""
      data-tab-id={tabId}
      data-testid="docv2-presence"
    >
      <div
        className="docv2-presence-group"
        role="group"
        aria-label="People in this tab"
        data-testid="docv2-presence-people"
      >
        <span className="docv2-presence-label">In this tab</span>
        {people.length === 0 ? (
          <span className="docv2-presence-empty">Only you</span>
        ) : (
          people.map((person) => (
            <span
              key={person.connectionId}
              className="docv2-presence-person"
              data-person-id={person.userId}
              data-self={person.self ? "true" : undefined}
            >
              <span aria-hidden="true" className="docv2-presence-dot" style={{ backgroundColor: person.color }} />
              <span>
                {person.name}
                {person.self
                  ? " (you)"
                  : person.selection !== undefined && person.selection !== null
                    ? " · selection"
                    : person.cursor !== undefined && person.cursor !== null
                      ? " · cursor"
                      : ""}
              </span>
            </span>
          ))
        )}
      </div>
      <div
        className="docv2-presence-group"
        role="group"
        aria-label="Document saving"
        data-testid="docv2-presence-save"
        data-save={saveLabel}
        hidden
        aria-hidden="true"
      >
        <span className="docv2-presence-value" data-testid="docv2-presence-save-label">
          Save: {saveLabel}
        </span>
      </div>
      <div
        className="docv2-presence-group"
        role="group"
        aria-label="MCP session"
        data-testid="docv2-presence-mcp"
        hidden={mcp === null}
      >
        <span className="docv2-presence-label">MCP session</span>
        <span
          role="status"
          aria-live="polite"
          className="docv2-presence-value"
          data-testid="docv2-generation-status"
          data-state={mcp === null ? "none" : mcp.status}
        >
          {generationText}
        </span>
        {canFollow ? (
          <button
            type="button"
            className="docv2-secondary-button docv2-presence-follow"
            data-testid="docv2-presence-follow"
            aria-pressed={following}
            onClick={following ? onStopFollowing : onFollow}
          >
            {following ? "Stop following" : "Follow"}
          </button>
        ) : null}
      </div>
    </section>
  );
}
