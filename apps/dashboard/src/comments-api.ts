import { manageRequest } from "./auth-client.ts";
import { anchorShapeIsValid, type AnyCommentAnchor, type TextRangeAnchor } from "@artiflow/domain/comment-anchors";
export type CommentAuthor = { id: string; name: string; image: string | null };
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
};
export type CommentThread = CommentEntry & { anchor: AnyCommentAnchor; replies: CommentEntry[]; tabId: string | null };
export type CommentList = { canComment: boolean; comments: CommentThread[] };
export type TextRangeCommentAnchor = TextRangeAnchor;
export type TextRangeCommentThread = CommentThread & { anchor: TextRangeAnchor };
export type NewComment =
  | { anchor: AnyCommentAnchor; body: string; expectedRevisionId: string; tabId?: string }
  | { body: string; parentId: string };
const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const anchorOf = (value: unknown): AnyCommentAnchor | null =>
  anchorShapeIsValid(value) ? (value as AnyCommentAnchor) : null;
export const textRangeAnchorOf = (anchor: AnyCommentAnchor | null): TextRangeAnchor | null => {
  if (anchor === null) return null;
  if (anchor.kind === "text-range") return anchor;
  if (anchor.kind !== "block") return null;
  const candidate = anchor as unknown as {
    startLine?: unknown;
    startCol?: unknown;
    endLine?: unknown;
    endCol?: unknown;
    quotedText?: unknown;
  };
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
const quotedTextOf = (anchor: AnyCommentAnchor | null): string => textRangeAnchorOf(anchor)?.quotedText ?? "";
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
  return {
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
}
export function parseComments(value: unknown): CommentList | null {
  if (!record(value) || typeof value.canComment !== "boolean" || !Array.isArray(value.comments)) return null;
  const comments = value.comments.map((row): CommentThread | null => {
    const root = entry(row);
    if (!root?.anchor || !record(row) || !Array.isArray(row.replies)) return null;
    const replies = row.replies.map(entry);
    if (!replies.every((reply) => reply !== null)) return null;
    return { ...root, anchor: root.anchor, replies, tabId: typeof row.tabId === "string" ? row.tabId : null };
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
