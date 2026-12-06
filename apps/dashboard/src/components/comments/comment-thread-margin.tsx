import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

import { UserAvatar } from "@/components/ui/avatar.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Icon } from "@/components/ui/icon.tsx";
import {
  layoutCommentThreads,
  marginHeight,
  partitionPlaced,
  placementOf,
  threadOrder,
  type ThreadPlacement,
} from "@/comment-thread-layout.ts";
import { parseThreadHash, resolveDeepLink, threadHashUrl } from "@/comment-thread-navigation.ts";
import {
  browserCommentStorage,
  readCommentsVisible,
  visibleThreads,
  writeCommentsVisible,
} from "@/comment-visibility.ts";
import { CommentComposer } from "./comment-composer.tsx";
import { CommentThreadCard, authorName } from "./comment-thread-card.tsx";
import type { CommentDraft, CommentThread, CommentThreadsStatus, ThreadReply } from "./comment-types.ts";

export type { CommentAuthor, CommentDraft, CommentThread, CommentThreadsStatus, ThreadReply } from "./comment-types.ts";

export type CommentThreadMarginProps = {
  threads: CommentThread[];
  anchors: Record<string, number>;
  activeId: string | null;
  onActivate: (id: string | null) => void;
  onResolve?: (thread: CommentThread, resolved: boolean) => void;
  onReply?: (thread: CommentThread, body: string) => void;
  onDelete?: (thread: CommentThread, reply?: ThreadReply) => void;
  onRetry?: () => void;
  status: CommentThreadsStatus;
  canComment: boolean;
  draft?: CommentDraft | null;
  republished?: boolean;
  onSubmitDraft?: (body: string) => void;
  onCancelDraft?: () => void;
  publishError?: string | null;
  storage?: CommentStorage | null;
  visible?: boolean;
  onVisibleChange?: (visible: boolean) => void;
  toggleHost?: HTMLElement | null;
  showResolved?: boolean;
  topControls?: ReactNode;
  emptyHint?: string;
  collapsedActiveId?: string | null;
  draftAnchorTop?: number;
  autoFocusDraft?: boolean;
  minTop?: number;
  layerOffset?: number;
  heights?: Record<string, number>;
  measuredHeight?: { collapsed: number; active: number };
  className?: string;
};

const PILL_HEIGHT = 32;
const PILL_GAP = 6;

export type CommentsChrome = {
  hostDisplay: "block" | "none";
  panelShown: boolean;
  togglePlacement: "inside" | "floating";
};

export function commentsVisibilityChrome(visible: boolean, floatingHost: boolean): CommentsChrome {
  const floating = floatingHost && !visible;
  return {
    hostDisplay: visible ? "block" : "none",
    panelShown: visible,
    togglePlacement: floating ? "floating" : "inside",
  };
}

type Reader = { getItem(key: string): string | null };
type Writer = { setItem(key: string, value: string): void };
export type CommentStorage = Reader & Writer;

