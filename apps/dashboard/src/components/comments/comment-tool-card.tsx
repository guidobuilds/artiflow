import { useRef, useState, type RefObject } from "react";

import { UserAvatar } from "@/components/ui/avatar.tsx";
import { Button } from "@/components/ui/button.tsx";
import { DISMISS_LEVEL } from "@/components/ui/dismiss-stack.ts";
import { DropdownMenu, DropdownMenuItem } from "@/components/ui/dropdown-menu.tsx";
import { ToolbarButton } from "@/components/ui/toolbar.tsx";
import { FloatingDismissLevel } from "@/components/ui/use-dismiss-layer.ts";
import { cn } from "@/lib/utils.ts";
import { CommentBody } from "./comment-body.tsx";
import { CommentConfirm } from "./comment-confirm.tsx";
import { CommentField } from "./comment-field.tsx";
import { AssignSelect } from "./comment-people-select.tsx";
import { CommentQuote } from "./comment-quote.tsx";
import { CommentReactions } from "./comment-reactions.tsx";
import { deleteQuestion, type CommentThreadTools } from "./comment-thread-tools.ts";
import { commentFullTime, commentTimeLabel } from "./comment-time.ts";
import type { CommentAuthor, ThreadReply } from "./comment-types.ts";
import type { CommentCardProps } from "./comment-card.tsx";

const HEAD_BUTTON = "@max-[681px]:h-11 @max-[681px]:min-w-11 @max-[681px]:px-3";
const MUTED = "flex-none text-[13px] whitespace-nowrap text-fg-muted";

const nameOf = (author: CommentAuthor, viewerId: string | null | undefined): string =>
  viewerId !== undefined && viewerId !== null && author.id === viewerId ? "You" : author.name || author.id;

type Entry = Pick<ThreadReply, "id" | "author" | "body" | "createdAt" | "canDelete" | "editedAt">;

function EntryMenu({
  name,
  triggerRef,
  onEdit,
  onCopyLink,
  onDelete,
}: {
  name: string;
  triggerRef: RefObject<HTMLButtonElement | null>;
  onEdit?: () => void;
  onCopyLink?: () => void;
  onDelete?: () => void;
}) {
  const leaving = useRef(false);
  if (onEdit === undefined && onCopyLink === undefined && onDelete === undefined) return null;
  const leave = (action: () => void) => () => {
    leaving.current = true;
    action();
  };
  return (
    <FloatingDismissLevel.Provider value={DISMISS_LEVEL.commentMenu}>
      <DropdownMenu
        label={`Actions for ${name}`}
        align="end"
        className="z-[55]"
        onOpenChange={(open) => {
          if (open) leaving.current = false;
        }}
        shouldReturnFocus={() => !leaving.current}
        trigger={
          <ToolbarButton
            ref={triggerRef}
            label={`More actions for ${name}`}
            tooltip="More actions"
            icon="more"
            size="sm"
            tooltipAlign="end"
            className={HEAD_BUTTON}
          />
        }
      >
        {onEdit === undefined ? null : (
          <DropdownMenuItem icon="pencil" onSelect={leave(onEdit)}>
            Edit
          </DropdownMenuItem>
        )}
        {onCopyLink === undefined ? null : (
          <DropdownMenuItem icon="copy" onSelect={onCopyLink}>
            Copy link
          </DropdownMenuItem>
        )}
        {onDelete === undefined ? null : (
          <DropdownMenuItem icon="trash" danger onSelect={leave(onDelete)}>
            Delete
          </DropdownMenuItem>
        )}
      </DropdownMenu>
    </FloatingDismissLevel.Provider>
  );
}

