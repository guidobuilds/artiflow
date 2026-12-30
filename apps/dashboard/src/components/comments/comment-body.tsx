import { useMemo } from "react";

import { commentTextParts, readCommentText, type CommentText } from "@artiflow/domain/comment-mention-text";

export function CommentTextParts({ value }: { value: CommentText }) {
  return commentTextParts(value).map((part, index) =>
    part.kind === "text" ? (
      <span key={index}>{part.text}</span>
    ) : (
      <span key={index} data-comment-mention={part.id} className="text-accent-text">
        {part.text}
      </span>
    ),
  );
}

export function CommentBody({ body }: { body: string }) {
  const value = useMemo(() => readCommentText(body), [body]);
  return (
    <p className="mt-1.5 text-[14px] leading-[1.45] whitespace-pre-wrap [overflow-wrap:anywhere]">
      {value.mentions.length === 0 ? body : <CommentTextParts value={value} />}
    </p>
  );
}
