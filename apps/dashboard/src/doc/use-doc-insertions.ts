import type { Editor } from "@tiptap/react";
import { type Dispatch, type RefObject, type SetStateAction, useCallback, useState } from "react";

import type { DocState } from "@artiflow/domain/doc";

import { type BlockActionResult, insertBlockAfter } from "./doc-actions.ts";
import { type InsertItemId, isInlineInsertId, isRichInsertId } from "./doc-controls.ts";
import type { RichInsertPayload } from "./doc-rich.tsx";
import { insertTableBlockAfter } from "./doc-table-actions.ts";

export type DocInsertionsInput = {
  tabId: string;
  editorRef: RefObject<Editor | null>;
  activeBlockId: string | null;
  tabsWithStateRef: RefObject<(current: DocState) => { tabId: string; state: DocState }[]>;
  setImageDialog: Dispatch<
    SetStateAction<{ mode: "insert"; afterId: string | null } | { mode: "replace"; nodeId: string } | null>
  >;
  editableNow: boolean;
  runAction: (
    action: (state: DocState) => BlockActionResult,
    options?: { focusNew?: boolean; restoreFocus?: boolean },
  ) => BlockActionResult | null;
};

export function useDocInsertions({
  tabId,
  editorRef,
  activeBlockId,
  tabsWithStateRef,
  setImageDialog,
  editableNow,
  runAction,
}: DocInsertionsInput) {
  const [referenceDialog, setReferenceDialog] = useState<
    { mode: "inline" } | { mode: "block"; afterId: string | null } | null
  >(null);
  const [tableDialog, setTableDialog] = useState<{ afterId: string | null } | null>(null);
  const [richDialog, setRichDialog] = useState<
    | { mode: "block"; afterId: string | null; kind: "callout" | "toggle" }
    | { mode: "inline"; kind: "date" | "mention" | "localSelect" }
    | null
  >(null);

  const insertWithFocus = useCallback(
    (afterId: string | null, kind: Exclude<InsertItemId, "image" | "reference">): void => {
      if (!editableNow || isRichInsertId(kind)) return;
      runAction(
        (state) =>
          insertBlockAfter(state, afterId, kind, {
            replaceEmpty: true,
            tabs: tabsWithStateRef.current(state),
            tabId,
          }),
        { focusNew: true },
      );
    },
    [editableNow, runAction, tabId],
  );

  const requestInsert = useCallback(
    (afterId: string | null, kind: InsertItemId): void => {
      if (!editableNow) return;
      if (kind === "reference") {
        setReferenceDialog({ mode: "inline" });
        return;
      }
      if (kind === "table") {
        setTableDialog({ afterId });
        return;
      }
      if (isInlineInsertId(kind)) {
        setRichDialog({ mode: "inline", kind });
        return;
      }
      if (kind === "callout" || kind === "toggle") {
        setRichDialog({ mode: "block", afterId, kind });
        return;
      }
      if (kind === "image") {
        setImageDialog({ mode: "insert", afterId });
        return;
      }
      insertWithFocus(afterId, kind);
    },
    [editableNow, insertWithFocus],
  );

  const insertAfterActive = (kind: InsertItemId): void => {
    requestInsert(activeBlockId, kind);
  };

  const insertAfterBlock = (blockId: string | null, kind: InsertItemId): void => {
    requestInsert(blockId, kind);
  };

  const submitTableDialog = (rows: number, columns: number): void => {
    const pending = tableDialog;
    setTableDialog(null);
    if (pending === null || !editableNow) return;
    editorRef.current?.view.focus();
    runAction((state) => insertTableBlockAfter(state, pending.afterId, { rows, columns }, { replaceEmpty: true }), {
      focusNew: true,
    });
  };

  const submitRichDialog = (payload: RichInsertPayload): void => {
    const pending = richDialog;
    setRichDialog(null);
    if (pending === null || !editableNow) return;
    if (pending.mode === "block") {
      if (payload.kind !== "callout" && payload.kind !== "toggle") return;
      runAction(
        (state) =>
          insertBlockAfter(state, pending.afterId, payload.kind, {
            replaceEmpty: true,
            ...(payload.kind === "callout"
              ? { callout: { kind: payload.calloutKind, title: payload.title } }
              : { toggle: { title: payload.title, open: payload.open } }),
          }),
        { focusNew: true },
      );
      return;
    }
    const current = editorRef.current;
    if (current === null || current.isDestroyed) return;
    if (payload.kind === "date") {
      current
        .chain()
        .focus()
        .insertContent({ type: "date", attrs: { nodeId: null, start: payload.start, end: payload.end } })
        .run();
      return;
    }
    if (payload.kind === "mention") {
      current
        .chain()
        .focus()
        .insertContent({ type: "mention", attrs: { nodeId: null, label: payload.label, userId: payload.userId } })
        .run();
      return;
    }
    if (payload.kind !== "localSelect") return;
    current
      .chain()
      .focus()
      .insertContent({
        type: "localSelect",
        attrs: { nodeId: null, options: payload.options, values: [], multiple: payload.multiple },
      })
      .run();
  };

  return {
    referenceDialog,
    setReferenceDialog,
    tableDialog,
    setTableDialog,
    richDialog,
    setRichDialog,
    requestInsert,
    insertAfterActive,
    insertAfterBlock,
    submitTableDialog,
    submitRichDialog,
  };
}
