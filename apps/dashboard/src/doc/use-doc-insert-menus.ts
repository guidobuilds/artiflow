import type { Editor } from "@tiptap/react";
import {
  type Dispatch,
  type RefObject,
  type SetStateAction,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { type CommentAuthor, listCommentParticipants } from "../lib/comments-api.ts";
import { filterSlashItems, type InsertItemId, moveSlashIndex } from "./doc-controls.ts";
import type { EditorCallbacks } from "./use-doc-editor-instance.ts";

export type SlashState = { top: number; left: number; query: string; index: number };

export type MentionState = {
  top: number;
  left: number;
  query: string;
  index: number;
  people: readonly CommentAuthor[];
};

export function useDocInsertMenuState() {
  const slashStateRef = useRef<SlashState | null>(null);
  const [slashState, setSlashStateState] = useState<SlashState | null>(null);
  const setSlashState = useCallback((next: SlashState | null): void => {
    slashStateRef.current = next;
    setSlashStateState(next);
  }, []);
  const mentionStateRef = useRef<MentionState | null>(null);
  const [mentionState, setMentionStateState] = useState<MentionState | null>(null);
  const setMentionState = useCallback((next: MentionState | null): void => {
    mentionStateRef.current = next;
    setMentionStateState(next);
  }, []);

  return {
    slashStateRef,
    slashState,
    setSlashState,
    mentionStateRef,
    mentionState,
    setMentionStateState,
    setMentionState,
  };
}

export type DocInsertMenusInput = {
  artifactId: string;
  editorRef: RefObject<Editor | null>;
  slashStateRef: RefObject<SlashState | null>;
  callbacksRef: RefObject<EditorCallbacks>;
  activeBlockId: string | null;
  slashState: SlashState | null;
  setSlashState: (next: SlashState | null) => void;
  mentionStateRef: RefObject<MentionState | null>;
  setMentionStateState: Dispatch<SetStateAction<MentionState | null>>;
  mentionState: MentionState | null;
  setMentionState: (next: MentionState | null) => void;
  editableNow: boolean;
  requestInsert: (afterId: string | null, kind: InsertItemId) => void;
};

export function useDocInsertMenus({
  artifactId,
  editorRef,
  slashStateRef,
  callbacksRef,
  activeBlockId,
  slashState,
  setSlashState,
  mentionStateRef,
  setMentionStateState,
  mentionState,
  setMentionState,
  editableNow,
  requestInsert,
}: DocInsertMenusInput) {
  callbacksRef.current.openSlash = (position: { top: number; left: number }) => {
    if (!editableNow) return;
    setSlashState({ ...position, query: "", index: 0 });
  };
  callbacksRef.current.openMention = (position: { top: number; left: number }) => {
    if (!editableNow || mentionStateRef.current !== null) return;
    setMentionState({ ...position, query: "", index: 0, people: [] });
    void listCommentParticipants(artifactId).then((result) => {
      if (!result.ok) return;
      setMentionStateState((current) => {
        if (current === null) return null;
        const next = { ...current, people: result.value };
        mentionStateRef.current = next;
        return next;
      });
    });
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

  useEffect(() => {
    if (mentionState === null) return;
    const close = (event: Event): void => {
      if (event instanceof KeyboardEvent && event.key === "Escape") {
        setMentionState(null);
        return;
      }
      if (event instanceof PointerEvent && event.target instanceof Element) {
        if (event.target.closest("[data-doc-mention-menu]") === null) setMentionState(null);
      }
    };
    window.addEventListener("keydown", close);
    window.addEventListener("pointerdown", close);
    return () => {
      window.removeEventListener("keydown", close);
      window.removeEventListener("pointerdown", close);
    };
  }, [mentionState, setMentionState]);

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

  const mentionPeople = mentionState === null ? [] : mentionState.people;
  const filteredPeople = useMemo(() => {
    if (mentionState === null) return [];
    const needle = mentionState.query.trim().toLowerCase();
    if (needle === "") return mentionPeople;
    return mentionPeople.filter(
      (person) => person.name.toLowerCase().includes(needle) || person.id.toLowerCase().includes(needle),
    );
  }, [mentionPeople, mentionState]);
  const insertMentionPerson = useCallback(
    (person: { id: string; name: string }): void => {
      setMentionState(null);
      const current = editorRef.current;
      if (current === null || current.isDestroyed) return;
      current
        .chain()
        .focus()
        .insertContent({ type: "mention", attrs: { nodeId: null, label: person.name, userId: person.id } })
        .run();
    },
    [setMentionState],
  );
  const mentionKey = useCallback(
    (event: KeyboardEvent): boolean => {
      const current = mentionStateRef.current;
      if (current === null) return false;
      const needle = current.query.trim().toLowerCase();
      const items =
        needle === ""
          ? current.people
          : current.people.filter(
              (person) => person.name.toLowerCase().includes(needle) || person.id.toLowerCase().includes(needle),
            );
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const delta = event.key === "ArrowDown" ? 1 : -1;
        const index = items.length === 0 ? 0 : moveSlashIndex(current.index, delta, items.length);
        setMentionState({ ...current, index });
        return true;
      }
      if (event.key === "Enter") {
        event.preventDefault();
        const person = items[Math.min(current.index, Math.max(0, items.length - 1))];
        if (person !== undefined) insertMentionPerson(person);
        else setMentionState(null);
        return true;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setMentionState(null);
        return true;
      }
      if (event.key === "Backspace") {
        event.preventDefault();
        if (current.query === "") setMentionState(null);
        else setMentionState({ ...current, query: current.query.slice(0, -1), index: 0 });
        return true;
      }
      if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey && !event.isComposing) {
        event.preventDefault();
        setMentionState({ ...current, query: current.query + event.key, index: 0 });
        return true;
      }
      return false;
    },
    [insertMentionPerson, setMentionState],
  );
  callbacksRef.current.mentionKey = mentionKey;
  callbacksRef.current.slashKey = slashKey;
  const slashItems = slashState === null ? [] : filterSlashItems(slashState.query);
  const slashActiveIndex =
    slashItems.length === 0 || slashState === null ? 0 : Math.min(slashState.index, slashItems.length - 1);

  return { insertSlashItem, filteredPeople, insertMentionPerson, slashItems, slashActiveIndex };
}
