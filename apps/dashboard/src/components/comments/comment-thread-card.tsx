import { useEffect, useId, useRef, useState } from "react";

import { UserAvatar } from "@/components/ui/avatar.tsx";
import { Button } from "@/components/ui/button.tsx";
import { IconAction } from "@/components/ui/icon.tsx";
import { DISMISS_LEVEL } from "@/components/ui/dismiss-stack.ts";
import { useDismissLayer } from "@/components/ui/use-dismiss-layer.ts";
import { nextResolvedState } from "@/comment-visibility.ts";
import type { CommentAuthor, CommentThread, ThreadReply } from "./comment-types.ts";

const when = (iso: string): string => {
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? new Date(parsed).toLocaleString() : "";
};

export const authorName = (author: CommentAuthor): string => author.name || author.id;

function Author({ author }: { author: CommentAuthor }) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <UserAvatar aria-hidden="true" image={author.image} />
      <span className="min-w-0 truncate text-[13px] font-medium">{author.name || author.id}</span>
    </span>
  );
}

export type CommentThreadNavigation = {
  index: number;
  total: number;
  onPrevious: () => void;
  onNext: () => void;
};

export type CommentThreadCardProps = {
  thread: CommentThread;
  canComment: boolean;
  sheet?: boolean;
  navigation?: CommentThreadNavigation;
  onMeasure?: (height: number) => void;
  onClose: () => void;
  onResolve?: (thread: CommentThread, resolved: boolean) => void;
  onReply?: (thread: CommentThread, body: string) => void;
  onDelete?: (thread: CommentThread, reply?: ThreadReply) => void;
  className?: string;
};

export function CommentThreadCard({
  thread,
  canComment,
  sheet = false,
  navigation,
  onMeasure,
  onClose,
  onResolve,
  onReply,
  onDelete,
  className,
}: CommentThreadCardProps) {
  const [reply, setReply] = useState("");
  const replyId = useId();
  const stale = thread.stale === true;
  const resolved = thread.resolvedAt !== null;
  useDismissLayer(true, onClose, DISMISS_LEVEL.panel);
  const rootRef = useRef<HTMLDivElement>(null);
  const report = useRef(onMeasure);
  report.current = onMeasure;
  useEffect(() => {
    const element = rootRef.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const publish = (height: number) => report.current?.(height);
    publish(element.offsetHeight);
    const observer = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1];
      publish(entry?.borderBoxSize?.[0]?.blockSize ?? element.offsetHeight);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const resolveAction =
    canComment && onResolve ? (
      <Button type="button" size="sm" onClick={() => onResolve(thread, nextResolvedState(thread))}>
        {nextResolvedState(thread) ? "Resolve" : "Reopen"}
      </Button>
    ) : null;
  const deleteAction =
    canComment && thread.canDelete && onDelete ? (
      <Button type="button" size="sm" variant="danger-ghost" onClick={() => onDelete(thread)}>
        Delete
      </Button>
    ) : null;
  const actions =
    resolveAction === null && deleteAction === null ? null : (
      <div className="comment-thread-actions">
        {resolveAction}
        {deleteAction}
      </div>
    );
  return (
    <div
      ref={rootRef}
      className={[sheet ? "comment-thread-dock comment-thread-dock-sheet" : "comment-thread-dock", className ?? ""]
        .filter(Boolean)
        .join(" ")}
      role="region"
      aria-label={navigation ? `Thread ${navigation.index + 1} of ${navigation.total}` : "Comment thread"}
    >
      <header className="comment-thread-dock-head">
        <h3 className="comment-thread-dock-title">
          {navigation ? `Thread ${navigation.index + 1} of ${navigation.total}` : "Comment thread"}
        </h3>
        <span className="flex items-center gap-1">
          {navigation ? (
            <>
              <IconAction
                icon="left"
                label="Previous thread"
                disabled={navigation.index === 0}
                onClick={() => navigation.onPrevious()}
              />
              <IconAction
                icon="right"
                label="Next thread"
                disabled={navigation.index === navigation.total - 1}
                onClick={() => navigation.onNext()}
              />
            </>
          ) : null}
          <IconAction icon="x" label="Close thread" onClick={onClose} />
        </span>
      </header>
      <div key={`${thread.id}-body`} className="comment-thread-dock-body">
        <div className="comment-thread-dock-meta">
          <Author author={thread.author} />
          <time dateTime={thread.createdAt} className="comment-thread-when">
            {when(thread.createdAt)}
          </time>
        </div>
        <blockquote className="comment-thread-quote">{thread.quotedText}</blockquote>
        {stale ? <p className="comment-thread-flag">{thread.staleLabel ?? "Text changed"}</p> : null}
        {resolved ? <p className="comment-thread-flag">Resolved</p> : null}
        <p className="comment-thread-body">{thread.body}</p>
        <ol className="comment-thread-replies">
          {thread.replies.map((entry) => (
            <li key={entry.id} className="comment-thread-reply">
              <Author author={entry.author} />
              <p className="comment-thread-body">{entry.body}</p>
              {canComment && entry.canDelete && onDelete ? (
                <IconAction
                  icon="trash"
                  label={`Delete reply by ${authorName(entry.author)}`}
                  onClick={() => onDelete(thread, entry)}
                />
              ) : null}
            </li>
          ))}
        </ol>
      </div>
      <footer key={`${thread.id}-footer`} className="comment-thread-dock-foot">
        {canComment && onReply && !resolved ? (
          <form
            className="comment-thread-reply-form"
            onSubmit={(event) => {
              event.preventDefault();
              if (!reply.trim()) return;
              onReply(thread, reply);
              setReply("");
            }}
          >
            <label className="sr-only" htmlFor={`${replyId}-reply`}>
              Reply to {authorName(thread.author)}
            </label>
            <textarea
              id={`${replyId}-reply`}
              data-reply-input=""
              rows={2}
              value={reply}
              data-comment-input={reply.trim() === "" ? "empty" : "typed"}
              onChange={(event) => setReply(event.target.value)}
              placeholder="Reply…"
              className="comment-thread-input"
            />
            <div className="comment-thread-actions">
              <Button type="submit" size="sm" disabled={!reply.trim()}>
                Reply
              </Button>
              {resolveAction}
              {deleteAction}
            </div>
          </form>
        ) : (
          actions
        )}
      </footer>
    </div>
  );
}
