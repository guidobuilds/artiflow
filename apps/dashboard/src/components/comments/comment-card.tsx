import type { CommentAuthor, CommentThread, ThreadReply } from "./comment-types.ts";
import { commentFullTime, commentTimeLabel } from "./comment-time.ts";
import { CommentBody } from "./comment-body.tsx";
import { CommentToolCard } from "./comment-tool-card.tsx";
import type { CommentThreadTools } from "./comment-thread-tools.ts";
import { CommentField } from "./comment-field.tsx";
import { CommentQuote } from "./comment-quote.tsx";
import { nextResolvedState } from "@/components/comments/comment-visibility.ts";
import { UserAvatar } from "@/components/ui/avatar.tsx";
import { ToolbarButton } from "@/components/ui/toolbar.tsx";
import { cn } from "@/lib/utils.ts";

export const authorNameOf = (author: CommentAuthor, viewerId?: string | null): string => {
  if (viewerId !== undefined && viewerId !== null && author.id === viewerId) return "You";
  return author.name || author.id;
};

const HEAD_BUTTON = "@max-[681px]:h-11 @max-[681px]:min-w-11 @max-[681px]:px-3";

function AuthorAvatar({ author }: { author: CommentAuthor }) {
  return (
    <UserAvatar aria-hidden="true" image={author.image} name={author.name || author.id} className="size-7 ring-0" />
  );
}

export type CommentCardProps = {
  thread: CommentThread;
  active: boolean;
  viewerId?: string | null;
  showQuote?: boolean;
  canReply: boolean;
  onActivate: () => void;
  onResolve?: (thread: CommentThread, resolved: boolean) => void | Promise<void>;
  onDeleteThread?: (thread: CommentThread) => void;
  onDeleteReply?: (thread: CommentThread, reply: ThreadReply) => void;
  replyValue?: string;
  onReplyValueChange?: (value: string) => void;
  onSubmitReply?: (thread: CommentThread, body: string) => string | null | void | Promise<string | null | void>;
  actionError?: string | null;
  onEditTyped?: (typed: boolean) => void;
  tools?: CommentThreadTools;
};

export function CommentCard(props: CommentCardProps) {
  return props.tools === undefined ? (
    <PlainCommentCard {...props} />
  ) : (
    <CommentToolCard {...props} tools={props.tools} />
  );
}

function PlainCommentCard({
  thread,
  active,
  viewerId,
  showQuote = false,
  canReply,
  onActivate,
  onResolve,
  onDeleteThread,
  onDeleteReply,
  replyValue = "",
  onReplyValueChange,
  onSubmitReply,
  actionError = null,
}: CommentCardProps) {
  const resolved = thread.resolvedAt !== null;
  const fullTime = commentFullTime(thread.createdAt);
  const name = authorNameOf(thread.author, viewerId);
  const replyAllowed = active && canReply && !resolved && onSubmitReply !== undefined;
  return (
    <article
      data-comment-card-id={thread.id}
      data-active={active ? "true" : undefined}
      className={cn(
        "mt-2 rounded-[10px] border p-[11px_12px] transition-colors",
        active ? "border-line-strong bg-surface" : "border-line bg-transparent",
      )}
      onClick={(event) => {
        if (event.target instanceof Element && event.target.closest("button, textarea, input, a")) return;
        onActivate();
      }}
    >
      <div className="flex min-w-0 items-center gap-2">
        <AuthorAvatar author={thread.author} />
        <button
          type="button"
          onClick={onActivate}
          className="min-w-0 cursor-pointer truncate border-0 bg-transparent p-0 text-left text-[14px] font-bold text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          {name}
        </button>
        <time
          dateTime={thread.createdAt}
          title={fullTime}
          className="flex-none text-[13px] text-fg-muted whitespace-nowrap"
        >
          {commentTimeLabel(thread.createdAt)}
        </time>
        {resolved ? <span className="flex-none text-[13px] text-fg-muted">Resolved</span> : null}
        <span className="min-w-0 flex-1" aria-hidden="true" />
        {active && thread.canDelete && onDeleteThread ? (
          <ToolbarButton
            label="Delete this comment"
            icon="trash"
            size="sm"
            tone="danger"
            tooltipAlign="end"
            onClick={() => onDeleteThread(thread)}
            className={HEAD_BUTTON}
          />
        ) : null}
        {onResolve ? (
          <ToolbarButton
            label={resolved ? "Reopen this comment" : "Resolve this comment"}
            icon={resolved ? "undo" : "check"}
            size="sm"
            tooltipAlign="end"
            onClick={() => void onResolve(thread, nextResolvedState(thread))}
            className={HEAD_BUTTON}
          />
        ) : null}
      </div>
      {showQuote ? <CommentQuote text={thread.quotedText} /> : null}
      {showQuote && thread.stale ? (
        <p className="mt-1.5 text-[13px] text-fg-muted">{thread.staleLabel ?? "Text changed"}</p>
      ) : null}
      <CommentBody body={thread.body} />
      {thread.replies.length === 0 ? null : (
        <ol className="m-0 list-none p-0">
          {thread.replies.map((reply) => (
            <li key={reply.id} className="mt-3">
              <div className="flex min-w-0 items-center gap-2">
                <AuthorAvatar author={reply.author} />
                <span className="min-w-0 truncate text-[14px] font-bold">{authorNameOf(reply.author, viewerId)}</span>
                <time
                  dateTime={reply.createdAt}
                  title={commentFullTime(reply.createdAt)}
                  className="flex-none text-[13px] text-fg-muted whitespace-nowrap"
                >
                  {commentTimeLabel(reply.createdAt)}
                </time>
                <span className="min-w-0 flex-1" aria-hidden="true" />
                {active && reply.canDelete && onDeleteReply ? (
                  <ToolbarButton
                    label="Delete this reply"
                    icon="trash"
                    size="sm"
                    tone="danger"
                    tooltipAlign="end"
                    onClick={() => onDeleteReply(thread, reply)}
                    className={HEAD_BUTTON}
                  />
                ) : null}
              </div>
              <CommentBody body={reply.body} />
            </li>
          ))}
        </ol>
      )}
      {actionError ? (
        <p role="alert" className="mt-1.5 text-[13px] text-danger-text">
          {actionError}
        </p>
      ) : null}
      {replyAllowed ? (
        <CommentField
          mode="reply"
          value={replyValue}
          onChange={onReplyValueChange}
          onSubmit={(body) => onSubmitReply(thread, body)}
        />
      ) : null}
    </article>
  );
}
