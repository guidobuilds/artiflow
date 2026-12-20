import { manageRequest } from "./auth-client.ts";
import { anchorShapeIsValid, type AnyCommentAnchor, type TextRangeAnchor } from "@artiflow/domain/comment-anchors";
export type CommentAuthor = { id: string; name: string; image: string | null };
export type CommentReaction = { emoji: string; count: number; reacted: boolean };
export type CommentEntry = {
  id: string;
  authorId: string;
  author: CommentAuthor;
  anchor: AnyCommentAnchor | null;
  quotedText: string;
  body: string;
  resolvedAt: string | null;
  createdAt: string;
  canDelete: boolean;
  editedAt?: string | null;
  assignee?: CommentAuthor | null;
  mentions?: CommentAuthor[];
  reactions?: CommentReaction[];
  read?: boolean;
};
export type CommentThread = CommentEntry & {
  anchor: AnyCommentAnchor;
  replies: CommentEntry[];
  tabId: string | null;
  orphaned?: boolean;
  unread?: boolean;
};
export type CommentList = { canComment: boolean; comments: CommentThread[] };
export type TextRangeCommentAnchor = TextRangeAnchor;
export type TextRangeCommentThread = CommentThread & { anchor: TextRangeAnchor };
export type NewComment =
  | {
      anchor: AnyCommentAnchor;
      body: string;
      expectedRevisionId?: string;
      tabId?: string;
      mentionIds?: string[];
      assigneeId?: string | null;
    }
  | { body: string; parentId: string; mentionIds?: string[] };
const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const anchorOf = (value: unknown): AnyCommentAnchor | null =>
  anchorShapeIsValid(value) ? (value as AnyCommentAnchor) : null;
export const textRangeAnchorOf = (anchor: AnyCommentAnchor | null): TextRangeAnchor | null => {
  if (anchor === null) return null;
  if (anchor.kind === "text-range") return anchor;
  if (anchor.kind !== "block") return null;
  const candidate: {
    startLine?: unknown;
    startCol?: unknown;
    endLine?: unknown;
    endCol?: unknown;
    quotedText?: unknown;
  } = anchor;
  const { startLine, startCol, endLine, endCol } = candidate;
  if (
    ![startLine, startCol, endLine, endCol].every(
      (value) => typeof value === "number" && Number.isSafeInteger(value) && value >= 1,
    ) ||
    (endLine as number) < (startLine as number) ||
    typeof candidate.quotedText !== "string" ||
    candidate.quotedText === ""
  )
    return null;
  return {
    kind: "text-range",
    startLine: startLine as number,
    startCol: startCol as number,
    endLine: endLine as number,
    endCol: endCol as number,
    quotedText: candidate.quotedText,
  };
};
export const textRangeThreadsOf = (threads: readonly CommentThread[]): TextRangeCommentThread[] =>
  threads.flatMap((thread) => {
    const anchor = textRangeAnchorOf(thread.anchor);
    return anchor === null ? [] : [{ ...thread, anchor }];
  });
const quotedTextOf = (anchor: AnyCommentAnchor | null): string => {
  if (anchor !== null && anchor.kind === "doc-v2") return anchor.quotedText;
  return textRangeAnchorOf(anchor)?.quotedText ?? "";
};
const authorOf = (value: unknown): CommentAuthor | null =>
  record(value) &&
  typeof value.id === "string" &&
  typeof value.name === "string" &&
  (value.image === null || typeof value.image === "string")
    ? { id: value.id, name: value.name, image: value.image }
    : null;
