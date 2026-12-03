import { useId, useState } from "react";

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

export type CommentThreadCardProps = {
  thread: CommentThread;
  index: number;
  total: number;
  canComment: boolean;
  sheet?: boolean;
  onPrevious?: () => void;
  onNext?: () => void;
  onClose: () => void;
  onResolve?: (thread: CommentThread, resolved: boolean) => void;
  onReply?: (thread: CommentThread, body: string) => void;
  onDelete?: (thread: CommentThread, reply?: ThreadReply) => void;
  className?: string;
};

export function CommentThreadCard({
  thread,
  index,
  total,
  canComment,
  sheet = false,
  onPrevious,
  onNext,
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
  return (
    <div
      className={[sheet ? "comment-thread-dock comment-thread-dock-sheet" : "comment-thread-dock", className ?? ""]
        .filter(Boolean)
        .join(" ")}
      role="region"
      aria-label={`Thread ${index + 1} of ${total}`}
    >
      <header className="comment-thread-dock-head">
        <h3 className="comment-thread-dock-title">
          Thread {index + 1} of {total}
        </h3>
        <span className="flex items-center gap-1">
          <IconAction icon="left" label="Previous thread" disabled={index === 0} onClick={() => onPrevious?.()} />
          <IconAction icon="right" label="Next thread" disabled={index === total - 1} onClick={() => onNext?.()} />
          <IconAction icon="x" label="Close thread" onClick={onClose} />
        </span>
      </header>
      <div key={`${thread.id}-body`} className="comment-thread-dock-body">
        <div className="comment-thread-dock-meta">
          <Author author={thread.author} />
          <time dateTime={thread.createdAt} className="text-[11px] text-fg-subtle">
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
              {entry.canDelete && onDelete ? (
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
            <input
              id={`${replyId}-reply`}
              data-reply-input=""
              value={reply}
              data-comment-input={reply.trim() === "" ? "empty" : "typed"}
              onChange={(event) => setReply(event.target.value)}
              placeholder="Reply…"
              className="comment-thread-input"
            />
            <Button type="submit" size="sm" disabled={!reply.trim()}>
              Reply
            </Button>
          </form>
        ) : null}
        <div className="comment-thread-actions">
          {canComment && onResolve ? (
            <Button size="sm" onClick={() => onResolve(thread, nextResolvedState(thread))}>
              {nextResolvedState(thread) ? "Resolve" : "Reopen"}
            </Button>
          ) : null}
          {canComment && thread.canDelete && onDelete ? (
            <Button size="sm" variant="danger-ghost" onClick={() => onDelete(thread)}>
              Delete
            </Button>
          ) : null}
        </div>
      </footer>
    </div>
  );
}
