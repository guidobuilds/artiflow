import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";

import { readCommentText, writeCommentText } from "@artiflow/domain/comment-mention-text";
import { Button } from "@/components/ui/button.tsx";
import { DISMISS_LEVEL } from "@/components/ui/dismiss-stack.ts";
import { ToolbarButton } from "@/components/ui/toolbar.tsx";
import { useDismissLayer } from "@/components/ui/use-dismiss-layer.ts";
import { cn } from "@/lib/utils.ts";
import { CommentConfirm } from "./comment-confirm.tsx";
import type { CommentAuthor, CommentPeople } from "./comment-types.ts";
import { AssignSelect, MentionSelect } from "./comment-people-select.tsx";
import { CommentTextArea, type CommentTextAreaHandle } from "./comment-text-area.tsx";

export type CommentFieldAssign = { person: CommentAuthor | null; onChange: (person: CommentAuthor | null) => void };

export type CommentFieldProps = {
  mode: "new" | "reply" | "edit";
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
  label?: string;
  people?: CommentPeople;
  assign?: CommentFieldAssign;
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

export function CommentField(props: CommentFieldProps) {
  return props.people === undefined ? (
    <PlainCommentField {...props} />
  ) : (
    <MentionCommentField {...props} people={props.people} />
  );
}

function PlainCommentField({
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

const TOO_LONG = "Use at most 4,000 characters in a comment.";
const SUBMIT_LABEL = { new: "Comment", reply: "Reply", edit: "Save" } as const;

function MentionCommentField({
  mode,
  value,
  onChange,
  onSubmit,
  onCancel,
  autoFocus = false,
  error: externalError = null,
  onTypedChange,
  className,
  label = mode === "reply" ? "Reply" : mode === "edit" ? "Edit comment" : "New comment",
  people,
  assign,
}: CommentFieldProps & { people: CommentPeople }) {
  const [inner, setInner] = useState("");
  const body = value ?? inner;
  const [initial] = useState(mode === "edit" ? body : "");
  const [submission, setSubmission] = useState<CommentFieldSubmitState>({ sending: false, error: null });
  const [asking, setAsking] = useState(false);
  const areaRef = useRef<CommentTextAreaHandle | null>(null);
  const errorId = useId();
  const gate = useRef<CommentFieldGate>({ mounted: false });
  useEffect(() => mountCommentField(gate.current), []);
  const text = useMemo(() => readCommentText(body), [body]);
  const empty = body.trim() === "";
  const typed = mode === "edit" ? body !== initial : !empty;
  const tooLong = Array.from(body).length > MAX_LENGTH;
  const sending = submission.sending;
  const setBody = (next: string) => {
    if (value === undefined) setInner(next);
    onChange?.(next);
    setSubmission((current) => (current.error === null ? current : { ...current, error: null }));
  };
  const typedChange = useRef(onTypedChange);
  typedChange.current = onTypedChange;
  useEffect(() => {
    typedChange.current?.(typed);
  }, [typed]);
  useEffect(() => () => typedChange.current?.(false), []);
  useEffect(() => {
    if (autoFocus) areaRef.current?.focus();
  }, [autoFocus]);
  const discard = () => {
    setAsking(false);
    setSubmission({ sending: false, error: null });
    if (mode === "reply") {
      setBody("");
      areaRef.current?.focus();
    }
    onCancel?.();
  };
  const cancel = () => {
    if (sending) return;
    if (typed) setAsking(true);
    else discard();
  };
  const keep = () => {
    setAsking(false);
    areaRef.current?.focus();
  };
  useDismissLayer(mode !== "reply" || typed, cancel, DISMISS_LEVEL.commentField);
  const blocked = sending || empty || tooLong || (mode === "edit" && !typed);
  const send = () => {
    if (blocked) return;
    void submitCommentField({ body, sending, gate: gate.current, submit: onSubmit, setState: setSubmission });
  };
  const shownError = tooLong ? TOO_LONG : (submission.error ?? externalError);
  const area = (
    <CommentTextArea
      ref={areaRef}
      value={text}
      onChange={(next) => setBody(writeCommentText(next))}
      onSend={send}
      people={people}
      label={label}
      placeholder={mode === "reply" ? "Reply" : "Add a comment"}
      rows={mode === "reply" ? 1 : 3}
      readOnly={sending}
      invalid={tooLong}
      {...(shownError ? { describedBy: errorId } : {})}
    />
  );
  const mention = (compact: boolean) => (
    <MentionSelect
      people={people}
      compact={compact}
      disabled={sending}
      onPerson={(person) => areaRef.current?.insertPerson(person)}
      focusText={() => areaRef.current?.focus()}
    />
  );
  const box = "rounded-[9px] border border-line-strong bg-bg focus-within:border-accent";
  return (
    <div className={cn("mt-[10px] min-w-0", className)} data-comment-draft={typed ? "typed" : "empty"}>
      {mode === "reply" ? (
        <div className={cn(box, "flex items-end gap-0.5 pr-1 pl-[10px]")}>
          <div className="flex min-w-0 flex-1 py-[9px] @max-[681px]:py-3">{area}</div>
          {mention(true)}
          <ToolbarButton
            label="Send reply"
            icon="send"
            shortcut="⌘↵"
            tooltipAlign="end"
            aria-busy={sending ? true : undefined}
            disabledReason={sending ? "One moment" : empty ? "Write something first" : tooLong ? TOO_LONG : undefined}
            onClick={send}
            className="my-px h-9 min-w-9 px-2 @max-[681px]:h-11 @max-[681px]:min-w-11"
          />
        </div>
      ) : (
        <>
          <div className={cn(box, "max-h-[40dvh] overflow-y-auto px-[10px] py-2")}>{area}</div>
          <div className="mt-2 flex min-w-0 items-center gap-2">
            {mention(false)}
            {assign === undefined ? null : (
              <AssignSelect
                people={people}
                label="Assign comment"
                value={assign.person?.id ?? null}
                current={assign.person}
                disabled={sending}
                onChange={assign.onChange}
              />
            )}
          </div>
        </>
      )}
      {shownError ? (
        <p id={errorId} role="alert" className="mt-1.5 text-[13px] text-danger-text">
          {shownError}
        </p>
      ) : null}
      {asking ? (
        <CommentConfirm
          className="mt-3"
          text={mode === "edit" ? "Discard changes?" : "Discard comment?"}
          keepLabel="Keep writing"
          confirmLabel="Discard"
          onKeep={keep}
          onConfirm={discard}
        />
      ) : mode === "reply" ? null : (
        <div className="mt-2.5 flex justify-end gap-2">
          <Button size="sm" variant="ghost" className="@max-[681px]:h-11" disabled={sending} onClick={cancel}>
            Cancel
          </Button>
          <Button
            size="sm"
            variant="primary"
            className="@max-[681px]:h-11"
            title="Ctrl+Enter or ⌘+Enter"
            disabled={blocked}
            aria-busy={sending ? true : undefined}
            onClick={send}
          >
            {sending ? (
              <span
                aria-hidden="true"
                className="size-3.5 animate-spin rounded-full border-2 border-current border-t-transparent"
              />
            ) : null}
            {SUBMIT_LABEL[mode]}
          </Button>
        </div>
      )}
    </div>
  );
}