const reactionsOf = (value: unknown): CommentReaction[] | null => {
  if (!Array.isArray(value)) return null;
  const parsed: CommentReaction[] = [];
  for (const entry of value) {
    if (
      !record(entry) ||
      typeof entry.emoji !== "string" ||
      typeof entry.count !== "number" ||
      !Number.isInteger(entry.count) ||
      entry.count < 1 ||
      typeof entry.reacted !== "boolean"
    )
      return null;
    parsed.push({ emoji: entry.emoji, count: entry.count, reacted: entry.reacted });
  }
  return parsed;
};
function entry(value: unknown): CommentEntry | null {
  if (
    !record(value) ||
    typeof value.id !== "string" ||
    typeof value.authorId !== "string" ||
    !record(value.author) ||
    typeof value.author.id !== "string" ||
    typeof value.author.name !== "string" ||
    (value.author.image !== null && typeof value.author.image !== "string")
  )
    return null;
  const anchor = anchorOf(value.anchor);
  if (
    typeof value.body !== "string" ||
    (value.resolvedAt !== null && typeof value.resolvedAt !== "string") ||
    typeof value.createdAt !== "string" ||
    typeof value.canDelete !== "boolean"
  )
    return null;
  const card: CommentEntry = {
    id: value.id,
    authorId: value.authorId,
    author: { id: value.author.id, name: value.author.name, image: value.author.image },
    anchor,
    quotedText: quotedTextOf(anchor),
    body: value.body,
    resolvedAt: value.resolvedAt,
    createdAt: value.createdAt,
    canDelete: value.canDelete,
  };
  if (value.editedAt !== undefined) {
    if (value.editedAt !== null && typeof value.editedAt !== "string") return null;
    card.editedAt = value.editedAt;
  }
  if (value.assignee !== undefined) {
    if (value.assignee === null) card.assignee = null;
    else {
      const parsed = authorOf(value.assignee);
      if (parsed === null) return null;
      card.assignee = parsed;
    }
  }
  if (value.mentions !== undefined) {
    if (!Array.isArray(value.mentions)) return null;
    const parsedMentions = value.mentions.map(authorOf);
    if (parsedMentions.some((item) => item === null)) return null;
    card.mentions = parsedMentions.filter((item): item is CommentAuthor => item !== null);
  }
  if (value.reactions !== undefined) {
    const parsedReactions = reactionsOf(value.reactions);
    if (parsedReactions === null) return null;
    card.reactions = parsedReactions;
  }
  if (value.read !== undefined) {
    if (typeof value.read !== "boolean") return null;
    card.read = value.read;
  }
  return card;
}
export function parseComments(value: unknown): CommentList | null {
  if (!record(value) || typeof value.canComment !== "boolean" || !Array.isArray(value.comments)) return null;
  const comments = value.comments.map((row): CommentThread | null => {
    const root = entry(row);
    if (!root?.anchor || !record(row) || !Array.isArray(row.replies)) return null;
    const replies = row.replies.map(entry);
    if (!replies.every((reply) => reply !== null)) return null;
    const thread: CommentThread = {
      ...root,
      anchor: root.anchor,
      replies,
      tabId: typeof row.tabId === "string" ? row.tabId : null,
    };
    if (typeof row.orphaned === "boolean") thread.orphaned = row.orphaned;
    if (typeof row.unread === "boolean") thread.unread = row.unread;
    return thread;
  });
  return comments.every((row) => row !== null) ? { canComment: value.canComment, comments } : null;
}
const path = (id: string) => `/api/artifacts/${encodeURIComponent(id)}/comments`;
const confirmed = (value: unknown): string | null =>
  record(value) && typeof value.id === "string" && value.id !== "" ? value.id : null;
export const listComments = (id: string, tabId?: string) =>
  manageRequest(tabId === undefined ? path(id) : `${path(id)}?tab=${encodeURIComponent(tabId)}`, "GET", parseComments);
export const createComment = (id: string, body: NewComment) => manageRequest(path(id), "POST", confirmed, body);
export const resolveComment = (id: string, commentId: string, resolve: boolean) =>
  manageRequest(`${path(id)}/${encodeURIComponent(commentId)}/${resolve ? "resolve" : "unresolve"}`, "POST", confirmed);
export const deleteComment = (id: string, commentId: string) =>
  manageRequest(`${path(id)}/${encodeURIComponent(commentId)}`, "DELETE", confirmed);

export const updateComment = (id: string, commentId: string, body: string) =>
  manageRequest(`${path(id)}/${encodeURIComponent(commentId)}`, "PATCH", confirmed, { body });
export const assignComment = (id: string, commentId: string, assigneeId: string | null) =>
  manageRequest(`${path(id)}/${encodeURIComponent(commentId)}/assign`, "POST", confirmed, { assigneeId });
export const reactToComment = (id: string, commentId: string, emoji: string) =>
  manageRequest(`${path(id)}/${encodeURIComponent(commentId)}/reactions`, "POST", confirmed, { emoji });
export const markCommentRead = (id: string, commentId: string) =>
  manageRequest(`${path(id)}/${encodeURIComponent(commentId)}/read`, "POST", confirmed, {});
export const relinkComment = (id: string, commentId: string, anchor: AnyCommentAnchor) =>
  manageRequest(`${path(id)}/${encodeURIComponent(commentId)}/relink`, "POST", confirmed, { anchor });

export const listCommentParticipants = (id: string) =>
  manageRequest(`${path(id)}/participants`, "GET", (value) => {
    if (!record(value) || !Array.isArray(value.users)) return null;
    const users: CommentAuthor[] = [];
    for (const entry of value.users) {
      const parsed = authorOf(entry);
      if (parsed === null) return null;
      users.push(parsed);
    }
    return users;
  });
