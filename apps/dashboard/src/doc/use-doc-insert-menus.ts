import { type RefObject, useCallback, useEffect, useRef, useState } from "react";

import { filterSlashItems, type InsertItemId, moveSlashIndex } from "./doc-controls.ts";
import type { EditorCallbacks } from "./use-doc-editor-instance.ts";

export type SlashState = { top: number; left: number; query: string; index: number };

export function useDocInsertMenuState() {
  const slashStateRef = useRef<SlashState | null>(null);
  const [slashState, setSlashStateState] = useState<SlashState | null>(null);
  const setSlashState = useCallback((next: SlashState | null): void => {
    slashStateRef.current = next;
    setSlashStateState(next);
  }, []);
  return { slashStateRef, slashState, setSlashState };
}

export type DocInsertMenusInput = {
  slashStateRef: RefObject<SlashState | null>;
  callbacksRef: RefObject<EditorCallbacks>;
  activeBlockId: string | null;
  slashState: SlashState | null;
  setSlashState: (next: SlashState | null) => void;
  editableNow: boolean;
  requestInsert: (afterId: string | null, kind: InsertItemId) => void;
};

export function useDocInsertMenus({
  slashStateRef,
  callbacksRef,
  activeBlockId,
  slashState,
  setSlashState,
  editableNow,
  requestInsert,
}: DocInsertMenusInput) {
  callbacksRef.current.openSlash = (position: { top: number; left: number }) => {
    if (!editableNow) return;
    setSlashState({ ...position, query: "", index: 0 });
  };

  useEffect(() => {
    if (slashState === null) return;
    const close = (event: Event): void => {
      if (event instanceof KeyboardEvent && event.key === "Escape") {
        setSlashState(null);
        return;
      }
      if (event instanceof PointerEvent && event.target instanceof Element) {
        if (event.target.closest("[data-doc-slash-menu]") === null) setSlashState(null);
      }
    };
    window.addEventListener("keydown", close);
    window.addEventListener("pointerdown", close);
    return () => {
      window.removeEventListener("keydown", close);
      window.removeEventListener("pointerdown", close);
    };
  }, [slashState, setSlashState]);

  const insertSlashItem = (kind: InsertItemId): void => {
    setSlashState(null);
    requestInsert(activeBlockId, kind);
  };

  const slashKey = useCallback(
    (event: KeyboardEvent): boolean => {
      const current = slashStateRef.current;
      if (current === null) return false;
      const items = filterSlashItems(current.query);
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const delta = event.key === "ArrowDown" ? 1 : -1;
        setSlashState({ ...current, index: moveSlashIndex(current.index, delta, items.length) });
        return true;
      }
      if (event.key === "Enter") {
        event.preventDefault();
        const item = items[Math.min(current.index, Math.max(0, items.length - 1))];
        if (item !== undefined) insertSlashItem(item.id);
        return true;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setSlashState(null);
        return true;
      }
      if (event.key === "Backspace") {
        event.preventDefault();
        if (current.query === "") setSlashState(null);
        else setSlashState({ ...current, query: current.query.slice(0, -1), index: 0 });
        return true;
      }
      if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey && !event.isComposing) {
        event.preventDefault();
        setSlashState({ ...current, query: current.query + event.key, index: 0 });
        return true;
      }
      return false;
    },
    [insertSlashItem, setSlashState],
  );

  callbacksRef.current.slashKey = slashKey;
  const slashItems = slashState === null ? [] : filterSlashItems(slashState.query);
  const slashActiveIndex =
    slashItems.length === 0 || slashState === null ? 0 : Math.min(slashState.index, slashItems.length - 1);

  return { insertSlashItem, slashItems, slashActiveIndex };
}
