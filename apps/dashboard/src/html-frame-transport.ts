import type { ElementAnchor } from "@artiflow/domain/comment-anchors";

import type { CommentThread } from "./components/comments/comment-types.ts";

export type HtmlFrameThread = CommentThread & { anchor?: unknown };

export type HtmlFrameTransport = {
  reload?: () => Promise<{ canComment: boolean; threads: HtmlFrameThread[] }>;
  create?: (input: { anchor: ElementAnchor; body: string; expectedRevisionId: string }) => Promise<void>;
  reply?: (threadId: string, body: string) => Promise<void>;
  resolve?: (threadId: string, resolved: boolean) => Promise<void>;
  remove?: (commentId: string) => Promise<void>;
};
