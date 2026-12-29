import {
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type Ref,
} from "react";

import {
  caretOutsideMention,
  editCommentText,
  insertCommentMention,
  type CommentText,
} from "@artiflow/domain/comment-mention-text";
import { PeopleMenu, type PeopleMenuHandle } from "@/components/people/people-menu.tsx";
import type { Person } from "@/components/people/people-menu-model.ts";
import { cn } from "@/lib/utils.ts";
import { CommentTextParts } from "./comment-body.tsx";
import type { CommentPeople } from "./comment-types.ts";
import { commentTriggerAfter, followCommentTrigger, type CommentTrigger } from "./comment-trigger.ts";

export type CommentTextAreaHandle = {
  focus: () => void;
  insertPerson: (person: Person) => void;
};

export type CommentTextAreaProps = {
  ref?: Ref<CommentTextAreaHandle>;
  value: CommentText;
  onChange: (value: CommentText) => void;
  onSend: () => void;
  people: CommentPeople;
  label: string;
  placeholder: string;
  rows: number;
  readOnly?: boolean;
  invalid?: boolean;
  describedBy?: string;
};

const TEXT = "p-0 text-[14px] leading-[1.45] whitespace-pre-wrap [overflow-wrap:anywhere] [word-break:normal]";
const END = "\u200b";

const mirrorRect = (mirror: HTMLElement, offset: number): DOMRect => {
  const walker = document.createTreeWalker(mirror, NodeFilter.SHOW_TEXT);
  let left = offset;
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const length = node.textContent?.length ?? 0;
    if (left < length) {
      const range = document.createRange();
      range.setStart(node, left);
      range.setEnd(node, left + 1);
      const rect = range.getBoundingClientRect();
      return new DOMRect(rect.left, rect.top, 0, rect.height);
    }
    left -= length;
  }
  return mirror.getBoundingClientRect();
};

