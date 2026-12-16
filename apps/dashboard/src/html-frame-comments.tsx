import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";

import { bridgePins, createMessageBudget, type ParentCommand } from "@artiflow/domain/html-bridge";
import type { ElementAnchor } from "@artiflow/domain/comment-anchors";
import { openThreadCount } from "@/comment-visibility.ts";
import { CommentTopbarControl } from "@/components/comments/comment-topbar-control.tsx";
import { DISMISS_LEVEL } from "@/components/ui/dismiss-stack.ts";
import { useDismissLayer } from "@/components/ui/use-dismiss-layer.ts";
import { CommentComposer } from "@/components/comments/comment-composer.tsx";
import { CommentPopover } from "@/components/comments/comment-popover.tsx";
import { CommentThreadCard } from "@/components/comments/comment-thread-card.tsx";
import type { CommentThread, ThreadReply } from "@/components/comments/comment-types.ts";
import CommentThreadMargin, { commentsVisibilityChrome } from "@/components/comments/comment-thread-margin.tsx";
import { attemptMutation } from "@/viewer-mutations.ts";
import { draftFlagOf, republishedSince, viewportAnchor } from "@/viewer-thread-sync.ts";

import { acceptFrameMessage, encodeFrameCommand } from "./html-frame-bridge.ts";
import { openPins } from "./html-frame-pins.ts";
import { editingTarget } from "./html-surface.ts";
import type { HtmlFrameThread, HtmlFrameTransport, HtmlFrameWriter } from "./html-frame-transport.ts";

export type { HtmlFrameThread, HtmlFrameTransport } from "./html-frame-transport.ts";

type Draft = { anchor: ElementAnchor; x: number; y: number };
type PinGeometry = { x: number; y: number; visible: boolean };
type FrameScroll = { x: number; y: number };

export type HtmlFrameCommentsArgs = {
  frame: HTMLIFrameElement | null;
  nonce: string;
  revisionId: string;
  canComment: boolean;
  canCreate?: boolean;
  threads: readonly HtmlFrameThread[];
  transport: HtmlFrameTransport;
  shell?: HTMLElement | null;
  host?: HTMLElement | null;
  toggleHost?: HTMLElement | null;
  visible?: boolean;
  onVisibleChange?: (next: boolean) => void;
  showResolved?: boolean;
  onShowResolvedChange?: (next: boolean) => void;
  commenting?: boolean;
  onCommentingChange?: (on: boolean) => void;
  republished?: boolean;
  onDraftTyped?: (typed: boolean) => void;
  onThreadOpened?: (id: string) => void;
};

export type HtmlFrameCommentsController = {
  rootRef: RefObject<HTMLDivElement | null>;
  activeId: string | null;
  activate: (id: string | null) => void;
  closeActive: () => void;
  visible: boolean;
  setVisible: (next: boolean) => void;
  showResolved: boolean;
  setShowResolved: (next: boolean) => void;
  commentMode: boolean;
  geometry: Record<string, PinGeometry>;
  staleIds: string[];
  scroll: FrameScroll;
  draft: Draft | null;
  busy: boolean;
  error: string | null;
  retry: (() => void) | null;
  retryLoad: () => void;
  republished: boolean;
  shown: HtmlFrameThread[];
  anchors: Record<string, number>;
  writer: HtmlFrameWriter | null;
  pins: () => ReturnType<typeof openPins>;
  resolveThread: ((thread: CommentThread, resolved: boolean) => Promise<string | null>) | undefined;
  replyToThread: ((thread: CommentThread, body: string) => Promise<string | null>) | undefined;
  deleteThread: ((thread: CommentThread, reply?: ThreadReply) => Promise<string | null>) | undefined;
  onSubmitDraft: (body: string) => Promise<string | null>;
  onCancelDraft: () => void;
  chrome: ReturnType<typeof commentsVisibilityChrome>;
};

