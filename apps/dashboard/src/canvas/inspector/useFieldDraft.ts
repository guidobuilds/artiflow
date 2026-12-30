import { useCallback, useLayoutEffect, useRef, useState } from "react";

import { DISMISS_LEVEL } from "@/components/ui/dismiss-stack.ts";
import { useDismissLayer } from "@/components/ui/use-dismiss-layer.ts";

import { usePropertyEdits } from "../property-edits.ts";
import { useInspectorSection } from "./InspectorSection.tsx";
import { usePropertyRow } from "./PropertyRow.tsx";

export type FieldParseResult<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly message: string };

export type FieldDraftOptions<T> = {
  readonly fieldKey: string;
  readonly label: string;
  readonly value: T;
  readonly display: string;
  readonly parse: (raw: string) => FieldParseResult<T>;
  readonly onCommit: (value: T) => void;
  readonly equal?: (left: T, right: T) => boolean;
};

type LiveDraft = { readonly draft: string; readonly baseSaved: string };

export type FieldDraft<T> = {
  readonly text: string;
  readonly invalid: boolean;
  readonly error: string | null;
  readonly mixed: boolean;
  readonly updateDraft: (raw: string) => void;
  readonly commit: () => void;
  readonly reset: () => void;
  readonly parsed: T | null;
};

const lowerFirst = (text: string): string => (text === "" ? text : text.charAt(0).toLowerCase() + text.slice(1));

export const useFieldDismiss = (open: boolean, reset: () => void): void => {
  useDismissLayer(open, reset, DISMISS_LEVEL.inspectorField);
};

export function useFieldDraft<T>(options: FieldDraftOptions<T>): FieldDraft<T> {
  const row = usePropertyRow();
  const section = useInspectorSection();
  const edits = usePropertyEdits();
  const mixed = row.mixed;
  const [live, setLive] = useState<LiveDraft | null>(null);
  const savedNow = mixed ? "Mixed" : options.display;
  const text = live === null ? (mixed ? "" : options.display) : live.draft;
  const parseResult = live === null ? null : options.parse(live.draft);
  const invalid = parseResult !== null && !parseResult.ok;
  const error = parseResult !== null && !parseResult.ok ? parseResult.message : null;
  const parsed = parseResult !== null && parseResult.ok ? parseResult.value : null;
  const equal = options.equal ?? Object.is;
  const dirty =
    live !== null && parseResult !== null && parseResult.ok && (mixed || !equal(parseResult.value, options.value));
  const savedChanged = live !== null && savedNow !== live.baseSaved;

  const liveRef = useRef(live);
  liveRef.current = live;
  const parseRef = useRef(options.parse);
  parseRef.current = options.parse;
  const onCommitRef = useRef(options.onCommit);
  onCommitRef.current = options.onCommit;
  const valueRef = useRef(options.value);
  valueRef.current = options.value;
  const displayRef = useRef(options.display);
  displayRef.current = options.display;
  const mixedRef = useRef(mixed);
  mixedRef.current = mixed;
  const equalRef = useRef(equal);
  equalRef.current = equal;
  const fieldKeyRef = useRef(options.fieldKey);
  fieldKeyRef.current = options.fieldKey;

  const reset = useCallback(() => {
    liveRef.current = null;
    setLive(null);
    edits?.release(fieldKeyRef.current);
  }, [edits]);

  const commit = useCallback(() => {
    const current = liveRef.current;
    if (current === null) return;
    const result = parseRef.current(current.draft);
    if (!result.ok) return;
    if (!mixedRef.current && equalRef.current(result.value, valueRef.current)) {
      liveRef.current = null;
      setLive(null);
      edits?.release(fieldKeyRef.current);
      return;
    }
    onCommitRef.current(result.value);
    liveRef.current = null;
    setLive(null);
    edits?.release(fieldKeyRef.current);
  }, [edits]);

  const updateDraft = useCallback((raw: string) => {
    const current = liveRef.current;
    const next =
      current !== null
        ? { ...current, draft: raw }
        : { draft: raw, baseSaved: mixedRef.current ? "Mixed" : displayRef.current };
    liveRef.current = next;
    setLive(next);
  }, []);

  useLayoutEffect(() => {
    if (edits === null) return;
    if (!dirty) {
      edits.release(fieldKeyRef.current);
      return;
    }
    edits.hold(fieldKeyRef.current, () => {
      const current = liveRef.current;
      if (current === null) return;
      const result = parseRef.current(current.draft);
      if (!result.ok) return;
      onCommitRef.current(result.value);
    });
  });

  const noticeText =
    savedChanged && live !== null
      ? `The saved ${lowerFirst(options.label)} is now ${savedNow}. Your ${live.draft} is not saved yet.`
      : null;

  const resetRef = useRef(reset);
  resetRef.current = reset;
  useLayoutEffect(() => {
    if (section === null) return;
    if (noticeText === null) {
      section.report(fieldKeyRef.current, null);
      return;
    }
    section.report(fieldKeyRef.current, {
      text: noticeText,
      actionLabel: "Use saved value",
      onAction: () => resetRef.current(),
    });
  }, [noticeText, section]);

  return { text, invalid, error, mixed, updateDraft, commit, reset, parsed };
}