export function CommentTextArea({
  ref,
  value,
  onChange,
  onSend,
  people,
  label,
  placeholder,
  rows,
  readOnly = false,
  invalid = false,
  describedBy,
}: CommentTextAreaProps) {
  const areaRef = useRef<HTMLTextAreaElement | null>(null);
  const mirrorRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<PeopleMenuHandle | null>(null);
  const caretRef = useRef(value.text.length);
  const pendingCaret = useRef<number | null>(null);
  const composing = useRef(false);
  const opened = useRef(0);
  const [trigger, setTriggerState] = useState<CommentTrigger | null>(null);
  const triggerRef = useRef<CommentTrigger | null>(null);
  const setTrigger = (next: CommentTrigger | null) => {
    triggerRef.current = next;
    setTriggerState(next);
  };

  useLayoutEffect(() => {
    const caret = pendingCaret.current;
    const area = areaRef.current;
    pendingCaret.current = null;
    if (caret === null || area === null || document.activeElement !== area) return;
    if (area.selectionStart !== caret || area.selectionEnd !== caret) area.setSelectionRange(caret, caret);
  });

  const commit = useCallback(
    (next: CommentText, caret: number) => {
      pendingCaret.current = caret;
      caretRef.current = caret;
      onChange(next);
    },
    [onChange],
  );

  const insertPerson = (person: Person) => {
    const area = areaRef.current;
    const open = triggerRef.current;
    const start = area?.selectionStart ?? value.text.length;
    const end = area?.selectionEnd ?? start;
    const range =
      open !== null
        ? { from: open.from, to: open.from + 1 + open.query.length }
        : {
            from: caretOutsideMention(value, start, start),
            to: Math.max(caretOutsideMention(value, start, start), caretOutsideMention(value, end, start)),
          };
    const edit = insertCommentMention(value, range, person);
    setTrigger(null);
    area?.focus();
    commit(edit.value, edit.caret);
  };

  useImperativeHandle(ref, () => ({
    focus: () => {
      const area = areaRef.current;
      if (area === null) return;
      area.focus();
      if (pendingCaret.current === null) area.setSelectionRange(caretRef.current, caretRef.current);
    },
    insertPerson,
  }));

  const follow = (text: CommentText, caret: number) => {
    if (triggerRef.current === null || composing.current) return;
    setTrigger(followCommentTrigger(triggerRef.current, text, caret));
  };

  const anchorRef = useRef({
    getBoundingClientRect: () =>
      mirrorRef.current === null ? new DOMRect() : mirrorRect(mirrorRef.current, triggerRef.current?.from ?? 0),
    get contextElement() {
      return mirrorRef.current ?? undefined;
    },
  });

  const showActive = useCallback((active: { listId: string; optionId: string | null } | null) => {
    const area = areaRef.current;
    if (area === null) return;
    if (active === null) {
      area.removeAttribute("aria-controls");
      area.removeAttribute("aria-activedescendant");
      return;
    }
    area.setAttribute("aria-controls", active.listId);
    if (active.optionId === null) area.removeAttribute("aria-activedescendant");
    else area.setAttribute("aria-activedescendant", active.optionId);
  }, []);

  const onKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (triggerRef.current !== null && menuRef.current?.handleKey(event.nativeEvent) === true) return;
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      onSend();
    }
  };

  return (
    <div className="relative min-w-0 flex-1">
      <div
        ref={mirrorRef}
        aria-hidden="true"
        className={cn(TEXT, "pointer-events-none text-fg")}
        style={{ minHeight: `${rows * 1.45}em` }}
      >
        <CommentTextParts value={value} />
        {END}
      </div>
      <textarea
        ref={areaRef}
        aria-label={label}
        aria-autocomplete="list"
        aria-invalid={invalid ? true : undefined}
        aria-describedby={describedBy}
        aria-keyshortcuts="Control+Enter Meta+Enter"
        placeholder={placeholder}
        readOnly={readOnly}
        value={value.text}
        data-comment-input={value.text.trim() === "" ? "empty" : "typed"}
        onChange={(event) => {
          const area = event.currentTarget;
          const inputType = (event.nativeEvent as InputEvent).inputType ?? "";
          const history = inputType.startsWith("history");
          const edit = editCommentText(value, area.value, area.selectionStart, { wholeMentions: !history });
          const typed = !history && !inputType.startsWith("insertFrom");
          const next = typed ? commentTriggerAfter(value.text, edit) : null;
          commit(edit.value, edit.caret);
          if (next !== null) {
            opened.current += 1;
            setTrigger({ ...next, key: opened.current });
          } else follow(edit.value, edit.caret);
        }}
        onSelect={(event) => {
          const area = event.currentTarget;
          if (composing.current || pendingCaret.current !== null || area.value !== value.text) return;
          if (area.selectionStart === area.selectionEnd) {
            const caret = caretOutsideMention(value, area.selectionStart, caretRef.current);
            if (caret !== area.selectionStart) area.setSelectionRange(caret, caret);
            caretRef.current = caret;
            follow(value, caret);
          } else {
            caretRef.current = area.selectionEnd;
            setTrigger(null);
          }
        }}
        onBlur={() => setTrigger(null)}
        onCompositionStart={() => {
          composing.current = true;
        }}
        onCompositionEnd={(event) => {
          composing.current = false;
          const area = event.currentTarget;
          const edit = editCommentText(value, area.value, area.selectionStart);
          follow(edit.value, edit.caret);
        }}
        onKeyDown={onKeyDown}
        className={cn(
          TEXT,
          "absolute inset-0 h-full w-full resize-none overflow-hidden border-0 bg-transparent text-transparent caret-fg outline-none placeholder:text-fg-muted focus-visible:outline-none",
        )}
      />
      {trigger === null || readOnly ? null : (
        <PeopleMenu
          key={trigger.key}
          ref={menuRef}
          label="People"
          anchorRef={anchorRef}
          query={trigger.query}
          people={people}
          viewerId={people.viewerId}
          isOwner={people.isOwner}
          onPerson={insertPerson}
          onClose={() => setTrigger(null)}
          onFocusText={() => areaRef.current?.focus()}
          onActiveChange={showActive}
        />
      )}
    </div>
  );
}