export function useHtmlFrameComments({
  frame,
  nonce,
  revisionId,
  canComment,
  canCreate,
  threads,
  transport,
  shell = null,
  host = null,
  toggleHost = null,
  visible: visibleProp,
  onVisibleChange,
  showResolved: showResolvedProp,
  onShowResolvedChange,
  commenting,
  onCommentingChange,
  republished = false,
  onDraftTyped,
  onThreadOpened,
}: HtmlFrameCommentsArgs): HtmlFrameCommentsController {
  const rootRef = useRef<HTMLDivElement>(null);
  const budget = useRef(createMessageBudget());
  const frameRef = useRef(frame);
  const nonceRef = useRef(nonce);
  const commentingRef = useRef(false);
  const activeRef = useRef<string | null>(null);
  const [ownedCommenting, setOwnedCommenting] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [visibleState, setVisibleState] = useState(true);
  const [showResolvedState, setShowResolvedState] = useState(false);
  const [geometry, setGeometry] = useState<Record<string, PinGeometry>>({});
  const [staleIds, setStaleIds] = useState<string[]>([]);
  const [scroll, setScroll] = useState<FrameScroll>({ x: 0, y: 0 });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState<(() => void) | null>(null);
  const [shellRepublished, setShellRepublished] = useState(false);
  const scrollRef = useRef<FrameScroll>({ x: 0, y: 0 });
  const visible = visibleProp ?? visibleState;
  const canCreateNow = canCreate ?? canComment;
  const showResolved = showResolvedProp ?? showResolvedState;
  const visibilityControlled = onVisibleChange !== undefined;
  const controlled = onCommentingChange !== undefined;
  const commentMode = controlled ? commenting === true : ownedCommenting;
  const setCommentMode = useCallback(
    (on: boolean) => {
      if (!controlled) setOwnedCommenting(on);
      onCommentingChange?.(on);
    },
    [controlled, onCommentingChange],
  );
  const setVisible = useCallback(
    (next: boolean) => {
      if (!visibilityControlled) setVisibleState(next);
      onVisibleChange?.(next);
      if (!next) {
        setCommentMode(false);
        setActiveId(null);
        setDraft(null);
      }
    },
    [onVisibleChange, setCommentMode, visibilityControlled],
  );
  const setShowResolved = useCallback(
    (next: boolean) => {
      if (showResolvedProp === undefined) setShowResolvedState(next);
      onShowResolvedChange?.(next);
    },
    [onShowResolvedChange, showResolvedProp],
  );
  frameRef.current = frame;
  nonceRef.current = nonce;
  commentingRef.current = commentMode;
  activeRef.current = activeId;
  scrollRef.current = scroll;

  const send = useCallback((command: ParentCommand) => {
    const target = frameRef.current?.contentWindow;
    if (target === null || target === undefined || nonceRef.current === "") return;
    target.postMessage(encodeFrameCommand(command, nonceRef.current), "*");
  }, []);

  const pinsFor = useCallback(
    (rows: readonly HtmlFrameThread[]) => (visible ? openPins(bridgePins(rows), rows, showResolved) : []),
    [showResolved, visible],
  );
  const pins = useCallback(() => pinsFor(threads), [pinsFor, threads]);

  const writer = useMemo<HtmlFrameWriter | null>(() => {
    const { create, reply, resolve, remove } = transport;
    if (create === undefined || reply === undefined || resolve === undefined || remove === undefined) return null;
    return { create, reply, resolve, remove };
  }, [transport]);

  const reload = useCallback(async () => {
    const next = await transport.reload();
    const known = new Set(next.threads.map((thread) => thread.id));
    setActiveId((current) => (current !== null && known.has(current) ? current : null));
    setStaleIds((current) => current.filter((id) => known.has(id)));
    setGeometry((current) => Object.fromEntries(Object.entries(current).filter(([id]) => known.has(id))));
    setError(null);
    setRetry(null);
    return next.threads;
  }, [transport]);

  const mutate = useCallback(
    async (run: () => Promise<unknown>, after: () => void = () => {}): Promise<string | null> => {
      setBusy(true);
      setError(null);
      const outcome = await attemptMutation(run);
      setBusy(false);
      if (outcome.ok) {
        setRetry(null);
        after();
        void reload().then((next) => {
          send({ type: "pins", pins: pinsFor(next) });
        });
        return null;
      }
      setError(outcome.message);
      setRetry(() => () => {
        void mutate(run, after);
      });
      return outcome.message;
    },
    [pinsFor, reload, send],
  );

  useEffect(() => {
    send({ type: "pins", pins: pins() });
    if (activeRef.current !== null) send({ type: "focus", id: activeRef.current });
    if (commentingRef.current) send({ type: "mode", on: true });
  }, [pins, send, threads, nonce, frame]);

  const onFrameLoad = useEffectEvent(() => {
    send({ type: "pins", pins: pins() });
  });
  useEffect(() => {
    const node = frameRef.current;
    if (node === null) return;
    const sync = () => onFrameLoad();
    node.addEventListener("load", sync);
    return () => node.removeEventListener("load", sync);
  }, [frame]);

  const onFrameMessage = useEffectEvent((event: MessageEvent) => {
    const message = acceptFrameMessage(event, {
      nonce: nonceRef.current,
      frame: frameRef.current?.contentWindow ?? null,
      budget: budget.current,
    });
    if (message === null) return;
    if (message.type === "ready") {
      send({ type: "pins", pins: pins() });
      if (activeRef.current !== null) send({ type: "focus", id: activeRef.current });
      if (commentingRef.current) send({ type: "mode", on: true });
      return;
    }
    if (message.type === "geometry") {
      setGeometry((current) => ({
        ...current,
        [message.id]: { x: message.x, y: message.y, visible: message.visible },
      }));
      setStaleIds((current) => {
        const stale = current.includes(message.id);
        if (!message.visible && !stale) return [...current, message.id];
        if (message.visible && stale) return current.filter((id) => id !== message.id);
        return current;
      });
      return;
    }
    if (message.type === "scroll") {
      setScroll((current) => ({ x: message.x ?? current.x, y: message.y }));
      return;
    }
    if (message.type === "dismiss") {
      setActiveId(null);
      setDraft(null);
      return;
    }
    if (message.type === "pin-click") {
      setActiveId(message.id);
      send({ type: "focus", id: message.id });
      onThreadOpened?.(message.id);
      return;
    }
    if (message.type === "pick") {
      if (!canCreateNow) return;
      setCommentMode(false);
      setActiveId(null);
      send({ type: "focus", id: null });
      setDraft({
        anchor: {
          kind: "element",
          selector: message.selector,
          textHint: message.textHint,
          point: { x: message.x, y: message.y },
          viewportWidth: Math.round(message.viewportWidth),
          ...(message.range === undefined
            ? {}
            : {
                range: { start: message.range.start, end: message.range.end, quotedText: message.range.quotedText },
              }),
        },
        x: Math.round((message.viewportX ?? 0) + scrollRef.current.x),
        y: Math.round(message.viewportY + scrollRef.current.y),
      });
    }
  });
  useEffect(() => {
    const listener = (event: MessageEvent) => onFrameMessage(event);
    window.addEventListener("message", listener);
    return () => window.removeEventListener("message", listener);
  }, []);

  useEffect(() => {
    if (!canCreateNow) return;
    const button = document.querySelector<HTMLButtonElement>('[data-control="comment"]');
    if (button === null) return;
    button.setAttribute("aria-pressed", String(commentMode));
    if (controlled) return;
    const toggle = () => setCommentMode(!commentingRef.current);
    button.addEventListener("click", toggle);
    return () => button.removeEventListener("click", toggle);
  }, [canCreateNow, commentMode, controlled, setCommentMode]);

  useEffect(() => {
    if (!canCreateNow) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key !== "c" && event.key !== "C") return;
      if (editingTarget(event.target)) return;
      if (event.target !== document.body && event.target !== document.documentElement) return;
      event.preventDefault();
      const next = !commentingRef.current;
      if (next && !visible) setVisible(true);
      setCommentMode(next);
      send({ type: "mode", on: next });
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [canCreateNow, send, setCommentMode, setVisible, visible]);

  useEffect(() => {
    send({ type: "mode", on: commentMode && visible });
  }, [commentMode, send, visible]);

  const closePick = useCallback(() => {
    setCommentMode(false);
    send({ type: "mode", on: false });
  }, [send, setCommentMode]);
  useDismissLayer(commentMode && visible && draft === null && activeId === null, closePick, DISMISS_LEVEL.commentPick);

  useEffect(() => {
    const root = rootRef.current;
    if (root === null) return;
    const publish = () => {
      const typed = draftFlagOf(root) !== null;
      onDraftTyped?.(typed);
      if (shell !== null) {
        if (typed) shell.dataset.commentDraft = "typed";
        else delete shell.dataset.commentDraft;
        setShellRepublished(typed ? republishedSince(shell) : false);
      }
    };
    publish();
    if (typeof MutationObserver !== "function") return;
    const observer = new MutationObserver(publish);
    observer.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-comment-draft", "data-comment-input"],
    });
    const shellObserver = shell === null ? null : new MutationObserver(publish);
    shellObserver?.observe(shell as HTMLElement, {
      attributes: true,
      attributeFilter: ["data-revision-stale"],
    });
    return () => {
      observer.disconnect();
      shellObserver?.disconnect();
    };
  }, [onDraftTyped, shell]);

  const offset = (): number => {
    const shelf = rootRef.current?.querySelector<HTMLElement>(".comment-thread-margin");
    if (frame === null) return 0;
    return Math.round(frame.getBoundingClientRect().top - (shelf?.getBoundingClientRect().top ?? 0));
  };
  const anchorFor = (docY: number, frameGap: number): number => viewportAnchor(docY, 0, frameGap, 0);
  const frameGap = offset();
  const anchors: Record<string, number> = {};
  for (const [id, entry] of Object.entries(geometry)) anchors[id] = anchorFor(entry.y, frameGap);
  const chrome = commentsVisibilityChrome(visible, toggleHost !== null);
  useEffect(() => {
    if (host !== null) host.style.display = chrome.hostDisplay;
    if (toggleHost !== null) toggleHost.style.display = chrome.togglePlacement === "floating" ? "block" : "none";
    shell?.classList.toggle("comments-visible", visible);
  }, [chrome.hostDisplay, chrome.togglePlacement, host, shell, toggleHost, visible]);

  const shown: HtmlFrameThread[] = threads.map((thread) =>
    staleIds.includes(thread.id) ? { ...thread, stale: true, staleLabel: "Element changed" } : thread,
  );
  const resolveThread =
    canComment && writer !== null
      ? (thread: CommentThread, resolved: boolean): Promise<string | null> =>
          mutate(
            () => writer.resolve(thread.id, resolved),
            () => {
              if (resolved && !showResolved) setActiveId(null);
            },
          )
      : undefined;
  const replyToThread =
    canComment && writer !== null
      ? (thread: CommentThread, body: string): Promise<string | null> => mutate(() => writer.reply(thread.id, body))
      : undefined;
  const deleteThread =
    canComment && writer !== null
      ? (thread: CommentThread, reply?: ThreadReply): Promise<string | null> =>
          mutate(
            () => writer.remove((reply ?? thread).id),
            () => {
              if (reply === undefined) setActiveId(null);
            },
          )
      : undefined;
  const onSubmitDraft = useCallback(
    async (body: string): Promise<string | null> => {
      if (draft === null || writer === null) return null;
      const anchor = draft.anchor;
      let createdId = "";
      const failure = await mutate(
        () =>
          writer.create({ anchor, body, expectedRevisionId: revisionId }).then((id) => {
            createdId = id;
          }),
        () => {
          setDraft(null);
          setCommentMode(false);
          send({ type: "mode", on: false });
          if (createdId !== "") {
            setActiveId(createdId);
            onThreadOpened?.(createdId);
          }
        },
      );
      return failure;
    },
    [draft, mutate, onThreadOpened, revisionId, send, setCommentMode],
  );
  const onCancelDraft = useCallback(() => {
    setDraft(null);
    setCommentMode(false);
    send({ type: "mode", on: false });
  }, [send, setCommentMode]);
  const closeActive = useCallback(() => setActiveId(null), []);
  const activate = useCallback(
    (id: string | null) => {
      setActiveId(id);
      send({ type: "focus", id });
    },
    [send],
  );
  const retryLoad = useCallback(() => {
    if (retry !== null) {
      retry();
      return;
    }
    void reload();
  }, [reload, retry]);

  return {
    rootRef,
    activeId,
    activate,
    closeActive,
    visible,
    setVisible,
    showResolved,
    setShowResolved,
    commentMode,
    geometry,
    staleIds,
    scroll,
    draft,
    busy,
    error,
    retry,
    retryLoad,
    republished: republished || shellRepublished,
    shown,
    anchors,
    writer,
    pins,
    resolveThread,
    replyToThread,
    deleteThread,
    onSubmitDraft,
    onCancelDraft,
    chrome,
  };
}

