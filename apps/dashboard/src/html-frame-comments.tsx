import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { bridgePins, createMessageBudget, type ParentCommand } from "@artiflow/domain/html-bridge";
import type { ElementAnchor } from "@artiflow/domain/comment-anchors";
import { openThreadCount } from "@/comment-visibility.ts";
import { CommentTopbarControl } from "@/components/comments/comment-topbar-control.tsx";
import CommentThreadMargin, { commentsVisibilityChrome } from "@/components/comments/comment-thread-margin.tsx";
import { attemptMutation } from "@/viewer-mutations.ts";
import { draftFlagOf, republishedSince, viewportAnchor } from "@/viewer-thread-sync.ts";

import { acceptFrameMessage, encodeFrameCommand } from "./html-frame-bridge.ts";
import { editingTarget } from "./html-surface.ts";
import type { HtmlFrameThread, HtmlFrameTransport, HtmlFrameWriter } from "./html-frame-transport.ts";

export type { HtmlFrameThread, HtmlFrameTransport } from "./html-frame-transport.ts";

type Draft = { anchor: ElementAnchor; top: number };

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
  const [geometry, setGeometry] = useState<Record<string, number>>({});
  const [staleIds, setStaleIds] = useState<string[]>([]);
  const [scrollY, setScrollY] = useState(0);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState<(() => void) | null>(null);
  const [rows, setRows] = useState<readonly HtmlFrameThread[]>(threads);
  const [allowed, setAllowed] = useState(canComment);
  const [shellRepublished, setShellRepublished] = useState(false);
  const scrollRef = useRef(0);
  const visible = visibleProp ?? visibleState;
  const showResolved = showResolvedProp ?? showResolvedState;
  const visibilityControlled = onVisibleChange !== undefined;
  const setVisible = useCallback(
    (next: boolean) => {
      if (!visibilityControlled) setVisibleState(next);
      onVisibleChange?.(next);
      if (!next) setActiveId(null);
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
  scrollRef.current = scrollY;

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
    if (!visible && commentMode) setCommentMode(false);
  }, [commentMode, setCommentMode, visible]);

  const send = useCallback((command: ParentCommand) => {
    const target = frameRef.current?.contentWindow;
    if (target === null || target === undefined || nonceRef.current === "") return;
    target.postMessage(encodeFrameCommand(command, nonceRef.current), "*");
  }, []);

  const pins = useCallback(() => (visible ? bridgePins(rows) : []), [rows, visible]);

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
        setGeometry((current) => ({ ...current, [message.id]: message.y }));
        setStaleIds((current) => {
          const stale = current.includes(message.id);
          if (!message.visible && !stale) return [...current, message.id];
          if (message.visible && stale) return current.filter((id) => id !== message.id);
          return current;
        });
        return;
      }
      if (message.type === "scroll") {
        setScrollY(message.y);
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
          },
          top: Math.round(message.viewportY + scrollRef.current),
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
  for (const [id, y] of Object.entries(geometry)) anchors[id] = anchorFor(y, frameGap);
  const chrome = commentsVisibilityChrome(visible, toggleHost !== null);
  useEffect(() => {
    if (host !== null) host.style.display = chrome.hostDisplay;
    if (toggleHost !== null) toggleHost.style.display = chrome.togglePlacement === "floating" ? "block" : "none";
    shell?.classList.toggle("comments-visible", visible);
  }, [chrome.hostDisplay, chrome.togglePlacement, host, shell, toggleHost, visible]);

  const shown = rows.map((thread) =>
    staleIds.includes(thread.id) ? { ...thread, stale: true, staleLabel: "Element changed" } : thread,
  );
  const clearDraft = () => {
    setDraft(null);
    setCommentMode(false);
    send({ type: "mode", on: false });
  };

  return (
    <div ref={marginRef} id="document-comments">
      <CommentThreadMargin
        threads={shown}
        anchors={anchors}
        minTop={Number.NEGATIVE_INFINITY}
        layerOffset={-scrollY}
        activeId={activeId}
        onActivate={(id) => {
          setActiveId(id);
          send({ type: "focus", id });
        }}
        onResolve={
          allowed && writer !== null
            ? (thread, resolved) => {
                mutate(() => writer.resolve(thread.id, resolved));
              }
            : undefined
        }
        onReply={
          allowed && writer !== null
            ? (thread, body) => {
                mutate(() => writer.reply(thread.id, body));
              }
            : undefined
        }
        onDelete={
          allowed && writer !== null
            ? (thread, reply) => {
                mutate(() => writer.remove((reply ?? thread).id));
              }
            : undefined
        }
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
        draft={
          draft === null
            ? null
            : {
                quotedText: draft.anchor.textHint || draft.anchor.selector,
                body: "",
                busy,
                error,
              }
        }
        draftAnchorTop={draft === null ? 0 : anchorFor(draft.top, frameGap) - 16}
        onSubmitDraft={(body) => {
          if (draft === null || writer === null) return;
          const anchor = draft.anchor;
          mutate(
            () => writer.create({ anchor, body, expectedRevisionId: revisionId }),
            () => {
              setDraft(null);
              setCommentMode(false);
              send({ type: "mode", on: false });
            },
          );
        }}
        onCancelDraft={clearDraft}
      />
    </div>
  );
}
