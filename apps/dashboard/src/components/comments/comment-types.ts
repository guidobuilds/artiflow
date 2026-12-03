export type CommentAuthor = { id: string; name: string; image: string | null };

export type ThreadReply = {
  id: string;
  author: CommentAuthor;
  body: string;
  createdAt: string;
  canDelete: boolean;
};

export type CommentThread = {
  id: string;
  author: CommentAuthor;
  quotedText: string;
  body: string;
  createdAt: string;
  resolvedAt: string | null;
  canDelete: boolean;
  replies: ThreadReply[];
  stale?: boolean;
  staleLabel?: string;
};

export type CommentThreadsStatus = "loading" | "ready" | "empty" | "error";

export type CommentDraft = {
  quotedText: string;
  body: string;
  busy?: boolean;
  error?: string | null;
  authorImage?: string | null;
};
