import type { ElementAnchor } from "@artiflow/domain/comment-anchors";

import type { CommentThread } from "../components/comments/comment-types.ts";

export type HtmlFrameThread = CommentThread & { anchor?: unknown };

export type HtmlFrameSnapshot = { canComment: boolean; threads: HtmlFrameThread[] };

export type HtmlFrameReader = {
  reload: () => Promise<HtmlFrameSnapshot>;
};

export type HtmlFrameWriter = {
  create: (input: { anchor: ElementAnchor; body: string; expectedRevisionId: string }) => Promise<string>;
  reply: (threadId: string, body: string) => Promise<void>;
  resolve: (threadId: string, resolved: boolean) => Promise<void>;
  remove: (commentId: string) => Promise<void>;
};

export type HtmlFrameTransport = HtmlFrameReader & Partial<HtmlFrameWriter>;
