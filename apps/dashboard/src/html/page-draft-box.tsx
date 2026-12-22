import { useCallback } from "react";

import { CommentField } from "@/components/comments/comment-field.tsx";
import { DISMISS_LEVEL } from "@/components/ui/dismiss-stack.ts";
import { ToolbarButton } from "@/components/ui/toolbar.tsx";
import { useDismissLayer } from "@/components/ui/use-dismiss-layer.ts";

export type PageDraftBoxProps = {
  value: string;
  onChange: (value: string) => void;
  onSubmit: (body: string) => Promise<string | null>;
  onCancel: () => void;
  republished?: boolean;
  error?: string | null;
  readOnly?: boolean;
  canSend?: boolean;
};

function CopyOnlyDraft({ value, error, onCancel }: { value: string; error: string | null; onCancel: () => void }) {
  const cancel = useCallback(() => onCancel(), [onCancel]);
  useDismissLayer(true, cancel, DISMISS_LEVEL.commentField);
  const empty = value.trim() === "";
  return (
    <div className="min-w-0" data-comment-draft={empty ? "empty" : "typed"}>
      <div className="mt-0 flex min-h-10 items-center gap-0.5 rounded-[9px] border-0 bg-transparent pr-1 pl-[10px]">
        <textarea
          aria-label="Comment"
          placeholder="Add a comment"
          rows={2}
          value={value}
          readOnly
          data-comment-input={empty ? "empty" : "typed"}
          className="min-w-0 flex-1 resize-none border-0 bg-transparent p-0 text-[14px] leading-[1.45] text-fg outline-none placeholder:text-fg-muted focus-visible:outline-none"
        />
        <div className="flex shrink-0 items-center gap-0.5">
          <ToolbarButton
            label="Discard"
            icon="x"
            shortcut="Esc"
            tooltipAlign="end"
            onClick={cancel}
            className="h-9 min-w-9 px-2"
          />
        </div>
      </div>
      {error ? (
        <p role="alert" className="mx-[10px] mt-1.5 mb-2 text-[13px] text-danger-text">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function PageDraftBox({
  value,
  onChange,
  onSubmit,
  onCancel,
  republished = false,
  error = null,
  readOnly = false,
  canSend = true,
}: PageDraftBoxProps) {
  if (readOnly || !canSend) return <CopyOnlyDraft value={value} error={error} onCancel={onCancel} />;
  return (
    <CommentField
      mode="new"
      bare
      autoFocus
      value={value}
      onChange={onChange}
      republished={republished}
      error={error}
      onSubmit={onSubmit}
      onCancel={onCancel}
    />
  );
}
