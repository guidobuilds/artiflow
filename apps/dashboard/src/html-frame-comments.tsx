import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { bridgePins, createMessageBudget, type ParentCommand } from "@artiflow/domain/html-bridge";
import type { ElementAnchor } from "@artiflow/domain/comment-anchors";
import { openThreadCount } from "@/comment-visibility.ts";
import { CommentTopbarControl } from "@/components/comments/comment-topbar-control.tsx";
import { CommentComposer } from "@/components/comments/comment-composer.tsx";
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

export function HtmlFrameComments({
  frame,
  nonce,
  revisionId,
  canComment,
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
}: {
  frame: HTMLIFrameElement | null;
  nonce: string;
  revisionId: string;
  canComment: boolean;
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
}) {
  const marginRef = useRef<HTMLDivElement>(null);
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
  const [rows, setRows] = useState<readonly HtmlFrameThread[]>(threads);
  const [allowed, setAllowed] = useState(canComment);
  const [shellRepublished, setShellRepublished] = useState(false);
  const scrollRef = useRef<FrameScroll>({ x: 0, y: 0 });
  const visible = visibleProp ?? visibleState;
  const showResolved = showResolvedProp ?? showResolvedState;
  const visibilityControlled = onVisibleChange !== undefined;
  const setVisible = useCallback(
    (next: boolean) => {
      if (!visibilityControlled) setVisibleState(next);
      onVisibleChange?.(next);
      if (!next) {
        setActiveId(null);
        setDraft(null);
      }
    },
    [onVisibleChange, visibilityControlled],
  );
  const setShowResolved = useCallback(
    (next: boolean) => {
      if (showResolvedProp === undefined) setShowResolvedState(next);
      onShowResolvedChange?.(next);
    },
    [onShowResolvedChange, showResolvedProp],
  );
  const controlled = onCommentingChange !== undefined;
  const commentMode = controlled ? commenting === true : ownedCommenting;
  frameRef.current = frame;
  nonceRef.current = nonce;
  commentingRef.current = commentMode;
  activeRef.current = activeId;
  scrollRef.current = scroll;

  useEffect(() => {
    setRows(threads);
  }, [threads]);
  useEffect(() => {
    setAllowed(canComment);
  }, [canComment]);

  const setCommentMode = useCallback(
    (on: boolean) => {
      if (!controlled) setOwnedCommenting(on);
      onCommentingChange?.(on);
    },
    [controlled, onCommentingChange],
  );

  useEffect(() => {
    if (!visible) {
      if (commentMode) setCommentMode(false);
      setActiveId(null);
      setDraft(null);
    }
  }, [commentMode, setCommentMode, visible]);

  const send = useCallback((command: ParentCommand) => {
    const target = frameRef.current?.contentWindow;
    if (target === null || target === undefined || nonceRef.current === "") return;
    target.postMessage(encodeFrameCommand(command, nonceRef.current), "*");
  }, []);

  const pins = useCallback(
    () => (visible ? openPins(bridgePins(rows), rows, showResolved) : []),
    [rows, showResolved, visible],
  );

  const writer = useMemo<HtmlFrameWriter | null>(() => {
    const { create, reply, resolve, remove } = transport;
    if (create === undefined || reply === undefined || resolve === undefined || remove === undefined) return null;
    return { create, reply, resolve, remove };
  }, [transport]);

  const reload = useCallback(async () => {
    const next = await transport.reload();
    const known = new Set(next.threads.map((thread) => thread.id));
    setRows(next.threads);
    setAllowed(next.canComment);
    setActiveId((current) => (current !== null && known.has(current) ? current : null));
    setStaleIds((current) => current.filter((id) => known.has(id)));
    setGeometry((current) => Object.fromEntries(Object.entries(current).filter(([id]) => known.has(id))));
    setError(null);
    setRetry(null);
  }, [transport]);

  const mutate = useCallback(
    (run: () => Promise<unknown>, after: () => void = () => {}) => {
      setBusy(true);
      setError(null);
      void attemptMutation(run).then((outcome) => {
        setBusy(false);
        if (outcome.ok) {
          setRetry(null);
          after();
          void reload().then(() => {
            send({ type: "pins", pins: pins() });
          });
          return;
        }
        setError(outcome.message);
        setRetry(() => () => mutate(run, after));
      });
    },
    [pins, reload, send],
  );

  useEffect(() => {
    send({ type: "pins", pins: pins() });
    if (activeRef.current !== null) send({ type: "focus", id: activeRef.current });
    if (commentingRef.current) send({ type: "mode", on: true });
  }, [pins, send, rows, nonce, frame]);

  useEffect(() => {
    const node = frameRef.current;
    if (node === null) return;
    const sync = () => send({ type: "pins", pins: pins() });
    node.addEventListener("load", sync);
    return () => node.removeEventListener("load", sync);
  }, [frame, pins, send]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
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
        return;
      }
      if (message.type === "pick") {
        if (!allowed) return;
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
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [allowed, pins, send, setCommentMode]);

  useEffect(() => {
    if (!allowed) return;
    const button = document.querySelector<HTMLButtonElement>('[data-control="comment"]');
    if (button === null) return;
    button.setAttribute("aria-pressed", String(commentMode));
    if (controlled) return;
    const toggle = () => setCommentMode(!commentingRef.current);
    button.addEventListener("click", toggle);
    return () => button.removeEventListener("click", toggle);
  }, [allowed, commentMode, controlled, setCommentMode]);

  useEffect(() => {
    if (!allowed) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && commentMode && draft === null && activeId === null) {
        setCommentMode(false);
        send({ type: "mode", on: false });
        return;
      }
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
  }, [activeId, allowed, commentMode, draft, send, setCommentMode, setVisible, visible]);

  useEffect(() => {
    send({ type: "mode", on: commentMode && visible });
  }, [commentMode, send, visible]);

  useEffect(() => {
    const root = marginRef.current;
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
    const shelf = marginRef.current?.querySelector<HTMLElement>(".comment-thread-margin");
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

  const shown: HtmlFrameThread[] = rows.map((thread) =>
    staleIds.includes(thread.id) ? { ...thread, stale: true, staleLabel: "Element changed" } : thread,
  );
  const activeThread =
    activeId === null
      ? null
      : (shown.find((thread) => thread.id === activeId && (showResolved || thread.resolvedAt === null)) ?? null);
  const activeGeometry = activeThread === null ? undefined : geometry[activeThread.id];
  const resolveThread =
    allowed && writer !== null
      ? (thread: CommentThread, resolved: boolean) => {
          mutate(
            () => writer.resolve(thread.id, resolved),
            () => {
              if (resolved && !showResolved) setActiveId(null);
            },
          );
        }
      : undefined;
  const replyToThread =
    allowed && writer !== null
      ? (thread: CommentThread, body: string) => {
          mutate(() => writer.reply(thread.id, body));
        }
      : undefined;
  const deleteThread =
    allowed && writer !== null
      ? (thread: CommentThread, reply?: ThreadReply) => {
          mutate(
            () => writer.remove((reply ?? thread).id),
            () => {
              if (reply === undefined) setActiveId(null);
            },
          );
        }
      : undefined;
  const onSubmitDraft = (body: string) => {
    if (draft === null || writer === null) return;
    const anchor = draft.anchor;
    let createdId = "";
    mutate(
      () =>
        writer.create({ anchor, body, expectedRevisionId: revisionId }).then((id) => {
          createdId = id;
        }),
      () => {
        setDraft(null);
        setCommentMode(false);
        send({ type: "mode", on: false });
        if (createdId !== "") setActiveId(createdId);
      },
    );
  };
  const onCancelDraft = () => {
    setDraft(null);
    setCommentMode(false);
    send({ type: "mode", on: false });
  };

  return (
    <div
      ref={marginRef}
      id="document-comments"
      className="html-frame-comments"
      data-open={visible ? "true" : undefined}
    >
      <CommentThreadMargin
        threads={shown}
        anchors={anchors}
        minTop={Number.NEGATIVE_INFINITY}
        layerOffset={-scroll.y}
        activeId={activeId}
        collapsedActiveId={activeThread === null ? null : activeThread.id}
        emptyHint="Click an element or select text on the page to start a thread."
        onActivate={(id) => {
          setActiveId(id);
          send({ type: "focus", id });
        }}
        onResolve={resolveThread}
        onReply={replyToThread}
        onDelete={deleteThread}
        onRetry={() => {
          if (retry !== null) {
            retry();
            return;
          }
          void reload();
        }}
        status={rows.length === 0 ? "empty" : "ready"}
        canComment={allowed}
        publishError={error}
        visible={visible}
        onVisibleChange={setVisible}
        toggleHost={toggleHost}
        republished={republished || shellRepublished}
        showResolved={showResolved}
        topControls={
          onVisibleChange === undefined ? (
            <CommentTopbarControl
              openCount={openThreadCount([...rows])}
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
        <HtmlCommentPopover frame={frame} scroll={scroll} anchor={activeGeometry}>
          <CommentThreadCard
            key={activeThread.id}
            thread={activeThread}
            canComment={allowed}
            onClose={() => setActiveId(null)}
            onResolve={resolveThread}
            onReply={replyToThread}
            onDelete={deleteThread}
          />
        </HtmlCommentPopover>
      ) : null}
      {visible && draft !== null ? (
        <HtmlCommentPopover frame={frame} scroll={scroll} anchor={{ x: draft.x, y: draft.y }}>
          <CommentComposer
            autoFocus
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
  scroll,
  anchor,
  children,
}: {
  frame: HTMLIFrameElement | null;
  scroll: FrameScroll;
  anchor: { x: number; y: number };
  children: ReactNode;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number; hidden: boolean }>({
    left: 0,
    top: 0,
    hidden: true,
  });
  useLayoutEffect(() => {
    const popover = rootRef.current;
    const stage = frame?.parentElement ?? null;
    if (popover === null || stage === null) return;
    const place = () => {
      const frameRect = frame?.getBoundingClientRect();
      const stageRect = stage.getBoundingClientRect();
      if (frameRect === undefined) return;
      const pinLeft = anchor.x - scroll.x + (frameRect.left - stageRect.left);
      const pinTop = anchor.y - scroll.y + (frameRect.top - stageRect.top);
      const width = popover.offsetWidth;
      const height = popover.offsetHeight;
      const stageWidth = stage.clientWidth;
      const stageHeight = stage.clientHeight;
      const hidden = pinTop < 0 || pinTop > (frame?.clientHeight ?? 0);
      if (hidden) {
        setPosition((current) => (current.hidden ? current : { left: current.left, top: current.top, hidden: true }));
        return;
      }
      let left = pinLeft + 12;
      let top = pinTop + 12;
      if (left + width > stageWidth) left = pinLeft - width - 12;
      if (top + height > stageHeight) top = pinTop - height - 12;
      left = Math.max(8, Math.min(left, Math.max(8, stageWidth - width - 8)));
      top = Math.max(8, Math.min(top, Math.max(8, stageHeight - height - 8)));
      setPosition((current) =>
        current.left === Math.round(left) && current.top === Math.round(top) && current.hidden === false
          ? current
          : { left: Math.round(left), top: Math.round(top), hidden: false },
      );
    };
    place();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(place) : null;
    observer?.observe(stage);
    observer?.observe(popover);
    window.addEventListener("resize", place);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [anchor, frame, scroll]);
  return (
    <div
      ref={rootRef}
      className="html-comment-popover"
      style={{ left: position.left, top: position.top, display: position.hidden ? "none" : undefined }}
    >
      {children}
    </div>
  );
}