export function HtmlFrameComments({
  frame,
  nonce,
  revisionId,
  canComment,
  canCreate,
  threads,
  transport,
  shell = null,
  host = null,
  toggleHost = null,
  visible: visibleProp,
  onVisibleChange,
  showResolved: showResolvedProp,
  onShowResolvedChange,
  commenting,
  onCommentingChange,
  republished = false,
  onDraftTyped,
}: HtmlFrameCommentsArgs) {
  const controller = useHtmlFrameComments({
    frame,
    nonce,
    revisionId,
    canComment,
    canCreate,
    threads,
    transport,
    shell,
    host,
    toggleHost,
    visible: visibleProp,
    onVisibleChange,
    showResolved: showResolvedProp,
    onShowResolvedChange,
    commenting,
    onCommentingChange,
    republished,
    onDraftTyped,
  });
  const {
    rootRef,
    activeId,
    activate,
    closeActive,
    visible,
    setVisible,
    showResolved,
    setShowResolved,
    geometry,
    scroll,
    draft,
    busy,
    error,
    retryLoad,
    republished: shownAsRepublished,
    shown,
    anchors,
    resolveThread,
    replyToThread,
    deleteThread,
    onSubmitDraft,
    onCancelDraft,
  } = controller;
  const activeThread =
    activeId === null
      ? null
      : (shown.find((thread) => thread.id === activeId && (showResolved || thread.resolvedAt === null)) ?? null);
  const activeGeometry = activeThread === null ? undefined : geometry[activeThread.id];

  return (
    <div ref={rootRef} id="document-comments" className="html-frame-comments" data-open={visible ? "true" : undefined}>
      <CommentThreadMargin
        threads={shown}
        anchors={anchors}
        minTop={Number.NEGATIVE_INFINITY}
        layerOffset={-scroll.y}
        activeId={activeId}
        collapsedActiveId={activeThread === null ? null : activeThread.id}
        onActivate={activate}
        onResolve={resolveThread}
        onReply={replyToThread}
        onDelete={deleteThread}
        onRetry={retryLoad}
        status={threads.length === 0 ? "empty" : "ready"}
        canComment={canComment}
        publishError={error}
        visible={visible}
        onVisibleChange={setVisible}
        toggleHost={toggleHost}
        showResolved={showResolved}
        topControls={
          onVisibleChange === undefined ? (
            <CommentTopbarControl
              openCount={openThreadCount([...threads])}
              visible={visible}
              onVisibleChange={setVisible}
              showResolved={showResolved}
              onShowResolvedChange={setShowResolved}
              controls="document-comments"
            />
          ) : undefined
        }
      />
      {visible && activeThread !== null && activeGeometry !== undefined ? (
        <HtmlCommentPopover
          frame={frame}
          scrollX={scroll.x}
          scrollY={scroll.y}
          anchorX={activeGeometry.x}
          anchorY={activeGeometry.y}
        >
          <CommentThreadCard
            key={activeThread.id}
            thread={activeThread}
            canComment={canComment}
            onClose={closeActive}
            onResolve={resolveThread}
            onReply={replyToThread}
            onDelete={deleteThread}
          />
        </HtmlCommentPopover>
      ) : null}
      {visible && draft !== null ? (
        <HtmlCommentPopover
          autoFocus
          frame={frame}
          scrollX={scroll.x}
          scrollY={scroll.y}
          anchorX={draft.x}
          anchorY={draft.y}
        >
          <CommentComposer
            autoFocus
            republished={shownAsRepublished}
            draft={{
              quotedText: draft.anchor.range?.quotedText || draft.anchor.textHint || draft.anchor.selector,
              body: "",
              busy,
              error,
            }}
            onSubmit={onSubmitDraft}
            onCancel={onCancelDraft}
          />
        </HtmlCommentPopover>
      ) : null}
    </div>
  );
}

function HtmlCommentPopover({
  frame,
  scrollX,
  scrollY,
  anchorX,
  anchorY,
  autoFocus = false,
  children,
}: {
  frame: HTMLIFrameElement | null;
  scrollX: number;
  scrollY: number;
  anchorX: number;
  anchorY: number;
  autoFocus?: boolean;
  children: ReactNode;
}) {
  return (
    <CommentPopover
      frame={frame}
      scrollX={scrollX}
      scrollY={scrollY}
      anchorX={anchorX}
      anchorY={anchorY}
      autoFocus={autoFocus}
      className="html-comment-popover"
    >
      {children}
    </CommentPopover>
  );
}
