import type { PeopleStatus, Person } from "../people/people-menu-model.ts";

export type CommentAuthor = { id: string; name: string; image: string | null };

export type ThreadReaction = { emoji: string; count: number; reacted: boolean };

export type ThreadReply = {
  id: string;
  author: CommentAuthor;
  body: string;
  createdAt: string;
  canDelete: boolean;
  editedAt?: string | null;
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
  editedAt?: string | null;
  assignee?: CommentAuthor | null;
  reactions?: ThreadReaction[];
  unread?: boolean;
  removed?: boolean;
};

export type CommentThreadsStatus = "loading" | "ready" | "empty" | "error";

export type CommentDraft = {
  quotedText: string;
  body: string;
  busy?: boolean;
  error?: string | null;
  authorImage?: string | null;
};

export type CommentPeople = {
  people: readonly Person[];
  status: PeopleStatus;
  reload: () => void;
  viewerId: string | null;
  isOwner: boolean;
};
