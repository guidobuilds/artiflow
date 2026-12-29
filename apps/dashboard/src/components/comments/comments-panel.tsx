import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";

import { ArtifactPanel } from "@/components/chrome/artifact-panel.tsx";
import { useKeyboardInset } from "@/components/chrome/use-keyboard-inset.ts";
import { Button } from "@/components/ui/button.tsx";
import { ToolbarButton } from "@/components/ui/toolbar.tsx";
import { useOptionalToast } from "@/components/ui/toast.tsx";
import { parseThreadHash, resolveDeepLink, threadHashUrl } from "@/components/comments/comment-thread-navigation.ts";
import { commentErrorMessage } from "./comment-errors.ts";
import { CommentCard } from "./comment-card.tsx";
import { CommentConfirm } from "./comment-confirm.tsx";
import { CommentField, type CommentFieldAssign } from "./comment-field.tsx";
import { CommentQuote } from "./comment-quote.tsx";
import { PanelSkeletonCards } from "./panel-skeleton.tsx";
import type { CommentThreadTools } from "./comment-thread-tools.ts";
import {
  defaultActiveCommentId,
  listCommentThreads,
  orderCommentThreads,
  threadAfter,
  type CommentAnchorPosition,
} from "./comments-order.ts";
import type { CommentThread, CommentThreadsStatus, ThreadReply } from "./comment-types.ts";

export type CommentMutationResult = string | null | void | Promise<string | null | void>;

type DraftModel = {
  quotedText: string;
  error?: string | null;
  republished?: boolean;
  key?: string;
  heading?: string;
  body?: string;
  onBodyChange?: (body: string) => void;
  assign?: CommentFieldAssign;
  onQuote?: () => void;
  extra?: ReactNode;
};

export type CommentsPanelHandle = { requestClose: () => void; focusTitle: () => void };

export type CommentsPanelProps = {
  ref?: Ref<CommentsPanelHandle>;
  id?: string;
  onClose: () => void;
  threads: readonly CommentThread[];
  placements?: Readonly<Record<string, CommentAnchorPosition>>;
  anchors?: Readonly<Record<string, number>>;
  status: CommentThreadsStatus;
  activeId: string | null;
  onActivate: (id: string | null) => void;
  onResolve?: (thread: CommentThread, resolved: boolean) => CommentMutationResult;
  onReply?: (thread: CommentThread, body: string) => CommentMutationResult;
  onDelete?: (thread: CommentThread, reply?: ThreadReply) => CommentMutationResult;
  onRetry?: () => void;
  canComment: boolean;
  showResolved?: boolean;
  onShowResolvedChange?: (next: boolean) => void;
  draft?: DraftModel | null;
  onSubmitDraft?: (body: string) => CommentMutationResult;
  onCancelDraft?: () => void;
  autoFocusDraft?: boolean;
  onDraftTyped?: (typed: boolean) => void;
  viewerId?: string | null;
  tools?: CommentThreadTools;
  emptyAction?: ReactNode;
  announcement?: string;
  focusTitleOnOpen?: boolean;
};

const DELETED_NOTICE = "This comment was deleted.";

