import { useCallback, useEffect, useRef, useState } from "react";

import { DISMISS_LEVEL } from "@/components/ui/dismiss-stack.ts";
import { ToolbarButton } from "@/components/ui/toolbar.tsx";
import { useDismissLayer } from "@/components/ui/use-dismiss-layer.ts";
import { cn } from "@/lib/utils.ts";

export type CommentFieldProps = {
  mode: "new" | "reply";
  value?: string;
  onChange?: (value: string) => void;
  onSubmit: (body: string) => string | null | void | Promise<string | null | void>;
  onCancel?: () => void;
  autoFocus?: boolean;
  republished?: boolean;
  error?: string | null;
  onTypedChange?: (typed: boolean) => void;
  bare?: boolean;
  className?: string;
};

const MAX_LENGTH = 4000;

export type CommentFieldGate = { mounted: boolean };

export const mountCommentField = (gate: CommentFieldGate): (() => void) => {
  gate.mounted = true;
  return () => {
    gate.mounted = false;
  };
};

export type CommentFieldSubmitState = { sending: boolean; error: string | null };

export async function submitCommentField({
  body,
  sending,
  gate,
  submit,
  setState,
}: {
  body: string;
  sending: boolean;
  gate: CommentFieldGate;
  submit: (body: string) => string | null | void | Promise<string | null | void>;
  setState: (next: CommentFieldSubmitState) => void;
}): Promise<void> {
  if (sending || body.trim() === "") return;
  setState({ sending: true, error: null });
  let failure: string | null = null;
  try {
    failure = (await submit(body)) ?? null;
  } catch {
    failure = "Could not confirm this comment action. Refresh comments to check before retrying.";
  }
  if (!gate.mounted) return;
  setState({ sending: false, error: failure !== null && failure !== "" ? failure : null });
}

export function CommentField({
  mode,
  value,
  onChange,
  onSubmit,
  onCancel,
  autoFocus = false,
  republished = false,
  error: externalError = null,
  onTypedChange,
  bare = false,
  className,
}: CommentFieldProps) {
  const [inner, setInner] = useState("");
  const [submission, setSubmission] = useState<CommentFieldSubmitState>({ sending: false, error: null });
  const body = value ?? inner;
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const gate = useRef<CommentFieldGate>({ mounted: false });
  useEffect(() => mountCommentField(gate.current), []);
  const setBody = useCallback(
    (next: string) => {
      if (value === undefined) setInner(next);
      onChange?.(next);
    },
    [onChange, value],
  );
  const empty = body.trim() === "";
  const label = mode === "new" ? "Add a comment" : "Reply";
  const accessible = mode === "new" ? "Comment" : "Reply";
  useEffect(() => {
    onTypedChange?.(!empty);
  }, [empty, onTypedChange]);
  useEffect(() => {
    if (!autoFocus) return;
    textareaRef.current?.focus();
  }, [autoFocus]);
  useEffect(() => {
    const element = textareaRef.current;
    if (element === null) return;
    element.style.height = "auto";
    const lineHeight = Number.parseFloat(window.getComputedStyle(element).lineHeight) || 20;
    const maximum = lineHeight * 6;
    const next = Math.min(element.scrollHeight, maximum);
    element.style.height = `${Math.max(next, lineHeight)}px`;
    element.style.overflowY = element.scrollHeight > maximum ? "auto" : "hidden";
  }, [body]);
  const cancel = useCallback(() => {
    setSubmission((current) => (current.error === null ? current : { ...current, error: null }));
    if (mode === "new") {
      onCancel?.();
      return;
    }
    setBody("");
    onCancel?.();
  }, [mode, onCancel, setBody]);
  useDismissLayer(mode === "new" || !empty, cancel, DISMISS_LEVEL.commentField);
  const send = async () => {
    await submitCommentField({
      body,
      sending: submission.sending,
      gate: gate.current,
      submit: onSubmit,
      setState: setSubmission,
    });
  };
  const sending = submission.sending;
  const shownError = submission.error ?? externalError;
  const blockedReason = sending ? "One moment" : empty ? "Write something first" : undefined;
  return (
    <div className={cn("min-w-0", className)} data-comment-draft={empty ? "empty" : "typed"}>
      <div
        className={cn(
          "flex min-h-10 items-center gap-0.5 rounded-[9px] border border-line-strong bg-bg pr-1 pl-[10px]",
          "focus-within:border-accent",
          bare ? "mt-0 border-0 bg-transparent" : "mt-[10px]",
        )}
      >
        <textarea
          ref={textareaRef}
          aria-label={accessible}
          placeholder={label}
          rows={1}
          value={body}
          maxLength={MAX_LENGTH}
          data-comment-input={empty ? "empty" : "typed"}
          onChange={(event) => {
            setSubmission((current) => (current.error === null ? current : { ...current, error: null }));
            setBody(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey) return;
            if (event.nativeEvent.isComposing) return;
            event.preventDefault();
            if (sending || empty) return;
            void send();
          }}
          className="min-w-0 flex-1 resize-none border-0 bg-transparent p-0 text-[14px] leading-[1.45] text-fg outline-none placeholder:text-fg-muted focus-visible:outline-none"
        />
        <div className="flex shrink-0 items-center gap-0.5">
          <ToolbarButton
            label="Send"
            icon="send"
            shortcut="↵"
            disabledReason={blockedReason}
            onClick={() => void send()}
            className="h-9 min-w-9 px-2"
          />
          {mode === "new" ? (
            <ToolbarButton
              label="Discard"
              icon="x"
              shortcut="Esc"
              tooltipAlign="end"
              onClick={cancel}
              className="h-9 min-w-9 px-2"
            />
          ) : null}
        </div>
      </div>
      {republished ? (
        <p role="status" className={cn("mt-1.5 text-[13px] text-fg-muted", bare && "mx-[10px] mb-2")}>
          This artifact was republished while your draft was open. The page reloads when you finish.
        </p>
      ) : null}
      {shownError ? (
        <p role="alert" className={cn("mt-1.5 text-[13px] text-danger-text", bare && "mx-[10px] mb-2")}>
          {shownError}
        </p>
      ) : null}
    </div>
  );
}
