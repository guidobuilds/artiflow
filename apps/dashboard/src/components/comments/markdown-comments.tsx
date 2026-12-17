import { useCallback, useEffect, useRef, useState } from "react";

import {
  mapRenderedSelection,
  type CommentAnchor,
  renderedQuote,
  type RenderedCandidate,
  type SourceSpan,
} from "@artiflow/domain/comment-anchors";
import type { ManageResult } from "@/auth-client.ts";
import { useSessionUser } from "@/query/session.ts";
import { draftBlockedReason } from "@/comment-draft.ts";
import {
  createComment as createCommentRequest,
  deleteComment as deleteCommentRequest,
  resolveComment,
  type CommentEntry,
  type CommentThread,
} from "@/comments-api.ts";
import { commentThreadIsStale, type CommentBlockSpan } from "@/comment-anchor-ranges.ts";
import { commentErrorMessage } from "./comment-errors.ts";
import { CommentsPanel } from "./comments-panel.tsx";
import type { CommentThread as PanelThread, ThreadReply } from "./comment-types.ts";
import { useArtifactComments } from "./use-artifact-comments.ts";

export type CommentSelection = { text: string; span: SourceSpan; serial: number; top: number };

export type MarkdownCommentsProps = {
  artifactId: string;
  source: string;
  tabId: string;
  revisionId: string | null;
  saved: boolean;
  selection: CommentSelection | null;
  readOnly: boolean;
  commentLocked?: boolean;
  canCreate: boolean;
  showResolved: boolean;
  onShowResolvedChange: (next: boolean) => void;
  blocks?: readonly CommentBlockSpan[];
  anchorTops: Record<string, number>;
  markerStale: Record<string, boolean>;
  activeId: string | null;
  onActivate: (id: string | null) => void;
  onClose: () => void;
  onSelectionConsumed?: () => void;
};

type Draft = {
  id: number;
  source: string;
  anchor: CommentAnchor | null;
  quotedText: string;
  candidates: RenderedCandidate[];
  anchorTop: number;
};

const threadAuthor = (entry: CommentEntry) => entry.author;

const toReply = (entry: CommentEntry): ThreadReply => ({
  id: entry.id,
  author: threadAuthor(entry),
  body: entry.body,
  createdAt: entry.createdAt,
  canDelete: entry.canDelete,
});

const toPanelThread = (
  thread: CommentThread,
  source: string,
  blocks: readonly CommentBlockSpan[],
  staleLabel: string,
  markerStale: boolean | undefined,
): PanelThread => ({
  id: thread.id,
  author: threadAuthor(thread),
  quotedText: thread.quotedText,
  body: thread.body,
  createdAt: thread.createdAt,
  resolvedAt: thread.resolvedAt,
  canDelete: thread.canDelete,
  replies: thread.replies.map(toReply),
  stale: markerStale ?? commentThreadIsStale(source, blocks, thread.anchor, thread.quotedText),
  staleLabel,
});

export default function MarkdownComments({
  artifactId,
  source,
  tabId,
  revisionId,
  saved,
  selection,
  readOnly,
  commentLocked = readOnly,
  canCreate,
  showResolved,
  onShowResolvedChange,
  blocks = [],
  anchorTops,
  markerStale,
  activeId,
  onActivate,
  onClose,
  onSelectionConsumed,
}: MarkdownCommentsProps) {
  const {
    list,
    status,
    canComment,
    refetch: refresh,
  } = useArtifactComments({
    artifactId,
    revisionId,
    tabId,
    commentLocked,
  });
  const [draft, setDraft] = useState<Draft | null>(null);
  const viewerId = useSessionUser()?.id ?? null;
  const nextDraft = useRef(0);
  const announcedSelection = useRef<number | null>(null);
  const activateCallback = useRef(onActivate);
  activateCallback.current = onActivate;
  const consumeCallback = useRef(onSelectionConsumed);
  consumeCallback.current = onSelectionConsumed;
  const begin = useCallback(
    (text: string, span: SourceSpan, anchorTop: number) => {
      const mapped = mapRenderedSelection(source, text, span);
      setDraft({
        id: ++nextDraft.current,
        source,
        anchor: mapped.anchor,
        quotedText: mapped.quotedText,
        candidates: mapped.candidates,
        anchorTop,
      });
    },
    [source],
  );
  useEffect(() => {
    if (selection === null || !canCreate || !canComment) return;
    begin(selection.text, selection.span, selection.top);
    consumeCallback.current?.();
    if (announcedSelection.current !== selection.serial) {
      announcedSelection.current = selection.serial;
      activateCallback.current(null);
    }
  }, [selection, canCreate, canComment, begin]);
  useEffect(() => {
    if (!canCreate || list.canComment === false) setDraft(null);
  }, [canCreate, list.canComment]);
  const outdatedDraft = draft !== null && draft.source !== source;
  const quote = draft !== null && draft.anchor !== null ? renderedQuote(draft.quotedText) : null;
  const mutate = async (action: () => Promise<ManageResult<string>>): Promise<string | null> => {
    const result = await action();
    if (result.ok) {
      await refresh();
      return null;
    }
    const message = commentErrorMessage(result.code);
    await refresh();
    return message;
  };
  const threads = list.comments.map((thread) =>
    toPanelThread(thread, source, blocks, "Text changed", markerStale[thread.id]),
  );
  const blockedReason = draftBlockedReason(draft);
  const draftError = outdatedDraft
    ? "The document changed; select the text again."
    : blockedReason !== null
      ? blockedReason
      : null;
  const submitDraft = async (body: string): Promise<string | null> => {
    if (draft === null || revisionId === null) return null;
    if (blockedReason !== null) return blockedReason;
    if (!saved) return "Wait for the document to save before commenting.";
    const anchor = draft.anchor;
    if (anchor === null || quote === null || quote.length > 2000)
      return "The source changed. Select the text again; your comment is kept here.";
    const result = await createCommentRequest(artifactId, {
      anchor: { ...anchor, kind: "text-range", quotedText: quote },
      body,
      tabId,
      expectedRevisionId: revisionId,
    });
    if (!result.ok) {
      const message = commentErrorMessage(result.code);
      await refresh();
      return message;
    }
    await refresh();
    setDraft(null);
    onActivate(result.value);
    return null;
  };
  return (
    <CommentsPanel
      threads={threads}
      anchors={anchorTops}
      status={status}
      activeId={activeId}
      onActivate={onActivate}
      onResolve={(thread, resolved) => mutate(() => resolveComment(artifactId, thread.id, resolved))}
      onReply={(thread, body) => {
        if (!saved) return "Wait for the document to save before replying.";
        return mutate(() => createCommentRequest(artifactId, { body, parentId: thread.id }));
      }}
      onDelete={(thread, reply) => {
        const target = reply ?? thread;
        return mutate(() => deleteCommentRequest(artifactId, target.id));
      }}
      onRetry={() => {
        void refresh();
      }}
      canComment={canComment}
      showResolved={showResolved}
      onShowResolvedChange={onShowResolvedChange}
      draft={draft === null ? null : { quotedText: draft.quotedText, error: draftError }}
      onSubmitDraft={submitDraft}
      onCancelDraft={() => setDraft(null)}
      autoFocusDraft
      onClose={onClose}
      viewerId={viewerId}
    />
  );
}
