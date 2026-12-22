import type { QueryClient } from "@tanstack/react-query";

import type { ManageResult } from "../lib/auth-client.ts";
import { commentErrorMessage } from "../components/comments/comment-errors.ts";
import {
  createComment,
  deleteComment,
  listComments,
  resolveComment,
  type CommentList,
  type CommentThread,
} from "../lib/comments-api.ts";
import type { HtmlFrameThread, HtmlFrameTransport } from "./html-frame-transport.ts";
import { queryKeys } from "../query/keys.ts";

export type HtmlViewCommentsApi = {
  list: (artifactId: string) => Promise<ManageResult<CommentList>>;
  create: typeof createComment;
  resolve: typeof resolveComment;
  remove: typeof deleteComment;
};

const LIVE_API: HtmlViewCommentsApi = {
  list: (artifactId) => listComments(artifactId),
  create: createComment,
  resolve: resolveComment,
  remove: deleteComment,
};

function quoteOf(thread: CommentThread): string {
  const anchor = thread.anchor;
  if (anchor !== null && anchor.kind === "element" && anchor.range !== undefined) return anchor.range.quotedText;
  if (anchor !== null && "textHint" in anchor && typeof anchor.textHint === "string" && anchor.textHint !== "")
    return anchor.textHint;
  return thread.quotedText;
}

export function frameThread(thread: CommentThread): HtmlFrameThread {
  return {
    id: thread.id,
    author: thread.author,
    quotedText: quoteOf(thread),
    body: thread.body,
    createdAt: thread.createdAt,
    resolvedAt: thread.resolvedAt,
    canDelete: thread.canDelete,
    replies: thread.replies.map((reply) => ({
      id: reply.id,
      author: reply.author,
      body: reply.body,
      createdAt: reply.createdAt,
      canDelete: reply.canDelete,
    })),
    anchor: thread.anchor,
  };
}

export class HtmlViewCommentError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(commentErrorMessage(code));
    this.name = "HtmlViewCommentError";
    this.code = code;
  }
}

async function confirmed(result: ManageResult<string>): Promise<void> {
  if (!result.ok) throw new HtmlViewCommentError(result.code);
}

async function confirmedId(result: ManageResult<string>): Promise<string> {
  if (!result.ok) throw new HtmlViewCommentError(result.code);
  return result.value;
}

export function htmlViewTransport(
  client: QueryClient,
  artifactId: string,
  revisionId: string | undefined,
  api: HtmlViewCommentsApi = LIVE_API,
): HtmlFrameTransport {
  return {
    reload: async () => {
      const result = await client.fetchQuery({
        queryKey: queryKeys.artifact.comments(artifactId, revisionId),
        queryFn: () => api.list(artifactId),
        staleTime: 0,
      });
      if (!result.ok) throw new Error(commentErrorMessage(result.code));
      return { canComment: result.value.canComment, threads: result.value.comments.map(frameThread) };
    },
    create: async (input) => confirmedId(await api.create(artifactId, input)),
    reply: async (threadId, body) => confirmed(await api.create(artifactId, { body, parentId: threadId })),
    resolve: async (threadId, resolved) => confirmed(await api.resolve(artifactId, threadId, resolved)),
    remove: async (commentId) => confirmed(await api.remove(artifactId, commentId)),
  };
}
