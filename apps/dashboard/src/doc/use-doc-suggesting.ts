import type { QueryClient } from "@tanstack/react-query";
import type { Editor } from "@tiptap/react";
import { type RefObject, useCallback, useEffect, useRef, useState } from "react";

import type { DocState } from "@artiflow/domain/doc";
import { docStatesSemanticallyEqual } from "@artiflow/domain/doc-editor";

import { captureSelection, type SavedSelection } from "./doc-selection.ts";
import { DocSuggestionCoalescer, type DocSuggestionDraft } from "./doc-suggest-coalescer.ts";
import { groupSuggestedOperations, suggestionKeyOf, suggestOperationsBetween } from "./doc-suggest-edits.ts";
import {
  createDocSuggestionMarksPlugin,
  DOC_SUGGESTION_MARKS_KEY,
  type DocSuggestionMarkEntry,
} from "./doc-suggestion-marks.ts";
import { DOC_TOAST_KEYS, type DocFeedback } from "./doc-feedback.ts";
import { createDocSuggestion, decideDocSuggestion } from "./doc-suggestions.tsx";
import type { DocSyncCoordinator } from "./doc-sync-coordinator.ts";
import type { EditorCallbacks } from "./use-doc-editor-instance.ts";
import { queryKeys } from "@/query/keys.ts";

export type DocSuggestionMarksInput = {
  editor: Editor;
};

export function useDocSuggestionMarks({ editor }: DocSuggestionMarksInput) {
  const [suggestionEntries, setSuggestionEntries] = useState<readonly DocSuggestionMarkEntry[]>([]);
  const suggestionEntriesRef = useRef(suggestionEntries);
  suggestionEntriesRef.current = suggestionEntries;

  useEffect(() => {
    if (editor === null || editor.isDestroyed) return;
    editor.registerPlugin(createDocSuggestionMarksPlugin(() => suggestionEntriesRef.current));
    return () => {
      if (!editor.isDestroyed) editor.unregisterPlugin(DOC_SUGGESTION_MARKS_KEY);
    };
  }, [editor]);

  useEffect(() => {
    if (editor === null || editor.isDestroyed) return;
    editor.view.dispatch(editor.state.tr.setMeta(DOC_SUGGESTION_MARKS_KEY, true));
  }, [editor, suggestionEntries]);

  return { suggestionEntries, setSuggestionEntries };
}

export type DocSuggestingInput = {
  artifactId: string;
  tabId: string;
  queryClient: QueryClient;
  editorRef: RefObject<Editor | null>;
  activeBlockIdRef: RefObject<string | null>;
  coordinatorRef: RefObject<DocSyncCoordinator | null>;
  callbacksRef: RefObject<EditorCallbacks>;
  feedback: DocFeedback;
  suggestionEntries: readonly DocSuggestionMarkEntry[];
  suggesting: boolean;
  patchEditorToState: (
    next: DocState,
    options?: {
      selectionBefore?: SavedSelection | null;
      focusNodeId?: string | null;
      preserveMappedSelection?: boolean;
    },
  ) => void;
};

