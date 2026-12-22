import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { Editor } from "@tiptap/react";

import { useAgentStatusPhase } from "../components/chrome/agent-presence.tsx";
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
} from "../lib/generation-presence.ts";
import type { GenerationLiveSnapshot } from "../lib/generation-live.ts";
import type { DocSyncClient } from "./doc-sync-client.ts";
import {
  docMcpSessionPresenceOf,
  docPeoplePresenceOf,
  docPresenceScrollTopOf,
  type DocPersonPresence,
} from "./doc-presence.ts";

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

export function useDocPeoplePresence(
  client: DocSyncClient | null,
  artifactId: string,
  tabId: string,
): DocPersonPresence[] {
  const [people, setPeople] = useState<DocPersonPresence[]>([]);
  useEffect(() => {
    if (client === null) {
      setPeople([]);
      return;
    }
    const update = (): void => {
      setPeople(
        docPeoplePresenceOf(client.awareness.getStates(), {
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

export type DocPresenceFollowInput = {
  targetId: string | null;
  contentKey: number | string;
  live: boolean;
  enabled: boolean;
  editor: Editor | null;
  scrollerRef: RefObject<HTMLDivElement | null>;
};

export type DocPresenceFollow = {
  following: boolean;
  follow: () => void;
  stopFollowing: () => void;
};

export function useDocPresenceFollow(input: DocPresenceFollowInput): DocPresenceFollow {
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
      const nextTop = docPresenceScrollTopOf({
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
      if (event?.target instanceof Element && event.target.closest("[data-doc-presence]") !== null) return;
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

export type DocPresenceBarProps = {
  artifactId: string;
  tabId: string;
  client: DocSyncClient | null;
  snapshot: GenerationLiveSnapshot | null;
  targetId?: string | null;
  saveLabel: string;
  following: boolean;
  onFollow: () => void;
  onStopFollowing: () => void;
  onVisibleChange?: (visible: boolean) => void;
};

export function DocPresenceBar({
  artifactId,
  tabId,
  client,
  snapshot,
  targetId,
  saveLabel,
  following,
  onFollow,
  onStopFollowing,
  onVisibleChange,
}: DocPresenceBarProps) {
  const people = useDocPeoplePresence(client, artifactId, tabId);
  const rawMcp = docMcpSessionPresenceOf(snapshot, { artifactId, tabId, kind: "doc" });
  const statusPhase = useAgentStatusPhase(rawMcp?.phase ?? EMPTY_PHASE);
  const mcp =
    rawMcp === null || statusPhase.kind === "none"
      ? null
      : { ...rawMcp, phase: statusPhase, label: generationPhaseLabel(statusPhase, "doc") };
  const followTargetId = targetId !== undefined ? targetId : (mcp?.targetId ?? null);
  const canFollow = mcp !== null && isPhaseLive(mcp.phase) && (followTargetId !== null || following);
  const generationText = mcp === null ? "No MCP session" : mcp.label;
  const pillVisible = mcp !== null;
  useEffect(() => {
    onVisibleChange?.(pillVisible);
  }, [onVisibleChange, pillVisible]);
  useEffect(
    () => () => {
      onVisibleChange?.(false);
    },
    [onVisibleChange],
  );
  return (
    <section
      className="doc-presence-layer"
      aria-label="Document activity"
      data-doc-presence=""
      data-tab-id={tabId}
      data-testid="doc-presence"
    >
      <div
        className="doc-presence-group sr-only"
        role="group"
        aria-label="People in this tab"
        data-testid="doc-presence-people"
      >
        <span className="doc-presence-label">In this tab</span>
        {people.length === 0 ? (
          <span className="doc-presence-empty">Only you</span>
        ) : (
          people.map((person) => (
            <span
              key={person.connectionId}
              className="doc-presence-person"
              data-person-id={person.userId}
              data-self={person.self ? "true" : undefined}
            >
              <span aria-hidden="true" className="doc-presence-dot" style={{ backgroundColor: person.color }} />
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
        className="doc-presence-group"
        role="group"
        aria-label="Document saving"
        data-testid="doc-presence-save"
        data-save={saveLabel}
        hidden
        aria-hidden="true"
      >
        <span className="doc-presence-value" data-testid="doc-presence-save-label">
          Save: {saveLabel}
        </span>
      </div>
      <div
        className="doc-presence-group doc-agent-pill"
        role="group"
        aria-label="MCP session"
        data-testid="doc-presence-mcp"
        hidden={mcp === null}
      >
        <span className="doc-agent-mark" aria-hidden="true">
          A
        </span>
        <span className="sr-only">MCP session</span>
        <span
          role="status"
          aria-live="polite"
          className="doc-presence-value doc-agent-pill-text"
          data-testid="doc-generation-status"
          data-state={mcp === null ? "none" : mcp.status}
        >
          {generationText}
        </span>
        {canFollow ? (
          <button
            type="button"
            className="doc-agent-pill-follow"
            data-testid="doc-presence-follow"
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