function ThreadPill({
  thread,
  placement,
  active,
  onActivate,
  onMeasure,
}: {
  thread: CommentThread;
  placement: ThreadPlacement | null;
  active: boolean;
  onActivate: () => void;
  onMeasure?: (id: string, height: number) => void;
}) {
  const pillRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    const pill = pillRef.current;
    if (!pill || !onMeasure || typeof ResizeObserver === "undefined") return;
    const report = (height: number) => onMeasure(thread.id, height);
    report(pill.offsetHeight);
    const observer = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1];
      report(entry?.borderBoxSize?.[0]?.blockSize ?? pill.offsetHeight);
    });
    observer.observe(pill);
    return () => observer.disconnect();
  }, [thread.id, onMeasure]);
  const stale = thread.stale === true;
  const resolved = thread.resolvedAt !== null;
  const replies = thread.replies.length;
  return (
    <button
      ref={pillRef}
      type="button"
      data-thread-id={thread.id}
      aria-expanded={active}
      aria-label={`Open thread by ${authorName(thread.author)}, ${resolved ? "resolved" : `${replies} ${replies === 1 ? "reply" : "replies"}`}`}
      onClick={onActivate}
      className={[
        "comment-thread-pill",
        active ? "comment-thread-pill-active" : "",
        resolved ? "comment-thread-pill-resolved" : "",
        stale ? "comment-thread-pill-stale" : "",
        !resolved && replies === 0 ? "comment-thread-pill-solo" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      style={placement ? { top: placement.top } : undefined}
    >
      <UserAvatar aria-hidden="true" image={thread.author.image} />
      {resolved ? (
        <Icon name="check" className="comment-thread-pill-check" />
      ) : replies > 0 ? (
        <span className="comment-thread-pill-count" aria-hidden="true">
          {replies}
        </span>
      ) : null}
    </button>
  );
}

type Focusable = { focus: () => void };
const FOCUSABLE = 'button, [href], input, textarea, select, [tabindex]:not([tabindex="-1"])';

function MobileSheet({ onBackdrop, children }: { onBackdrop: () => void; children: ReactNode }) {
  const sheetRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const previous = document.activeElement as { focus?: () => void; isConnected?: boolean } | null;
    sheetRef.current?.focus();
    return () => {
      if (previous !== null && previous.isConnected !== false && typeof previous.focus === "function") {
        previous.focus();
      }
    };
  }, []);
  return (
    <div
      className="comment-thread-sheet comment-thread-sheet-open"
      onClick={(event: MouseEvent<HTMLDivElement>) => {
        if (event.target === event.currentTarget) onBackdrop();
      }}
    >
      <div
        ref={sheetRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="Comment thread"
        onKeyDown={(event) => {
          if (event.key !== "Tab") return;
          const focusable = Array.from(event.currentTarget.querySelectorAll(FOCUSABLE)) as unknown as Focusable[];
          const first = focusable[0];
          const last = focusable[focusable.length - 1];
          if (first === undefined || last === undefined) return;
          const active: unknown = document.activeElement;
          if (event.shiftKey && (active === first || active === event.currentTarget)) {
            event.preventDefault();
            last.focus();
          } else if (!event.shiftKey && active === last) {
            event.preventDefault();
            first.focus();
          }
        }}
      >
        {children}
      </div>
    </div>
  );
}

const COMPACT_QUERY = "(max-width: 800px)";