export function useDocSuggesting({
  activeBlockIdRef,
  artifactId,
  tabId,
  queryClient,
  editorRef,
  coordinatorRef,
  callbacksRef,
  feedback,
  suggestionEntries,
  suggesting,
  patchEditorToState,
}: DocSuggestingInput) {
  const suggestionCoalescerRef = useRef<DocSuggestionCoalescer | null>(null);
  const suggestBaseStateRef = useRef<DocState | null>(null);
  const suggestDraftStatesRef = useRef<DocState[]>([]);
  const suggestDraftKeyRef = useRef<string | null>(null);
  const activeSuggestionsRef = useRef<Map<string, { id: string; opsKey: string }>>(new Map());
  const suggestionQueueRef = useRef<Promise<void>>(Promise.resolve());
  const suggestInterventionKeysRef = useRef<Set<string>>(new Set());

  const enqueueSuggestionTask = useCallback((task: () => Promise<void>): Promise<void> => {
    const next = suggestionQueueRef.current.then(task, task);
    suggestionQueueRef.current = next.catch(() => {});
    return next;
  }, []);

  const withdrawActiveSuggestion = useCallback(
    (key: string): Promise<void> =>
      enqueueSuggestionTask(async () => {
        const active = activeSuggestionsRef.current.get(key);
        if (active === undefined) return;
        activeSuggestionsRef.current.delete(key);
        suggestInterventionKeysRef.current.delete(key);
        await decideDocSuggestion(artifactId, {
          tabId,
          suggestionId: active.id,
          verdict: "withdraw",
          idempotencyKey: `sug-coalesce-withdraw-${active.id}-${crypto.randomUUID()}`,
        });
        void queryClient.invalidateQueries({ queryKey: queryKeys.artifact.docSuggestions(artifactId) });
      }),
    [artifactId, enqueueSuggestionTask, queryClient, tabId],
  );

  const getSuggestionCoalescer = useCallback((): DocSuggestionCoalescer => {
    if (suggestionCoalescerRef.current === null) {
      suggestionCoalescerRef.current = new DocSuggestionCoalescer({
        delayMs: 650,
        submit: (draft: DocSuggestionDraft) =>
          enqueueSuggestionTask(async () => {
            const opsKey = JSON.stringify(draft.ops);
            const active = activeSuggestionsRef.current.get(draft.key);
            if (active !== undefined && active.opsKey === opsKey) {
              feedback.setSuggestionStatus("Suggestion sent");
              return;
            }
            if (active !== undefined) {
              activeSuggestionsRef.current.delete(draft.key);
              await decideDocSuggestion(artifactId, {
                tabId,
                suggestionId: active.id,
                verdict: "withdraw",
                idempotencyKey: `sug-coalesce-withdraw-${active.id}-${crypto.randomUUID()}`,
              });
            }
            feedback.setSuggestionStatus("Sending suggestion…");
            const result = await createDocSuggestion(artifactId, { tabId, ops: draft.ops });
            if (!result.ok) {
              suggestionCoalescerRef.current?.restore(draft, { schedule: false });
              feedback.setSuggestionStatus("");
              feedback.notify(result.message, { tone: "error", key: DOC_TOAST_KEYS.suggestion });
              return;
            }
            if (result.id !== "") {
              activeSuggestionsRef.current.set(draft.key, { id: result.id, opsKey });
              suggestInterventionKeysRef.current.add(draft.key);
            }
            feedback.dismiss(DOC_TOAST_KEYS.suggestion);
            feedback.setSuggestionStatus("Suggestion sent");
            void queryClient.invalidateQueries({ queryKey: queryKeys.artifact.docSuggestions(artifactId) });
          }),
      });
    }
    return suggestionCoalescerRef.current;
  }, [artifactId, enqueueSuggestionTask, feedback, queryClient, tabId]);

  useEffect(() => {
    if (suggesting) return;
    suggestionCoalescerRef.current?.flush();
    const base = suggestBaseStateRef.current;
    if (base === null) return;
    suggestBaseStateRef.current = null;
    suggestDraftStatesRef.current = [];
    suggestDraftKeyRef.current = null;
    suggestInterventionKeysRef.current.clear();
    const currentEditor = editorRef.current;
    if (currentEditor !== null && !currentEditor.isDestroyed) {
      patchEditorToState(base, { selectionBefore: captureSelection(currentEditor) });
    }
  }, [suggesting, patchEditorToState]);

  useEffect(() => {
    if (!suggesting) return;
    const active = activeSuggestionsRef.current;
    if (active.size === 0) return;
    const byId = new Map(suggestionEntries.map((entry) => [entry.id, entry] as const));
    let reverted = false;
    let baselineAdvanced = false;
    for (const [key, info] of active) {
      const entry = byId.get(info.id);
      if (entry === undefined || entry.status === "open") continue;
      active.delete(key);
      suggestInterventionKeysRef.current.delete(key);
      if (entry.status === "accepted") baselineAdvanced = true;
      else reverted = true;
    }
    if (baselineAdvanced) {
      suggestBaseStateRef.current = null;
      suggestDraftStatesRef.current = [];
      suggestDraftKeyRef.current = null;
    }
    if (reverted) {
      suggestBaseStateRef.current = null;
      suggestDraftStatesRef.current = [];
      suggestDraftKeyRef.current = null;
      suggestInterventionKeysRef.current.clear();
      const committed = coordinatorRef.current?.editorSnapshot();
      if (committed !== undefined) {
        patchEditorToState(committed, { selectionBefore: captureSelection(editorRef.current) });
        feedback.setSuggestionStatus("");
        feedback.notify("The suggestion was rejected or withdrawn, so the text returned to the saved version.", {
          tone: "info",
          key: DOC_TOAST_KEYS.suggestion,
        });
      }
    }
  }, [suggestionEntries, suggesting, patchEditorToState, feedback]);

  useEffect(
    () => () => {
      const coalescer = suggestionCoalescerRef.current;
      suggestionCoalescerRef.current = null;
      if (coalescer !== null) {
        coalescer.flush();
        coalescer.dispose();
      }
    },
    [artifactId, tabId],
  );

  const recordSuggestionEdit = useCallback(
    (updated: Editor, previous: DocState, edited: DocState): void => {
      const coalescer = getSuggestionCoalescer();
      let base = suggestBaseStateRef.current ?? previous;
      if (suggestBaseStateRef.current !== null && !docStatesSemanticallyEqual(suggestBaseStateRef.current, previous)) {
        base = previous;
      }
      if (suggestBaseStateRef.current === null || suggestBaseStateRef.current !== base) {
        suggestBaseStateRef.current = base;
        suggestDraftStatesRef.current = [base];
        suggestDraftKeyRef.current = null;
      }
      const selectionAfterEdit = captureSelection(updated);
      const anchorKey =
        selectionAfterEdit?.anchorNodeId === null || selectionAfterEdit?.anchorNodeId === undefined
          ? null
          : `block:${selectionAfterEdit.anchorNodeId}`;
      const ops = suggestOperationsBetween(base, edited);
      if (docStatesSemanticallyEqual(base, edited)) {
        const key =
          suggestDraftKeyRef.current ?? anchorKey ?? suggestionKeyOf(ops) ?? activeBlockIdRef.current ?? "document";
        suggestBaseStateRef.current = null;
        suggestDraftStatesRef.current = [];
        suggestDraftKeyRef.current = null;
        suggestionCoalescerRef.current?.cancel();
        void withdrawActiveSuggestion(key);
        feedback.setSuggestionStatus("");
        feedback.dismiss(DOC_TOAST_KEYS.edit);
        return;
      }
      if (ops === null) {
        feedback.setSuggestionStatus("");
        feedback.notify("That change cannot be suggested yet; try editing text or adding a paragraph.", {
          tone: "error",
          key: DOC_TOAST_KEYS.edit,
        });
        return;
      }
      feedback.dismiss(DOC_TOAST_KEYS.edit);
      const groups = groupSuggestedOperations(ops);
      const editKey =
        groups.find((group) => group.key === anchorKey)?.key ??
        groups[0]?.key ??
        suggestionKeyOf(ops) ??
        anchorKey ??
        activeBlockIdRef.current ??
        "document";
      if (suggestDraftKeyRef.current !== editKey) {
        suggestDraftStatesRef.current = [base];
        suggestDraftKeyRef.current = editKey;
      }
      suggestDraftStatesRef.current.push(edited);
      for (const group of groups) coalescer.push(group.key, group.ops);
      feedback.setSuggestionStatus("Suggestion pending");
    },
    [feedback, getSuggestionCoalescer, withdrawActiveSuggestion],
  );

  callbacksRef.current.suggestUndo = (): boolean => {
    if (!suggesting) return false;
    const states = suggestDraftStatesRef.current;
    if (states.length <= 1) {
      feedback.notify("Nothing to undo in Suggesting mode.", { tone: "info", key: DOC_TOAST_KEYS.undo });
      return true;
    }
    const currentEditor = editorRef.current;
    if (currentEditor === null || currentEditor.isDestroyed) return true;
    const selectionBefore = captureSelection(currentEditor);
    states.pop();
    const target = states[states.length - 1];
    const base = states[0];
    if (target === undefined || base === undefined) return true;
    patchEditorToState(target, { selectionBefore });
    const ops = suggestOperationsBetween(base, target);
    if (ops === null) {
      for (const key of suggestInterventionKeysRef.current) void withdrawActiveSuggestion(key);
      suggestionCoalescerRef.current?.cancel();
      suggestBaseStateRef.current = null;
      suggestDraftStatesRef.current = [];
      suggestDraftKeyRef.current = null;
      suggestInterventionKeysRef.current.clear();
      feedback.setSuggestionStatus("");
      feedback.notify("Suggestion undone and withdrawn.", { tone: "info", key: DOC_TOAST_KEYS.undo });
      return true;
    }
    const groups = groupSuggestedOperations(ops);
    const nextKeys = new Set(groups.map((group) => group.key));
    for (const key of suggestInterventionKeysRef.current) {
      if (!nextKeys.has(key)) void withdrawActiveSuggestion(key);
    }
    for (const group of groups) suggestionCoalescerRef.current?.push(group.key, group.ops);
    feedback.setSuggestionStatus("Suggestion pending");
    return true;
  };

  return { recordSuggestionEdit };
}