export function CommentToolCard({
  thread,
  active,
  viewerId,
  onActivate,
  onResolve,
  onDeleteThread,
  onDeleteReply,
  replyValue = "",
  onReplyValueChange,
  onSubmitReply,
  onEditTyped,
  actionError = null,
  tools,
}: Omit<CommentCardProps, "canReply" | "showQuote"> & {
  tools: CommentThreadTools;
}) {
  const [editing, setEditing] = useState<{ id: string; body: string } | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [assigning, setAssigning] = useState<{ person: CommentAuthor | null } | null>(null);
  const [resolving, setResolving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const menus = useRef(new Map<string, RefObject<HTMLButtonElement | null>>());
  const menuRefOf = (id: string): RefObject<HTMLButtonElement | null> => {
    const known = menus.current.get(id);
    if (known !== undefined) return known;
    const created = { current: null };
    menus.current.set(id, created);
    return created;
  };
  const focusMenu = (id: string) => window.requestAnimationFrame(() => menuRefOf(id).current?.focus());
  const resolved = thread.resolvedAt !== null;
  const author = thread.author.name || thread.author.id;
  const write = tools.canWrite;

  const act = async (action: () => Promise<string | null>) => {
    setError(null);
    setError(await action());
  };
  const assign = async (person: CommentAuthor | null) => {
    setAssigning({ person });
    await act(() => tools.onAssign(thread, person));
    setAssigning(null);
  };
  const assigned = assigning === null ? (thread.assignee ?? null) : assigning.person;

  const head = (entry: Entry, isReply: boolean) => {
    const name = nameOf(entry.author, viewerId);
    const spoken = `${isReply ? "the reply" : "the comment"} by ${entry.author.name || entry.author.id}`;
    const mine = viewerId !== undefined && viewerId !== null && entry.author.id === viewerId;
    const time = (
      <time dateTime={entry.createdAt} title={commentFullTime(entry.createdAt)} className={MUTED}>
        {commentTimeLabel(entry.createdAt)}
      </time>
    );
    return (
      <div className="flex min-h-8 min-w-0 items-center gap-2">
        <UserAvatar
          aria-hidden="true"
          image={entry.author.image}
          name={entry.author.name || entry.author.id}
          className="size-7 ring-0"
        />
        <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
          {isReply ? (
            <span className="min-w-0 truncate text-[14px] font-bold">{name}</span>
          ) : (
            <button
              type="button"
              data-thread-open=""
              aria-expanded={active}
              aria-label={`Open thread by ${author}`}
              onClick={onActivate}
              className="min-w-0 cursor-pointer truncate border-0 bg-transparent p-0 text-left text-[14px] font-bold text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent @max-[681px]:min-h-11 @max-[681px]:min-w-11"
            >
              {name}
            </button>
          )}
          {time}
          {entry.editedAt ? <span className={MUTED}>Edited</span> : null}
          {!isReply && resolved ? <span className={MUTED}>Resolved</span> : null}
          {!isReply && thread.unread === true ? (
            <span className="flex-none text-[13px] font-medium text-accent-text">Unread</span>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center">
          {!isReply && write && onResolve !== undefined ? (
            <ToolbarButton
              label={`${resolved ? "Reopen" : "Resolve"} thread by ${author}`}
              tooltip={resolved ? "Reopen" : "Resolve"}
              icon={resolved ? "undo" : "check"}
              size="sm"
              tooltipAlign="end"
              aria-busy={resolving ? true : undefined}
              disabledReason={resolving ? "One moment" : undefined}
              onClick={() => {
                setError(null);
                setResolving(true);
                void Promise.resolve(onResolve(thread, !resolved)).finally(() => setResolving(false));
              }}
              className={HEAD_BUTTON}
            />
          ) : null}
          {write ? (
            <EntryMenu
              name={spoken}
              triggerRef={menuRefOf(entry.id)}
              onEdit={mine ? () => setEditing({ id: entry.id, body: entry.body }) : undefined}
              onCopyLink={isReply ? undefined : () => tools.onCopyLink(thread)}
              onDelete={entry.canDelete ? () => setDeleting(entry.id) : undefined}
            />
          ) : null}
        </div>
      </div>
    );
  };

  const content = (entry: Entry, reply?: ThreadReply) => {
    if (deleting === entry.id)
      return (
        <CommentConfirm
          className="mt-2"
          text={deleteQuestion(reply === undefined ? thread.replies.length : null)}
          keepLabel="Keep it"
          confirmLabel="Delete"
          onKeep={() => {
            setDeleting(null);
            focusMenu(entry.id);
          }}
          onConfirm={() => {
            setDeleting(null);
            if (reply === undefined) onDeleteThread?.(thread);
            else {
              onDeleteReply?.(thread, reply);
              focusMenu(thread.id);
            }
          }}
        />
      );
    if (editing !== null && editing.id === entry.id)
      return (
        <CommentField
          mode="edit"
          autoFocus
          people={tools.people}
          label={`Edit ${reply === undefined ? "comment" : "reply"}`}
          value={editing.body}
          onChange={(body) => setEditing({ id: entry.id, body })}
          onTypedChange={onEditTyped}
          onCancel={() => {
            setEditing(null);
            focusMenu(entry.id);
          }}
          onSubmit={async (body) => {
            const failure = await tools.onEdit(entry.id, body);
            if (failure === null) {
              setEditing(null);
              focusMenu(entry.id);
            }
            return failure;
          }}
        />
      );
    return <CommentBody body={entry.body} />;
  };

  const target = tools.targetName(thread);
  const confirmingThread = deleting === thread.id;
  const shownError = error ?? actionError;
  return (
    <article
      aria-label={`Thread by ${author}`}
      data-comment-card-id={thread.id}
      data-active={active ? "true" : undefined}
      className={cn(
        "mt-2 rounded-[10px] border p-[11px_12px] transition-colors",
        active ? "border-line-strong bg-surface" : "border-line bg-transparent",
      )}
      onClick={(event) => {
        if (event.target instanceof Element && event.currentTarget.contains(event.target)) {
          if (event.target.closest("button, textarea, input, a, [role=combobox], [role=alertdialog]") === null)
            onActivate();
        }
      }}
    >
      {head(thread, false)}
      {confirmingThread ? null : (
        <CommentQuote
          text={thread.quotedText.trim() === "" ? target : thread.quotedText}
          {...(thread.removed === true ? {} : { onSelect: () => tools.onQuote(thread) })}
        />
      )}
      {thread.removed === true && !confirmingThread ? (
        <div className="mt-1.5 grid justify-items-start gap-2 text-[13px] text-fg-muted">
          <p className="m-0">The commented text was removed. The thread is kept.</p>
          {write ? (
            <Button
              size="sm"
              className="@max-[681px]:h-11"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => void act(() => tools.onAttach(thread))}
            >
              Attach to selection
            </Button>
          ) : null}
        </div>
      ) : null}
      {content(thread)}
      {confirmingThread ? null : (
        <>
          <CommentReactions
            reactions={thread.reactions ?? []}
            author={author}
            {...(write ? { onReact: (emoji: string) => void act(() => tools.onReact(thread, emoji)) } : {})}
          />
          {write && !resolved ? (
            <div className="mt-2 flex">
              <AssignSelect
                people={tools.people}
                label={`Assign thread by ${author}`}
                value={assigned?.id ?? null}
                current={assigned}
                busy={assigning !== null}
                onChange={(person) => void assign(person)}
              />
            </div>
          ) : assigned === null ? null : (
            <p className="mt-2 mb-0 text-[13px] text-fg-muted">Assigned to {nameOf(assigned, viewerId)}</p>
          )}
          {thread.replies.length === 0 ? null : (
            <ol className="m-0 list-none p-0">
              {thread.replies.map((reply) => (
                <li key={reply.id} className="mt-3">
                  {head(reply, true)}
                  {content(reply, reply)}
                </li>
              ))}
            </ol>
          )}
        </>
      )}
      {shownError ? (
        <p role="alert" className="mt-1.5 text-[13px] text-danger-text">
          {shownError}
        </p>
      ) : null}
      {(active || replyValue !== "") && write && !resolved && !confirmingThread && onSubmitReply !== undefined ? (
        <CommentField
          mode="reply"
          people={tools.people}
          label={`Reply to ${author}`}
          value={replyValue}
          onChange={onReplyValueChange}
          onSubmit={(body) => onSubmitReply(thread, body)}
        />
      ) : null}
    </article>
  );
}