export function CommentsPanel({
  ref,
  id = "document-comments",
  onClose,
  threads,
  placements,
  anchors,
  status,
  activeId,
  onActivate,
  onResolve,
  onReply,
  onDelete,
  onRetry,
  canComment,
  showResolved: showResolvedProp,
  onShowResolvedChange,
  draft = null,
  onSubmitDraft,
  onCancelDraft,
  autoFocusDraft = false,
  onDraftTyped,
  viewerId,
  tools,
  emptyAction,
  announcement = "",
  focusTitleOnOpen = false,
}: CommentsPanelProps) {
  const toast = useOptionalToast();
  const [innerShowResolved, setInnerShowResolved] = useState(false);
  const showResolved = showResolvedProp ?? innerShowResolved;
  const setShowResolved = (next: boolean) => {
    if (showResolvedProp === undefined) setInnerShowResolved(next);
    onShowResolvedChange?.(next);
  };
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [actionErrors, setActionErrors] = useState<Record<string, string | null>>({});
  const rootRef = useRef<HTMLDivElement | null>(null);
  const pendingLink = useRef(typeof window !== "undefined" && parseThreadHash(window.location.hash) !== null);
  const previousActive = useRef<string | null>(null);

  useEffect(() => {
    if (!pendingLink.current) return;
    if (status === "loading" || status === "error") return;
    pendingLink.current = false;
    if (typeof window === "undefined") return;
    const id = resolveDeepLink(
      window.location.hash,
      threads.map((thread) => thread.id),
    );
    if (id !== null && id !== activeId) onActivate(id);
  }, [activeId, onActivate, status, threads]);
  useEffect(() => {
    if (pendingLink.current || typeof window === "undefined") return;
    if (activeId === null && previousActive.current === null) return;
    previousActive.current = activeId;
    const href = window.location.href;
    const next = threadHashUrl(href, activeId);
    if (next !== href) window.history.replaceState(window.history.state, "", next);
  }, [activeId]);

  const positions = useMemo(() => {
    if (placements !== undefined) return placements;
    const next: Record<string, CommentAnchorPosition> = {};
    threads.forEach((thread, index) => {
      const top = anchors?.[thread.id];
      next[thread.id] = { top: top === undefined ? null : top, number: index + 1 };
    });
    return next;
  }, [anchors, placements, threads]);

  const ordered = useMemo(
    () => orderCommentThreads(threads, positions, showResolved),
    [showResolved, positions, threads],
  );
  const rich = tools !== undefined;
  const listed = useMemo(
    () => (!rich ? [] : listCommentThreads(threads, positions, showResolved)),
    [positions, showResolved, threads, rich],
  );
  const effectiveActive = !rich ? defaultActiveCommentId(ordered, activeId) : activeId;
  const resolvedCount = threads.filter((thread) => thread.resolvedAt !== null).length;
  const hasResolved = resolvedCount > 0;
  const visibleCount = ordered.located.length + ordered.unplaced.length;

  useEffect(() => {
    if (activeId === null) return;
    const cards = rootRef.current?.querySelectorAll<HTMLElement>("[data-comment-card-id]");
    if (cards === undefined) return;
    const card = Array.from(cards).find((node) => node.dataset.commentCardId === activeId);
    card?.scrollIntoView?.({ block: "nearest" });
  }, [activeId, status, showResolved]);

  const titleRef = useRef<HTMLHeadingElement | null>(null);
  const keyboardInset = useKeyboardInset();
  const [askingClose, setAskingClose] = useState(false);
  const [notice, setNotice] = useState("");
  const editsTyped = useRef(new Set<string>());
  const removedHere = useRef(new Set<string>());
  const focusTitle = useCallback(() => titleRef.current?.focus({ preventScroll: true }), []);
  const requestClose = () => {
    const typed =
      (draft?.body ?? "").trim() !== "" ||
      Object.values(replyDrafts).some((body) => body.trim() !== "") ||
      editsTyped.current.size > 0;
    if (rich && typed) setAskingClose(true);
    else onClose();
  };
  useImperativeHandle(ref, () => ({ requestClose, focusTitle }));
  useEffect(() => {
    if (focusTitleOnOpen) focusTitle();
  }, [focusTitle, focusTitleOnOpen]);

  const focusThread = useCallback(
    (next: CommentThread | null) => {
      const cards = Array.from(rootRef.current?.querySelectorAll<HTMLElement>("[data-comment-card-id]") ?? []);
      const card = next === null ? undefined : cards.find((node) => node.dataset.commentCardId === next.id);
      const target = card?.querySelector<HTMLElement>("[data-thread-open]");
      if (target === undefined || target === null) focusTitle();
      else target.focus();
    },
    [focusTitle],
  );
  const holdsFocus = (id: string): boolean => {
    const active = document.activeElement;
    if (active === null || active === document.body) return true;
    return active.closest<HTMLElement>("[data-comment-card-id]")?.dataset.commentCardId === id;
  };

  const known = useRef<{ listed: readonly CommentThread[]; focused: string | null }>({ listed: [], focused: null });
  useEffect(() => {
    if (!rich || status === "loading" || status === "error") return;
    const before = known.current;
    known.current = { listed, focused: activeId };
    if (activeId === null || threads.some((thread) => thread.id === activeId)) return;
    if (!before.listed.some((thread) => thread.id === activeId)) return;
    const own = removedHere.current.delete(activeId);
    onActivate(null);
    if (own) return;
    setNotice(DELETED_NOTICE);
    if (!holdsFocus(activeId)) return;
    const next = threadAfter(before.listed, activeId);
    focusThread(next !== null && threads.some((thread) => thread.id === next.id) ? next : null);
  }, [activeId, focusThread, listed, onActivate, status, threads, rich]);

  const deletedNotice = notice === DELETED_NOTICE;
  useEffect(() => {
    if (!deletedNotice || (activeId === null && draft === null)) return;
    setNotice("");
  }, [activeId, deletedNotice, draft]);

  const setError = (id: string, message: string | null) => {
    setActionErrors((current) => ({ ...current, [id]: message }));
  };
  const failureOf = (result: string | null | void): string | null =>
    typeof result === "string" && result !== "" ? result : null;
  const handleResolve = useCallback(
    async (thread: CommentThread, resolved: boolean) => {
      if (onResolve === undefined) return;
      setError(thread.id, null);
      setNotice("");
      let error: string | null = null;
      try {
        error = failureOf(await onResolve(thread, resolved));
      } catch {
        error = commentErrorMessage(undefined);
      }
      if (error !== null) {
        setError(thread.id, error);
        return;
      }
      if (rich) {
        const next = resolved ? threadAfter(listed, thread.id) : null;
        setNotice(resolved ? "Comment resolved" : "Comment reopened");
        if (resolved && holdsFocus(thread.id)) focusThread(next);
        if (resolved && activeId === thread.id) onActivate(null);
        return;
      }
      if (resolved) toast?.("Comment resolved");
    },
    [activeId, focusThread, listed, onActivate, onResolve, toast, rich],
  );
  const handleDelete = useCallback(
    async (thread: CommentThread, reply?: ThreadReply) => {
      if (onDelete === undefined) return;
      const message = reply === undefined ? "Delete this comment and all its replies?" : "Delete this reply?";
      if (!rich && typeof window !== "undefined" && !window.confirm(message)) return;
      setError(thread.id, null);
      setNotice("");
      const next = reply === undefined ? threadAfter(listed, thread.id) : null;
      if (reply === undefined) removedHere.current.add(thread.id);
      let error: string | null = null;
      try {
        error = failureOf(await onDelete(thread, reply));
      } catch {
        error = commentErrorMessage(undefined);
      }
      if (error !== null) {
        removedHere.current.delete(thread.id);
        setError(thread.id, error);
        return;
      }
      if (rich) {
        setNotice(reply === undefined ? "Comment deleted" : "Reply deleted");
        if (reply === undefined && holdsFocus(thread.id)) focusThread(next);
      }
      if (reply === undefined && activeId === thread.id) onActivate(null);
    },
    [activeId, focusThread, listed, onActivate, onDelete, rich],
  );
  const handleReply = useCallback(
    async (thread: CommentThread, body: string): Promise<string | null> => {
      if (onReply === undefined) return null;
      let error: string | null = null;
      try {
        error = failureOf(await onReply(thread, body));
      } catch {
        error = commentErrorMessage(undefined);
      }
      if (error !== null) return error;
      setReplyDrafts((current) => {
        const next = { ...current };
        delete next[thread.id];
        return next;
      });
      return null;
    },
    [onReply],
  );
  const handleSubmitDraft = useCallback(
    async (body: string): Promise<string | null> => {
      if (onSubmitDraft === undefined) return null;
      try {
        return failureOf(await onSubmitDraft(body));
      } catch {
        return commentErrorMessage(undefined);
      }
    },
    [onSubmitDraft],
  );

  const canDelete = canComment && onDelete !== undefined;
  const card = (thread: CommentThread, unplaced: boolean) => (
    <CommentCard
      key={thread.id}
      thread={thread}
      active={effectiveActive === thread.id}
      viewerId={viewerId}
      showQuote={thread.stale === true || unplaced || effectiveActive === thread.id}
      canReply={canComment}
      onActivate={() => onActivate(thread.id)}
      onResolve={
        canComment && onResolve !== undefined ? (entry, resolved) => handleResolve(entry, resolved) : undefined
      }
      onDeleteThread={canDelete ? (entry) => void handleDelete(entry) : undefined}
      onDeleteReply={canDelete ? (entry, reply) => void handleDelete(entry, reply) : undefined}
      replyValue={replyDrafts[thread.id] ?? ""}
      onReplyValueChange={(value) => setReplyDrafts((current) => ({ ...current, [thread.id]: value }))}
      onSubmitReply={canComment && onReply !== undefined ? handleReply : undefined}
      actionError={actionErrors[thread.id] ?? null}
      tools={tools}
      onEditTyped={(typed) => {
        if (typed) editsTyped.current.add(thread.id);
        else editsTyped.current.delete(thread.id);
      }}
    />
  );

  const actions = !hasResolved ? undefined : rich ? (
    <ToolbarButton
      label={`Resolved ${resolvedCount}`}
      showLabel
      size="sm"
      tooltip={showResolved ? "Hide resolved comments" : "Show resolved comments"}
      tooltipAlign="end"
      pressed={showResolved}
      onClick={() => setShowResolved(!showResolved)}
      className="px-2.5 text-[13px] @max-[681px]:h-11"
    />
  ) : (
    <ToolbarButton
      label="Show resolved comments"
      icon="check"
      pressed={showResolved}
      tooltipAlign="end"
      onClick={() => setShowResolved(!showResolved)}
      className="@max-[681px]:h-11 @max-[681px]:min-w-11 @max-[681px]:px-3"
    />
  );

  return (
    <ArtifactPanel
      id={id}
      title="Comments"
      actions={actions}
      onClose={requestClose}
      busy={status === "loading"}
      {...(!rich
        ? {}
        : {
            titleRef,
            stickyTitle: true,
            tall: draft !== null || activeId !== null,
            bottomInset: keyboardInset,
          })}
    >
      <div ref={rootRef}>
        {!rich ? null : (
          <p role="status" className={deletedNotice ? "m-0 text-[13px] text-fg-muted" : "sr-only"}>
            {notice}
          </p>
        )}
        {!rich ? null : (
          <p role="status" className="sr-only">
            {announcement}
          </p>
        )}
        {askingClose ? (
          <CommentConfirm
            className="sticky top-11 z-1 mt-2 rounded-[10px] border border-line-strong bg-bg-raised p-3 shadow-pop"
            text="Discard comment?"
            keepLabel="Keep writing"
            confirmLabel="Discard"
            onKeep={() => {
              setAskingClose(false);
              const field = rootRef.current?.querySelector<HTMLElement>('[data-comment-input="typed"]');
              if (field === undefined || field === null) focusTitle();
              else field.focus();
            }}
            onConfirm={() => {
              setAskingClose(false);
              onClose();
            }}
          />
        ) : null}
        {tools !== undefined && !tools.canWrite && status !== "loading" && status !== "error" ? (
          <p className="mt-2 mb-0 text-[13px] leading-[1.45] text-fg-muted">
            You can read comments here. Ask the owner for access to comment.
          </p>
        ) : null}
        {draft !== null && onSubmitDraft !== undefined ? (
          <div className="mt-2 rounded-[10px] border border-line-strong bg-surface p-[11px_12px]" data-new-comment="">
            {draft.heading === undefined ? null : (
              <h3 className="m-0 mb-1.5 text-[13px] font-medium text-fg-muted">{draft.heading}</h3>
            )}
            <CommentQuote text={draft.quotedText} flush onSelect={draft.onQuote} />
            {draft.extra}
            <CommentField
              key={draft.key}
              mode="new"
              people={tools?.people}
              assign={draft.assign}
              value={draft.body}
              onChange={draft.onBodyChange}
              autoFocus={autoFocusDraft}
              republished={draft.republished === true}
              error={draft.error ?? null}
              onSubmit={handleSubmitDraft}
              onCancel={onCancelDraft}
              onTypedChange={onDraftTyped}
            />
          </div>
        ) : null}
        {status === "loading" ? <PanelSkeletonCards /> : null}
        {status === "error" ? (
          <div role="alert" className="grid justify-items-start gap-2 pt-2 text-[13px] text-fg-muted">
            <p>Could not load comments.</p>
            {onRetry === undefined ? null : (
              <Button size="sm" onClick={onRetry}>
                {rich ? "Try again" : "Retry"}
              </Button>
            )}
          </div>
        ) : null}
        {rich && status !== "loading" && status !== "error" ? (
          <>
            {listed.some((thread) => thread.resolvedAt === null) || draft !== null ? null : (
              <div className="grid justify-items-center gap-3 px-3 py-10 text-center text-[14px] text-fg-muted">
                <p className="m-0 font-medium text-fg">No open comments</p>
                {hasResolved ? null : emptyAction}
              </div>
            )}
            {listed.map((thread) => card(thread, false))}
          </>
        ) : null}
        {!rich && status !== "loading" && status !== "error" ? (
          <>
            {ordered.located.map((thread) => card(thread, false))}
            {ordered.unplaced.length > 0 ? (
              <section aria-label="No location">
                <h3 className="mt-[18px] mb-2 text-[13px] font-semibold">No location</h3>
                {ordered.unplaced.map((thread) => card(thread, true))}
              </section>
            ) : null}
            {visibleCount === 0 && draft === null ? (
              <p className="px-3 py-12 text-center text-[14px] text-fg-muted">No open comments</p>
            ) : null}
          </>
        ) : null}
      </div>
    </ArtifactPanel>
  );
}

export default CommentsPanel;
