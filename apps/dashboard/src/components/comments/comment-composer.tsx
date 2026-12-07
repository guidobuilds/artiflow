import { useCallback, useEffect, useId, useRef, useState } from "react";

import { Button } from "@/components/ui/button.tsx";
import { IconAction } from "@/components/ui/icon.tsx";
import { DISMISS_LEVEL } from "@/components/ui/dismiss-stack.ts";
import { useDismissLayer } from "@/components/ui/use-dismiss-layer.ts";
import type { CommentDraft } from "./comment-types.ts";

export type CommentComposerProps = {
  draft: CommentDraft;
  republished?: boolean;
  sheet?: boolean;
  autoFocus?: boolean;
  onSubmit?: (body: string) => void;
  onCancel?: () => void;
  className?: string;
};

export function CommentComposer({
  draft,
  republished = false,
  sheet = false,
  autoFocus = false,
  onSubmit,
  onCancel,
  className,
}: CommentComposerProps) {
  const [body, setBody] = useState(draft.body);
  const inputId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const empty = body.trim() === "";
  const cancel = useCallback(() => onCancel?.(), [onCancel]);
  useDismissLayer(onCancel !== undefined, cancel, DISMISS_LEVEL.panel);
  useEffect(() => {
    if (!empty) return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && formRef.current?.contains(event.target)) return;
      cancel();
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [empty, cancel]);
  return (
    <form
      ref={formRef}
      className={[
        sheet
          ? "comment-thread-dock comment-thread-draft comment-thread-dock-sheet"
          : "comment-thread-dock comment-thread-draft",
        className ?? "",
      ]
        .filter(Boolean)
        .join(" ")}
      data-comment-draft={body.trim() === "" ? "empty" : "typed"}
      onSubmit={(event) => {
        event.preventDefault();
        if (draft.busy || !body.trim()) return;
        onSubmit?.(body);
      }}
    >
      <header className="comment-thread-dock-head">
        <h3 className="comment-thread-dock-title">New comment</h3>
        <IconAction icon="x" label="Cancel comment" onClick={cancel} />
      </header>
      <div className="comment-thread-dock-body">
        <blockquote className="comment-thread-quote">{draft.quotedText}</blockquote>
        <label className="sr-only" htmlFor={inputId}>
          New comment
        </label>
        <textarea
          id={inputId}
          value={body}
          rows={3}
          required
          maxLength={4000}
          autoFocus={autoFocus}
          onChange={(event) => setBody(event.target.value)}
          className="comment-thread-input"
          placeholder="Write a comment…"
        />
        {republished ? (
          <p role="status" className="comment-thread-flag">
            This artifact was republished while your draft was open. The page reloads when you finish.
          </p>
        ) : null}
        {draft.error ? (
          <p role="alert" className="comment-thread-flag">
            {draft.error}
          </p>
        ) : null}
      </div>
      <footer className="comment-thread-dock-foot">
        <div className="comment-thread-actions">
          <Button type="button" size="sm" variant="ghost" onClick={() => onCancel?.()}>
            Cancel
          </Button>
          <Button type="submit" size="sm" disabled={draft.busy || !body.trim()}>
            Comment
          </Button>
        </div>
      </footer>
    </form>
  );
}
