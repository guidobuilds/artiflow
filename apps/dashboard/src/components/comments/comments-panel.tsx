import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { ArtifactPanel } from "@/components/chrome/artifact-panel.tsx";
import { Button } from "@/components/ui/button.tsx";
import { ToolbarButton } from "@/components/ui/toolbar.tsx";
import { useOptionalToast } from "@/components/ui/toast.tsx";
import { parseThreadHash, resolveDeepLink, threadHashUrl } from "@/comment-thread-navigation.ts";
import { commentErrorMessage } from "./comment-errors.ts";
import { CommentCard } from "./comment-card.tsx";
import { CommentField } from "./comment-field.tsx";
import { CommentQuote } from "./comment-quote.tsx";
import { defaultActiveCommentId, orderCommentThreads, type CommentAnchorPosition } from "./comments-order.ts";
import type { CommentThread, CommentThreadsStatus, ThreadReply } from "./comment-types.ts";

export type CommentMutationResult = string | null | void | Promise<string | null | void>;

type DraftModel = {
  quotedText: string;
  error?: string | null;
  republished?: boolean;
};

export type CommentsPanelProps = {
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
};

function SkeletonCard() {
  return (
    <div
      aria-hidden="true"
      data-comment-skeleton=""
      className="mt-2 h-[86px] rounded-[10px] border border-line bg-surface-2"
    />
  );
}

export function CommentsPanel({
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
  const effectiveActive = defaultActiveCommentId(ordered, activeId);
  const hasResolved = threads.some((thread) => thread.resolvedAt !== null);
  const visibleCount = ordered.located.length + ordered.unplaced.length;

  useEffect(() => {
    if (activeId === null) return;
    const cards = rootRef.current?.querySelectorAll<HTMLElement>("[data-comment-card-id]");
    if (cards === undefined) return;
    const card = Array.from(cards).find((node) => node.dataset.commentCardId === activeId);
    card?.scrollIntoView?.({ block: "nearest" });
  }, [activeId, status, showResolved]);

  const setError = (id: string, message: string | null) => {
    setActionErrors((current) => ({ ...current, [id]: message }));
  };
  const failureOf = (result: string | null | void): string | null =>
    typeof result === "string" && result !== "" ? result : null;
  const handleResolve = useCallback(
    async (thread: CommentThread, resolved: boolean) => {
      if (onResolve === undefined) return;
      setError(thread.id, null);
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
      if (resolved) toast?.("Comment resolved");
    },
    [onResolve, toast],
  );
  const handleDelete = useCallback(
    async (thread: CommentThread, reply?: ThreadReply) => {
      if (onDelete === undefined) return;
      const message = reply === undefined ? "Delete this comment and all its replies?" : "Delete this reply?";
      if (typeof window !== "undefined" && !window.confirm(message)) return;
      setError(thread.id, null);
      let error: string | null = null;
      try {
        error = failureOf(await onDelete(thread, reply));
      } catch {
        error = commentErrorMessage(undefined);
      }
      if (error !== null) {
        setError(thread.id, error);
        return;
      }
      if (reply === undefined && activeId === thread.id) onActivate(null);
    },
    [activeId, onActivate, onDelete],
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
      showQuote={thread.stale === true || unplaced}
      canReply={canComment}
      onActivate={() => onActivate(thread.id)}
      onResolve={
        canComment && onResolve !== undefined ? (entry, resolved) => void handleResolve(entry, resolved) : undefined
      }
      onDeleteThread={canDelete ? (entry) => void handleDelete(entry) : undefined}
      onDeleteReply={canDelete ? (entry, reply) => void handleDelete(entry, reply) : undefined}
      replyValue={replyDrafts[thread.id] ?? ""}
      onReplyValueChange={(value) => setReplyDrafts((current) => ({ ...current, [thread.id]: value }))}
      onSubmitReply={canComment && onReply !== undefined ? handleReply : undefined}
      actionError={actionErrors[thread.id] ?? null}
    />
  );

  const actions = hasResolved ? (
    <ToolbarButton
      label="Show resolved comments"
      icon="check"
      pressed={showResolved}
      tooltipAlign="end"
      onClick={() => setShowResolved(!showResolved)}
      className="@max-[681px]:h-11 @max-[681px]:min-w-11 @max-[681px]:px-3"
    />
  ) : undefined;

  return (
    <ArtifactPanel id={id} title="Comments" actions={actions} onClose={onClose} busy={status === "loading"}>
      <div ref={rootRef}>
        {draft !== null && onSubmitDraft !== undefined ? (
          <div className="mt-2 rounded-[10px] border border-line-strong bg-surface p-[11px_12px]" data-new-comment="">
            <CommentQuote text={draft.quotedText} flush />
            <CommentField
              mode="new"
              autoFocus={autoFocusDraft}
              republished={draft.republished === true}
              error={draft.error ?? null}
              onSubmit={handleSubmitDraft}
              onCancel={onCancelDraft}
              onTypedChange={onDraftTyped}
            />
          </div>
        ) : null}
        {status === "loading" ? (
          <div>
            <SkeletonCard />
            <SkeletonCard />
          </div>
        ) : null}
        {status === "error" ? (
          <div role="alert" className="grid justify-items-start gap-2 pt-2 text-[13px] text-fg-muted">
            <p>Could not load comments.</p>
            {onRetry === undefined ? null : (
              <Button size="sm" onClick={onRetry}>
                Retry
              </Button>
            )}
          </div>
        ) : null}
        {status !== "loading" && status !== "error" ? (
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
