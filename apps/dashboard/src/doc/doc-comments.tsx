import { forwardRef, useCallback, useEffect, useId, useImperativeHandle, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { Editor } from "@tiptap/react";

import { HintPopover } from "@/components/ui/hint.tsx";
import { ToolbarButton } from "@/components/ui/toolbar.tsx";

import type { DocState } from "@artiflow/domain/doc";
import { formatMentionToken, type DocCommentAnchor } from "@artiflow/domain/doc-comments";
import {
  assignComment,
  createComment,
  deleteComment,
  listCommentParticipants,
  markCommentRead,
  reactToComment,
  relinkComment,
  resolveComment,
  updateComment,
  type CommentAuthor,
  type CommentEntry,
  type CommentThread,
} from "../lib/comments-api.ts";
import { commentErrorMessage } from "@/components/comments/comment-errors.ts";
import { useArtifactComments } from "@/components/comments/use-artifact-comments.ts";
import {
  readCommentsVisible,
  writeCommentsVisible,
  browserCommentStorage,
} from "@/components/comments/comment-visibility.ts";
import {
  docAnchorAtSelection,
  docAnchorTargetLabel,
  docImageAssetOf,
  docImageRegionAnchor,
} from "./doc-comment-anchors.ts";
import { DocImageRegionPicker } from "./doc-image-region.tsx";
import { createDocCommentMarksPlugin, DOC_COMMENT_MARKS_KEY, type DocCommentMarkThread } from "./doc-comment-marks.ts";
import { DOC_TOAST_KEYS, type DocHintState, type DocHintTarget, type DocNotify } from "./doc-feedback.ts";

const REACTIONS = ["👍", "❤️", "😂", "🎉", "👀"];

const reactionEmojisOf = (reactions: readonly { emoji: string }[] | undefined): string[] => [
  ...REACTIONS,
  ...(reactions ?? []).map((entry) => entry.emoji).filter((emoji) => !REACTIONS.includes(emoji)),
];

export type DocCommentsProps = {
  artifactId: string;
  tabId: string;
  revisionId: string | null;
  canCreate: boolean;
  commentLocked: boolean;
  editor: Editor | null;
  state: DocState;
  documentSeq?: number;
  currentUserId: string | null;
  onNotice?: DocNotify;
  hint?: DocHintState | null;
  onHintRequest?: (target: DocHintTarget, message: string) => void;
  onHintDismiss?: () => void;
  layout?: "floating" | "inline";
  sidePanelOpen?: boolean;
  hideControl?: boolean;
  onStateChange?: (state: { visible: boolean; openCount: number; canWrite: boolean }) => void;
};

export type DocCommentsHandle = {
  toggleVisible: () => void;
  startDraft: () => void;
};

type Draft = {
  anchor: DocCommentAnchor;
  label: string;
  targetLabel: string;
};

const authorName = (author: CommentAuthor): string => author.name || author.id;

const mentionTokensOf = (participants: readonly CommentAuthor[]): CommentAuthor[] =>
  participants.filter((entry) => entry.id.length > 0);

export const DocComments = forwardRef<DocCommentsHandle, DocCommentsProps>(function DocComments(
  {
    artifactId,
    tabId,
    revisionId,
    canCreate,
    commentLocked,
    editor,
    state,
    documentSeq,
    currentUserId,
    onNotice,
    hint,
    onHintRequest,
    onHintDismiss,
    layout = "floating",
    sidePanelOpen = false,
    hideControl = false,
    onStateChange,
  },
  ref,
) {
  const storage = useMemo(() => browserCommentStorage(), []);
  const [visible, setVisible] = useState<boolean>(() => readCommentsVisible(storage, false));
  const [showResolved, setShowResolved] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [draftBody, setDraftBody] = useState("");
  const [draftAssignee, setDraftAssignee] = useState("");
  const [draftMentions, setDraftMentions] = useState<string[]>([]);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState<{ id: string; body: string } | null>(null);
  const [actionErrors, setActionErrors] = useState<Record<string, string | null>>({});
  const [actionStatus, setActionStatus] = useState<Record<string, string | null>>({});
  const [reactionDrafts, setReactionDrafts] = useState<Record<string, string>>({});
  const [regionPickerOpen, setRegionPickerOpen] = useState(false);
  const lastDocumentSeq = useRef<number | null>(null);
  const toggleButtonRef = useRef<HTMLButtonElement>(null);
  const panelCommentRef = useRef<HTMLButtonElement>(null);
  const panelCommentHintId = useId();
  const participantsQuery = useQuery({
    queryKey: ["artifact", artifactId, "comment-participants"],
    queryFn: () => listCommentParticipants(artifactId),
    enabled: visible,
  });
  const participants = useMemo<CommentAuthor[]>(
    () => (participantsQuery.data?.ok === true ? participantsQuery.data.value : []),
    [participantsQuery.data],
  );
  const { list, status, canComment, refetch } = useArtifactComments({
    artifactId,
    revisionId: revisionId ?? "v2-draft",
    tabId,
    commentLocked: commentLocked || !canCreate,
  });
  const canWrite = canCreate && !commentLocked && canComment;

  useEffect(() => {
    if (documentSeq === undefined) return;
    if (lastDocumentSeq.current === null) {
      lastDocumentSeq.current = documentSeq;
      return;
    }
    if (lastDocumentSeq.current === documentSeq) return;
    lastDocumentSeq.current = documentSeq;
    refetch();
  }, [documentSeq, refetch]);

  const threads = useMemo(
    () => list.comments.filter((thread) => showResolved || thread.resolvedAt === null),
    [list.comments, showResolved],
  );
  const threadsRef = useRef<readonly DocCommentMarkThread[]>(threads);
  threadsRef.current = threads;
  const openCount = list.comments.filter((thread) => thread.resolvedAt === null).length;

  useEffect(() => {
    if (editor === null || editor.isDestroyed) return;
    editor.registerPlugin(createDocCommentMarksPlugin(() => threadsRef.current, tabId));
    return () => {
      if (!editor.isDestroyed) editor.unregisterPlugin(DOC_COMMENT_MARKS_KEY);
    };
  }, [editor, tabId]);

  useEffect(() => {
    if (editor === null || editor.isDestroyed) return;
    editor.view.dispatch(editor.state.tr.setMeta(DOC_COMMENT_MARKS_KEY, true));
  }, [editor, threads]);

  useEffect(() => {
    if (draft === null || !visible) return;
    const textarea = document.getElementById("doc-comment-draft");
    textarea?.focus();
  }, [draft, visible]);

  useEffect(() => {
    if (!visible) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      if (regionPickerOpen) {
        setRegionPickerOpen(false);
        return;
      }
      if (draft !== null) {
        setDraft(null);
        return;
      }
      setVisible(false);
      writeCommentsVisible(storage, false);
      window.requestAnimationFrame(() => {
        if (toggleButtonRef.current !== null) toggleButtonRef.current.focus();
        else if (editor !== null && !editor.isDestroyed) editor.view.focus();
      });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [visible, draft, regionPickerOpen, editor, storage]);

  const toggleVisible = () => {
    const next = !visible;
    setVisible(next);
    writeCommentsVisible(storage, next);
  };

  const runMutation = useCallback(
    async (threadId: string, action: () => Promise<{ ok: true; value: unknown } | { ok: false; code: string }>) => {
      setActionErrors((current) => ({ ...current, [threadId]: null }));
      setActionStatus((current) => ({ ...current, [threadId]: null }));
      const result = await action();
      if (!result.ok) {
        setActionErrors((current) => ({
          ...current,
          [threadId]: commentErrorMessage(result.code),
        }));
        return false;
      }
      await refetch();
      return true;
    },
    [refetch],
  );

  const startDraft = (source: "header" | "panel" = "header") => {
    const context = docAnchorAtSelection({ editor, state, tabId });
    if (context === null) {
      onHintRequest?.(source === "panel" ? "comment-panel" : "comment-header", "Select something to comment on.");
      return;
    }
    setVisible(true);
    writeCommentsVisible(storage, true);
    setDraft(context);
    setDraftBody("");
    setDraftAssignee("");
    setDraftMentions([]);
    setDraftError(null);
    setRegionPickerOpen(false);
    setActiveId(null);
  };

  useImperativeHandle(ref, () => ({
    toggleVisible,
    startDraft: () => {
      if (canWrite) startDraft("header");
    },
  }));

  useEffect(() => {
    onStateChange?.({ visible, openCount, canWrite });
  }, [visible, openCount, canWrite, onStateChange]);

  const pickImageRegion = (region: NonNullable<DocCommentAnchor["region"]>): void => {
    if (draft === null || draft.anchor.targetKind !== "image") return;
    const context = docImageRegionAnchor({
      state,
      tabId,
      nodeId: draft.anchor.nodeId,
      region,
    });
    if (context === null) {
      setDraftError("The image region could not be placed on the current image.");
      return;
    }
    setDraft(context);
    setRegionPickerOpen(false);
  };

  const submitDraft = async () => {
    if (draft === null || draftBody.trim() === "" || submitting) return;
    setSubmitting(true);
    setDraftError(null);
    const result = await createComment(artifactId, {
      anchor: draft.anchor,
      body: draftBody,
      tabId,
      mentionIds: draftMentions,
      ...(draftAssignee === "" ? {} : { assigneeId: draftAssignee }),
    });
    if (!result.ok) {
      setDraftError(commentErrorMessage(result.code));
      setSubmitting(false);
      return;
    }
    await refetch();
    setDraft(null);
    setDraftBody("");
    setDraftAssignee("");
    setDraftMentions([]);
    setRegionPickerOpen(false);
    setActiveId(result.value);
    setSubmitting(false);
  };

  const insertMention = (userId: string) => {
    if (userId === "") return;
    const user = participants.find((entry) => entry.id === userId);
    const token = user === undefined ? `@[${userId}](mention:${userId})` : formatMentionToken(user.name, user.id);
    setDraftBody((current) => (current.trim() === "" ? `${token} ` : `${current} ${token} `));
    setDraftMentions((current) => (current.includes(userId) ? current : [...current, userId]));
    const textarea = document.getElementById("doc-comment-draft");
    textarea?.focus();
  };

  const submitReply = async (thread: CommentThread) => {
    const body = (replyDrafts[thread.id] ?? "").trim();
    if (body === "") return;
    const ok = await runMutation(thread.id, () => createComment(artifactId, { body, parentId: thread.id }));
    if (ok)
      setReplyDrafts((current) => {
        const next = { ...current };
        delete next[thread.id];
        return next;
      });
  };

  const relinkThread = async (thread: CommentThread) => {
    const context = docAnchorAtSelection({ editor, state, tabId });
    if (context === null) {
      setActionErrors((current) => ({
        ...current,
        [thread.id]: "Place the cursor on the new target before relinking.",
      }));
      return;
    }
    const ok = await runMutation(thread.id, () => relinkComment(artifactId, thread.id, context.anchor));
    if (ok) {
      setActionStatus((current) => ({ ...current, [thread.id]: "Comment relinked to the new target." }));
    }
  };

  const copyThreadLink = async (threadId: string) => {
    const url = `${window.location.origin}${window.location.pathname}#comment-${threadId}`;
    try {
      await navigator.clipboard?.writeText(url);
      onNotice?.("Comment link copied.", { tone: "success", key: DOC_TOAST_KEYS.copy });
    } catch {
      onNotice?.("Could not copy the comment link.", { tone: "error", key: DOC_TOAST_KEYS.copy });
    }
  };

  const renderEntry = (thread: CommentThread, entry: CommentEntry, isReply: boolean) => {
    const mine = currentUserId !== null && entry.authorId === currentUserId;
    const isEditing = editing !== null && editing.id === entry.id;
    return (
      <div key={entry.id} className="mt-2 text-[13px]">
        <div className="flex items-center gap-2">
          <span className="font-semibold">{authorName(entry.author)}</span>
          <time dateTime={entry.createdAt} className="text-[11px] text-fg-muted">
            {new Date(entry.createdAt).toLocaleString()}
          </time>
          {entry.editedAt ? <span className="text-[11px] text-fg-muted">Edited</span> : null}
          <span className="flex-1" />
          {mine && canWrite ? (
            <button
              type="button"
              className="text-[11px] underline"
              onClick={() => setEditing({ id: entry.id, body: entry.body })}
            >
              Edit
            </button>
          ) : null}
          {entry.canDelete && canWrite ? (
            <button
              type="button"
              className="text-[11px] text-danger-text underline"
              aria-label={isReply ? "Delete reply" : "Delete comment"}
              onClick={() => void runMutation(thread.id, () => deleteComment(artifactId, entry.id))}
            >
              Delete
            </button>
          ) : null}
        </div>
        {isEditing && editing !== null ? (
          <div className="mt-1 flex flex-col gap-1">
            <textarea
              aria-label="Edit comment"
              className="w-full rounded border border-line bg-bg p-1 text-[13px]"
              rows={2}
              value={editing.body}
              onChange={(event) => setEditing({ id: entry.id, body: event.target.value })}
            />
            <div className="flex gap-1">
              <button
                type="button"
                className="rounded bg-accent px-2 py-0.5 text-[11px] text-white"
                onClick={() => {
                  const nextBody = editing.body;
                  void runMutation(thread.id, () => updateComment(artifactId, entry.id, nextBody)).then((ok) => {
                    if (ok) setEditing(null);
                  });
                }}
              >
                Save
              </button>
              <button
                type="button"
                className="rounded border border-line px-2 py-0.5 text-[11px]"
                onClick={() => setEditing(null)}
              >
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <p className="mt-1 whitespace-pre-wrap [overflow-wrap:anywhere]">{entry.body}</p>
        )}
        {!isReply && entry.mentions !== undefined && entry.mentions.length > 0 ? (
          <p className="mt-1 text-[11px] text-fg-muted">
            Mentions: {entry.mentions.map((author) => authorName(author)).join(", ")}
          </p>
        ) : null}
      </div>
    );
  };

  const hintFor = (target: DocHintTarget) =>
    hint?.target === target ? { message: hint.message, onDismiss: onHintDismiss ?? (() => {}) } : undefined;
  const headerHint = hintFor("comment-header");
  const panelHint = hintFor("comment-panel");

  return (
    <>
      {hideControl ? null : layout === "inline" ? (
        <div role="group" aria-label="Comments" className="doc-header-controls flex items-center gap-0.5">
          <ToolbarButton
            ref={toggleButtonRef}
            label={visible ? "Hide comments" : "Show comments"}
            icon="chat"
            size="sm"
            text={openCount > 0 ? String(openCount) : undefined}
            pressed={visible}
            aria-controls="doc-comments-panel"
            aria-expanded={visible}
            onClick={toggleVisible}
          />
          {canWrite ? (
            <ToolbarButton
              label="New comment"
              icon="plus"
              size="sm"
              hint={headerHint}
              onClick={() => startDraft("header")}
            />
          ) : null}
        </div>
      ) : (
        <div
          role="group"
          aria-label="Comments"
          className="fixed right-3 top-3 z-40 flex items-center gap-1 rounded-lg border border-line bg-bg/95 px-2 py-1 text-[12px] shadow"
        >
          <span className="font-medium">{openCount} open</span>
          <button
            ref={toggleButtonRef}
            type="button"
            className="rounded px-1.5 py-0.5 underline"
            onClick={toggleVisible}
          >
            {visible ? "Hide comments" : "Show comments"}
          </button>
          <button
            ref={panelCommentRef}
            type="button"
            className={`rounded px-1.5 py-0.5 underline${panelHint === undefined ? "" : " bg-surface-3"}`}
            disabled={!canWrite}
            aria-describedby={panelHint === undefined ? undefined : panelCommentHintId}
            data-hint-open={panelHint === undefined ? undefined : "true"}
            onClick={() => startDraft("panel")}
          >
            New comment
          </button>
          {panelHint === undefined ? null : (
            <HintPopover hint={panelHint} anchorRef={panelCommentRef} contentId={panelCommentHintId} />
          )}
        </div>
      )}
      {visible ? (
        <aside
          id="doc-comments-panel"
          aria-label="Comments panel"
          data-doc-comments=""
          className={`doc-comments-panel fixed top-14 bottom-3 z-30 flex w-[320px] flex-col gap-2 overflow-y-auto rounded-lg border border-line bg-bg p-2 text-fg shadow${sidePanelOpen ? " is-beside-side-panel" : ""}`}
        >
          <div className="flex items-center gap-2">
            <h2 className="m-0 text-[14px] font-semibold">Comments</h2>
            <span className="flex-1" />
            <label className="flex items-center gap-1 text-[11px]">
              <input
                type="checkbox"
                checked={showResolved}
                onChange={(event) => setShowResolved(event.target.checked)}
              />
              Show resolved comments
            </label>
          </div>
          {!canWrite ? (
            <p className="text-[12px] text-fg-muted">Read-only comments</p>
          ) : (
            <>
              <button
                ref={panelCommentRef}
                type="button"
                className={`w-fit rounded border border-line px-2 py-1 text-[12px]${panelHint === undefined ? "" : " bg-surface-3"}`}
                aria-describedby={panelHint === undefined ? undefined : panelCommentHintId}
                data-hint-open={panelHint === undefined ? undefined : "true"}
                onClick={() => startDraft("panel")}
              >
                Comment on current selection
              </button>
              {panelHint === undefined ? null : (
                <HintPopover hint={panelHint} anchorRef={panelCommentRef} contentId={panelCommentHintId} />
              )}
            </>
          )}
          {draft !== null ? (
            <form
              className="rounded border border-line-strong p-2"
              aria-label="New comment"
              onSubmit={(event) => {
                event.preventDefault();
                void submitDraft();
              }}
            >
              <h3 className="m-0 text-[13px] font-semibold">New comment</h3>
              <p className="mt-1 text-[11px] text-fg-muted">{draft.targetLabel}</p>
              <blockquote className="mt-1 border-l-2 border-line pl-2 text-[12px] text-fg-muted">
                {draft.anchor.quotedText || "(no text)"}
              </blockquote>
              {draft.anchor.targetKind === "image" ? (
                <div className="mt-1 flex flex-col gap-1">
                  {draft.anchor.region === undefined ? null : (
                    <p className="m-0 text-[11px] text-fg-muted">
                      Region {Math.round(draft.anchor.region.x * 100)}%, {Math.round(draft.anchor.region.y * 100)}% ·{" "}
                      {Math.round(draft.anchor.region.width * 100)}% × {Math.round(draft.anchor.region.height * 100)}%
                    </p>
                  )}
                  <button
                    type="button"
                    className="self-start rounded border border-line px-2 py-0.5 text-[11px]"
                    onClick={() => setRegionPickerOpen(true)}
                  >
                    {draft.anchor.region === undefined ? "Pick image region" : "Change image region"}
                  </button>
                  {regionPickerOpen ? (
                    <DocImageRegionPicker
                      imageSrc={(() => {
                        const asset = docImageAssetOf(state, draft.anchor.nodeId);
                        return asset === null || asset.sha256 === ""
                          ? null
                          : `/artifact/${encodeURIComponent(artifactId)}/asset/${asset.sha256}`;
                      })()}
                      initialRegion={draft.anchor.region}
                      onPick={pickImageRegion}
                      onCancel={() => setRegionPickerOpen(false)}
                    />
                  ) : null}
                </div>
              ) : null}
              <textarea
                id="doc-comment-draft"
                aria-label="New comment"
                placeholder="Write a comment…"
                className="mt-1 w-full rounded border border-line bg-bg p-1 text-[13px]"
                rows={3}
                value={draftBody}
                onChange={(event) => setDraftBody(event.target.value)}
              />
              <div className="mt-1 flex flex-wrap gap-1">
                <select
                  aria-label="Mention someone"
                  className="rounded border border-line bg-bg px-1 text-[11px]"
                  value=""
                  onChange={(event) => insertMention(event.target.value)}
                >
                  <option value="">Mention…</option>
                  {participants.map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {authorName(entry)}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Assign thread"
                  className="rounded border border-line bg-bg px-1 text-[11px]"
                  value={draftAssignee}
                  onChange={(event) => setDraftAssignee(event.target.value)}
                >
                  <option value="">Unassigned</option>
                  {participants.map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {authorName(entry)}
                    </option>
                  ))}
                </select>
              </div>
              {draftError ? (
                <p role="alert" className="mt-1 text-[12px] text-danger-text">
                  {draftError}
                </p>
              ) : null}
              <div className="mt-1 flex gap-1">
                <button
                  type="submit"
                  className="rounded bg-accent px-2 py-1 text-[12px] text-white disabled:opacity-50"
                  disabled={submitting || draftBody.trim() === ""}
                >
                  Comment
                </button>
                <button
                  type="button"
                  className="rounded border border-line px-2 py-1 text-[12px]"
                  onClick={() => setDraft(null)}
                >
                  Cancel
                </button>
              </div>
            </form>
          ) : null}
          {status === "loading" ? <p className="text-[12px] text-fg-muted">Loading comments…</p> : null}
          {status === "error" ? (
            <p role="alert" className="text-[12px] text-danger-text">
              Could not load comments.
            </p>
          ) : null}
          {status === "empty" && draft === null ? (
            <>
              <p className="text-[12px] text-fg-muted">No open comments</p>
              <p className="text-[12px] text-fg-muted">Select text and choose Comment to start a thread.</p>
            </>
          ) : null}
          <div className="flex flex-col gap-1">
            {threads.map((thread) => (
              <button
                key={`marker-${thread.id}`}
                type="button"
                aria-label={`Open thread by ${authorName(thread.author)}`}
                aria-expanded={activeId === thread.id}
                className="comment-thread-pill w-full justify-start rounded border border-line px-2 py-1 text-left text-[12px]"
                onClick={() => {
                  setActiveId(thread.id);
                  const node = document.querySelector<HTMLElement>(
                    `.doc-editor-content [data-node-id="${thread.anchor.kind === "doc" ? thread.anchor.nodeId : ""}"]`,
                  );
                  node?.scrollIntoView?.({ block: "center" });
                }}
              >
                <span className="font-medium">{authorName(thread.author)}</span>
                <span className="ml-1 text-fg-muted">
                  {thread.anchor.kind === "doc" ? docAnchorTargetLabel(thread.anchor) : thread.anchor.kind}
                  {thread.replies.length > 0 ? ` · ${thread.replies.length} replies` : ""}
                  {thread.resolvedAt !== null ? " · resolved" : ""}
                  {thread.unread === true && currentUserId !== thread.author.id ? " · unread" : ""}
                </span>
              </button>
            ))}
          </div>
          <div className="flex flex-col gap-2">
            {threads
              .filter((thread) => activeId === null || thread.id === activeId)
              .map((thread) => (
                <article
                  key={thread.id}
                  role="region"
                  aria-label="Comment thread"
                  className="rounded border border-line p-2"
                >
                  <header className="flex items-center gap-2">
                    <strong className="text-[13px]">{authorName(thread.author)}</strong>
                    <time dateTime={thread.createdAt} className="text-[11px] text-fg-muted">
                      {new Date(thread.createdAt).toLocaleString()}
                    </time>
                    <span className="flex-1" />
                    {thread.resolvedAt !== null ? <span className="text-[11px] text-fg-muted">Resolved</span> : null}
                  </header>
                  <blockquote className="mt-1 border-l-2 border-line pl-2 text-[12px] text-fg-muted">
                    {thread.quotedText || "(no text)"}
                  </blockquote>
                  {thread.orphaned === true ? (
                    <p className="mt-1 text-[12px] text-danger-text">Target lost. The quote and thread are kept.</p>
                  ) : null}
                  {thread.assignee !== undefined && thread.assignee !== null ? (
                    <p className="mt-1 text-[11px] text-fg-muted">Assigned to {authorName(thread.assignee)}</p>
                  ) : null}
                  {thread.unread === true && currentUserId !== thread.author.id && canWrite ? (
                    <button
                      type="button"
                      className="mt-1 text-[11px] underline"
                      onClick={() => void runMutation(thread.id, () => markCommentRead(artifactId, thread.id))}
                    >
                      Mark as read
                    </button>
                  ) : null}
                  {renderEntry(thread, thread, false)}
                  {thread.replies.length > 0 ? (
                    <ol className="m-0 list-none p-0 pl-2">
                      {thread.replies.map((reply) => (
                        <li key={reply.id}>{renderEntry(thread, reply, true)}</li>
                      ))}
                    </ol>
                  ) : null}
                  <div className="mt-1 flex flex-wrap gap-1">
                    {reactionEmojisOf(thread.reactions).map((emoji) => {
                      const summary = thread.reactions?.find((entry) => entry.emoji === emoji);
                      return (
                        <button
                          key={emoji}
                          type="button"
                          aria-label={`React with ${emoji}`}
                          aria-pressed={summary?.reacted === true}
                          disabled={!canWrite}
                          className="rounded border border-line px-1 text-[12px]"
                          onClick={() =>
                            void runMutation(thread.id, () => reactToComment(artifactId, thread.id, emoji))
                          }
                        >
                          {emoji}
                          {summary === undefined ? "" : ` ${summary.count}`}
                        </button>
                      );
                    })}
                    <button
                      type="button"
                      className="text-[11px] underline"
                      onClick={() => void copyThreadLink(thread.id)}
                    >
                      Copy link
                    </button>
                  </div>
                  {canWrite ? (
                    <form
                      aria-label="Add reaction"
                      className="mt-1 flex gap-1"
                      onSubmit={(event) => {
                        event.preventDefault();
                        const emoji = (reactionDrafts[thread.id] ?? "").trim();
                        if (emoji === "") return;
                        void runMutation(thread.id, () => reactToComment(artifactId, thread.id, emoji)).then((ok) => {
                          if (ok)
                            setReactionDrafts((current) => {
                              const next = { ...current };
                              delete next[thread.id];
                              return next;
                            });
                        });
                      }}
                    >
                      <input
                        aria-label="Custom emoji"
                        placeholder="Emoji"
                        className="w-20 rounded border border-line bg-bg px-1 text-[12px]"
                        value={reactionDrafts[thread.id] ?? ""}
                        onChange={(event) =>
                          setReactionDrafts((current) => ({ ...current, [thread.id]: event.target.value }))
                        }
                      />
                      <button type="submit" className="rounded border border-line px-2 text-[11px]">
                        Add reaction
                      </button>
                    </form>
                  ) : null}
                  <div className="mt-1 flex flex-wrap gap-1">
                    {canWrite ? (
                      <>
                        <button
                          type="button"
                          className="rounded border border-line px-2 py-0.5 text-[11px]"
                          onClick={() =>
                            void runMutation(thread.id, () =>
                              resolveComment(artifactId, thread.id, thread.resolvedAt === null),
                            )
                          }
                        >
                          {thread.resolvedAt === null ? "Resolve" : "Reopen"}
                        </button>
                        {thread.orphaned === true ? (
                          <button
                            type="button"
                            className="rounded border border-line px-2 py-0.5 text-[11px]"
                            onClick={() => void relinkThread(thread)}
                          >
                            Relink to selection
                          </button>
                        ) : null}
                      </>
                    ) : null}
                    {canWrite ? (
                      <select
                        aria-label="Assign thread"
                        className="rounded border border-line bg-bg px-1 text-[11px]"
                        value={thread.assignee?.id ?? ""}
                        onChange={(event) =>
                          void runMutation(thread.id, () =>
                            assignComment(artifactId, thread.id, event.target.value === "" ? null : event.target.value),
                          )
                        }
                      >
                        <option value="">Unassigned</option>
                        {mentionTokensOf(participants).map((entry) => (
                          <option key={entry.id} value={entry.id}>
                            {authorName(entry)}
                          </option>
                        ))}
                      </select>
                    ) : null}
                  </div>
                  {actionErrors[thread.id] ? (
                    <p role="alert" className="mt-1 text-[12px] text-danger-text">
                      {actionErrors[thread.id]}
                    </p>
                  ) : null}
                  {actionStatus[thread.id] ? (
                    <p role="status" className="mt-1 text-[12px] text-fg-muted">
                      {actionStatus[thread.id]}
                    </p>
                  ) : null}
                  {canWrite && thread.resolvedAt === null ? (
                    <form
                      className="mt-2 flex flex-col gap-1"
                      aria-label={`Reply to ${authorName(thread.author)}`}
                      onSubmit={(event) => {
                        event.preventDefault();
                        void submitReply(thread);
                      }}
                    >
                      <textarea
                        aria-label={`Reply to ${authorName(thread.author)}`}
                        placeholder="Reply or @mention"
                        className="w-full rounded border border-line bg-bg p-1 text-[13px]"
                        rows={2}
                        value={replyDrafts[thread.id] ?? ""}
                        onChange={(event) =>
                          setReplyDrafts((current) => ({ ...current, [thread.id]: event.target.value }))
                        }
                      />
                      <button
                        type="submit"
                        className="self-start rounded bg-accent px-2 py-1 text-[12px] text-white disabled:opacity-50"
                        disabled={(replyDrafts[thread.id] ?? "").trim() === ""}
                      >
                        Reply
                      </button>
                    </form>
                  ) : null}
                </article>
              ))}
          </div>
        </aside>
      ) : null}
    </>
  );
});
