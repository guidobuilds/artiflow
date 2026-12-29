import type { CommentText, CommentTextEdit } from "@artiflow/domain/comment-mention-text";

export type CommentTrigger = { readonly key: number; readonly from: number; readonly query: string };

export const commentTriggerAfter = (before: string, edit: CommentTextEdit): Omit<CommentTrigger, "key"> | null => {
  const at = edit.caret - 1;
  const { text } = edit.value;
  if (at < 0 || text[at] !== "@" || text.length !== before.length + 1) return null;
  if (at > 0 && !/\s/.test(text[at - 1] ?? "")) return null;
  return { from: at, query: "" };
};

export const followCommentTrigger = (
  trigger: CommentTrigger,
  value: CommentText,
  caret: number,
): CommentTrigger | null => {
  if (caret <= trigger.from || value.text[trigger.from] !== "@") return null;
  if (value.mentions.some((mention) => mention.start < caret && mention.end > trigger.from)) return null;
  const query = value.text.slice(trigger.from + 1, caret);
  if (query.includes("\n")) return null;
  return query === trigger.query ? trigger : { ...trigger, query };
};