function useCompactViewport(): boolean {
  const [compact, setCompact] = useState(
    () => typeof window !== "undefined" && window.matchMedia?.(COMPACT_QUERY).matches === true,
  );
  useEffect(() => {
    const query = window.matchMedia?.(COMPACT_QUERY);
    if (!query) return;
    const update = () => setCompact(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return compact;
}

function DockSlot({ top, children }: { top: number; children: ReactNode }) {
  const slot = useRef<HTMLDivElement>(null);
  const [placed, setPlaced] = useState(top);
  useLayoutEffect(() => {
    const element = slot.current;
    const rail = element?.parentElement;
    if (!element || !rail) return;
    const place = () => setPlaced(Math.max(0, Math.min(top, rail.clientHeight - element.offsetHeight)));
    place();
    const observer = new ResizeObserver(place);
    observer.observe(rail);
    observer.observe(element);
    return () => observer.disconnect();
  }, [top]);
  return (
    <div ref={slot} className="comment-thread-dock-slot" style={{ top: placed }}>
      {children}
    </div>
  );
}

function draftPlacement(
  placements: ThreadPlacement[],
  anchorTop: number,
  height: number,
  minTop: number,
): ThreadPlacement {
  const [placed] = layoutCommentThreads({
    threads: [
      ...placements.map(({ id, anchorTop: top, height: size }) => ({ id, anchorTop: top, height: size })),
      { id: "__draft__", anchorTop, height },
    ],
    activeId: "__draft__",
    gap: PILL_GAP,
    minTop,
  }).filter((placement) => placement.id === "__draft__");
  return placed ?? { id: "__draft__", anchorTop, height, top: marginHeight(placements, PILL_GAP) };
}

function Skeleton() {
  return (
    <div className="comment-thread-skeletons" aria-hidden="true">
      <div className="comment-thread-pill comment-thread-skeleton" />
      <div className="comment-thread-pill comment-thread-skeleton" style={{ top: 44 }} />
    </div>
  );
}

export default function CommentThreadMargin({
  threads,
  anchors,
  activeId,
  onActivate,
  onResolve,
  onReply,
  onDelete,
  onRetry,
  status,
  canComment,
  draft = null,
  republished = false,
  onSubmitDraft,
  onCancelDraft,
  publishError = null,
  storage,
  visible: visibleProp,
  onVisibleChange,
  toggleHost = null,
  showResolved: showResolvedProp,
  topControls,
  emptyHint = "Select text in the document to start a thread.",
  collapsedActiveId = null,
  draftAnchorTop = 0,
  autoFocusDraft = false,
  minTop = 0,
  layerOffset = 0,
  heights = {},
  measuredHeight,
  className,
}: CommentThreadMarginProps) {
  const store = storage === undefined ? browserCommentStorage() : storage;
  const [visibleState, setVisibleState] = useState(() => readCommentsVisible(store));
  const visible = visibleProp ?? visibleState;
  const showResolved = showResolvedProp ?? false;
  const label = useId();
  const collapsed = measuredHeight?.collapsed ?? PILL_HEIGHT;
  const setVisible = (next: boolean) => {
    setVisibleState(next);
    onVisibleChange?.(next);
    writeCommentsVisible(store, next);
    if (!next) onActivate(null);
  };
  const toggle = () => setVisible(!visible);
  const chrome = commentsVisibilityChrome(visible, toggleHost !== null);
  const toggleId = `${label}-toggle`;
  const settledPlacement = useRef(chrome.togglePlacement);
  useEffect(() => {
    if (settledPlacement.current === chrome.togglePlacement) return;
    settledPlacement.current = chrome.togglePlacement;
    document.getElementById(toggleId)?.focus();
  }, [chrome.togglePlacement, toggleId]);
  const toggleControl = (
    <Button
      id={toggleId}
      size="sm"
      variant="ghost"
      aria-pressed={visible}
      aria-controls={label}
      onClick={toggle}
      className="min-h-11"
    >
      {visible ? "Hide comments" : "Show comments"}
    </Button>
  );
  const [measured, setMeasured] = useState<Record<string, number>>({});
  const onMeasure = useCallback((id: string, height: number) => {
    const rounded = Math.ceil(height);
    setMeasured((current) => (current[id] === rounded ? current : { ...current, [id]: rounded }));
  }, []);
  const shown = useMemo(() => visibleThreads(threads, showResolved), [threads, showResolved]);
  const { placed, unplaced } = useMemo(() => partitionPlaced(shown, anchors), [shown, anchors]);
  const placements = useMemo(
    () =>
      layoutCommentThreads({
        threads: placed.map((thread) => ({
          id: thread.id,
          anchorTop: anchors[thread.id] ?? 0,
          height: heights[thread.id] ?? measured[thread.id] ?? collapsed,
        })),
        activeId,
        gap: PILL_GAP,
        minTop,
      }),
    [placed, anchors, heights, measured, activeId, collapsed, minTop],
  );
  const order = useMemo(() => threadOrder(shown, anchors), [shown, anchors]);
  const activeThread = activeId === null ? null : (threads.find((thread) => thread.id === activeId) ?? null);
  const draftTop = draft === null ? 0 : draftPlacement(placements, draftAnchorTop, collapsed, minTop).top;
  const columnTop = marginHeight(placements, PILL_GAP);
  const compact = useCompactViewport();
  const live = useRef({ activeId, onActivate, visible, threads });
  live.current = { activeId, onActivate, visible, threads };
  const pendingLink = useRef(typeof window !== "undefined" && parseThreadHash(window.location.hash) !== null);
  useEffect(() => {
    const onHashChange = () => {
      const current = live.current;
      if (!current.visible) return;
      const id = resolveDeepLink(
        window.location.hash,
        current.threads.map((thread) => thread.id),
      );
      if (id !== null && id !== current.activeId) current.onActivate(id);
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);
  useEffect(() => {
    if (!pendingLink.current || !visible || (status !== "ready" && status !== "empty")) return;
    const id = resolveDeepLink(
      window.location.hash,
      threads.map((thread) => thread.id),
    );
    pendingLink.current = false;
    if (id !== null && id !== live.current.activeId) live.current.onActivate(id);
  }, [threads, status, visible]);
  useEffect(() => {
    if (pendingLink.current || typeof window === "undefined") return;
    const href = window.location.href;
    const next = threadHashUrl(href, activeId);
    if (next !== href) window.history.replaceState(window.history.state, "", next);
  }, [activeId]);
  const sheetOpen =
    compact &&
    visible &&
    status !== "error" &&
    (draft !== null || (activeThread !== null && activeThread.id !== collapsedActiveId));
  const firstThread = order[0] ?? null;
  const showBar = compact || topControls !== undefined || (toggleHost !== null && chrome.togglePlacement === "inside");
  return (
    <section
      id="document-comments"
      className={["comment-thread-margin-root", visible ? "" : "comment-thread-margin-hidden", className ?? ""]
        .filter(Boolean)
        .join(" ")}
      aria-label="Comments"
    >
      {showBar ? (
        <div className="comment-thread-bar">
          {topControls}
          {toggleHost !== null && chrome.togglePlacement === "inside" ? toggleControl : null}
          {compact && visible && status !== "error" && firstThread !== null ? (
            <Button size="sm" variant="ghost" className="min-h-11" onClick={() => onActivate(firstThread)}>
              Open threads
            </Button>
          ) : null}
        </div>
      ) : null}
      {visible && publishError ? (
        <p role="alert" className="comment-thread-alert">
          {publishError}
        </p>
      ) : null}
      <div
        id={label}
        className="comment-thread-margin"
        hidden={!visible}
        style={visible ? { minHeight: columnTop } : undefined}
      >
        {visible ? (
          <>
            {status === "loading" ? <Skeleton /> : null}
            {status === "error" ? (
              <div role="alert" className="comment-thread-error">
                <p>Could not load comments.</p>
                {onRetry ? (
                  <Button size="sm" onClick={onRetry}>
                    Retry
                  </Button>
                ) : null}
              </div>
            ) : null}
            {status === "empty" && draft === null ? <p className="comment-thread-empty">{emptyHint}</p> : null}
            {status !== "error" ? (
              <div className="comment-thread-column">
                {placed.map((thread) => {
                  const placement = placementOf(placements, thread.id);
                  if (!placement) return null;
                  const top = placement.top + layerOffset;
                  if (thread.id === activeId && thread.id !== collapsedActiveId) {
                    return (
                      <div key={thread.id} className="comment-thread-slot comment-thread-slot-active" style={{ top }}>
                        <CommentThreadCard
                          thread={thread}
                          canComment={canComment}
                          onMeasure={(height) => onMeasure(thread.id, height)}
                          onClose={() => onActivate(null)}
                          onResolve={onResolve}
                          onReply={onReply}
                          onDelete={onDelete}
                        />
                      </div>
                    );
                  }
                  if (thread.id === activeId) {
                    return (
                      <ThreadPill
                        key={thread.id}
                        thread={thread}
                        placement={{ ...placement, top }}
                        active
                        onActivate={() => onActivate(null)}
                        onMeasure={onMeasure}
                      />
                    );
                  }
                  return (
                    <ThreadPill
                      key={thread.id}
                      thread={thread}
                      placement={{ ...placement, top }}
                      active={false}
                      onActivate={() => onActivate(thread.id === activeId ? null : thread.id)}
                      onMeasure={onMeasure}
                    />
                  );
                })}
                {draft !== null ? (
                  <span
                    aria-hidden="true"
                    className="comment-thread-pill comment-thread-pill-solo comment-thread-pill-draft"
                    style={{ top: draftTop + layerOffset }}
                  >
                    <UserAvatar aria-hidden="true" image={draft.authorImage} />
                  </span>
                ) : null}
                {draft !== null && !compact ? (
                  <DockSlot top={draftTop + layerOffset}>
                    <CommentComposer
                      draft={draft}
                      republished={republished}
                      autoFocus={autoFocusDraft}
                      onSubmit={onSubmitDraft}
                      onCancel={onCancelDraft}
                    />
                  </DockSlot>
                ) : null}
                {unplaced.length > 0 && !compact ? (
                  <div
                    role="group"
                    aria-label="No location"
                    className="comment-thread-unplaced"
                    style={{ top: columnTop + layerOffset }}
                  >
                    <h3 className="comment-thread-unplaced-title">No location</h3>
                    {unplaced.map((thread) => (
                      <ThreadPill
                        key={thread.id}
                        thread={thread}
                        placement={null}
                        active={false}
                        onActivate={() => onActivate(thread.id)}
                      />
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}
          </>
        ) : null}
      </div>
      {chrome.togglePlacement === "floating" && toggleHost !== null ? createPortal(toggleControl, toggleHost) : null}
      {sheetOpen ? (
        <MobileSheet onBackdrop={() => (draft !== null ? onCancelDraft?.() : onActivate(null))}>
          {draft !== null ? (
            <CommentComposer
              sheet
              republished={republished}
              draft={draft}
              autoFocus={autoFocusDraft}
              onSubmit={onSubmitDraft}
              onCancel={onCancelDraft}
            />
          ) : activeThread !== null ? (
            <CommentThreadCard
              sheet
              key={activeThread.id}
              thread={activeThread}
              canComment={canComment}
              onClose={() => onActivate(null)}
              onResolve={onResolve}
              onReply={onReply}
              onDelete={onDelete}
            />
          ) : null}
        </MobileSheet>
      ) : null}
    </section>
  );
}
