import type { CommentAuthor, CommentPeople, CommentThread } from "./comment-types.ts";

export type CommentToolResult = Promise<string | null>;

export type CommentThreadTools = {
  people: CommentPeople;
  canWrite: boolean;
  onEdit: (entryId: string, body: string) => CommentToolResult;
  onAssign: (thread: CommentThread, person: CommentAuthor | null) => CommentToolResult;
  onReact: (thread: CommentThread, emoji: string) => CommentToolResult;
  onAttach: (thread: CommentThread) => CommentToolResult;
  onCopyLink: (thread: CommentThread) => void;
  onQuote: (thread: CommentThread) => void;
  targetName: (thread: CommentThread) => string;
};

export const deleteQuestion = (replies: number | null): string => {
  if (replies === null) return "Delete this reply? This cannot be undone.";
  if (replies === 0) return "Delete this comment? This cannot be undone.";
  return replies === 1
    ? "Delete this comment? Its reply is deleted too. This cannot be undone."
    : `Delete this comment? Its ${replies} replies are deleted too. This cannot be undone.`;
};
