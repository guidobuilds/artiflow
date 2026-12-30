import type { Editor } from "@tiptap/react";
import { type ReactNode, type RefObject, useCallback, useEffect, useRef, useState } from "react";

import { PeopleMenu, type PeopleMenuHandle } from "@/components/people/people-menu.tsx";
import type { Person } from "@/components/people/people-menu-model.ts";
import { useArtifactPeople } from "@/components/people/use-artifact-people.ts";
import type { DocLocalHistory } from "./doc-history.ts";
import {
  closeDocPeopleMenu,
  type DocInlineChoice,
  type DocPeopleTrigger,
  replaceDocTrigger,
} from "./doc-people-trigger.ts";
import type { EditorCallbacks } from "./use-doc-editor-instance.ts";

export type DocPeopleMenuInput = {
  artifactId: string;
  editor: Editor | null;
  editorRef: RefObject<Editor | null>;
  scrollerRef: RefObject<HTMLElement | null>;
  callbacksRef: RefObject<EditorCallbacks>;
  historyRef: RefObject<DocLocalHistory>;
  editableNow: boolean;
  viewerId: string | null;
  isOwner: boolean;
};

type AnchorAt = { getBoundingClientRect: () => DOMRect; contextElement?: Element };

export function useDocPeopleMenu({
  artifactId,
  editor,
  editorRef,
  scrollerRef,
  callbacksRef,
  historyRef,
  editableNow,
  viewerId,
  isOwner,
}: DocPeopleMenuInput): ReactNode {
  const [trigger, setTrigger] = useState<DocPeopleTrigger | null>(null);
  const [search, setSearch] = useState("");
  const menuRef = useRef<PeopleMenuHandle | null>(null);
  const triggerRef = useRef<DocPeopleTrigger | null>(null);
  const anchorRef = useRef<AnchorAt | null>(null);
  const open = trigger !== null && editableNow;
  const people = useArtifactPeople(artifactId, open);

  callbacksRef.current.peopleTrigger = (next) => {
    if (next !== null && next.key !== triggerRef.current?.key) setSearch("");
    triggerRef.current = next;
    setTrigger(next);
  };
  callbacksRef.current.peopleKey = (event) => (open ? (menuRef.current?.handleKey(event) ?? false) : false);

  anchorRef.current = {
    getBoundingClientRect: () => {
      const view = editorRef.current?.view;
      const at = triggerRef.current;
      if (view === undefined || view.isDestroyed || at === null) return new DOMRect();
      const { left, top, bottom } = view.coordsAtPos(Math.min(at.from, view.state.doc.content.size));
      return new DOMRect(left, top, 0, bottom - top);
    },
    ...(scrollerRef.current === null ? {} : { contextElement: scrollerRef.current }),
  };

  const focusText = useCallback(() => {
    const current = editorRef.current;
    if (current !== null && !current.isDestroyed) current.view.focus();
  }, [editorRef]);

  const close = useCallback(() => {
    const current = editorRef.current;
    if (current !== null && !current.isDestroyed) closeDocPeopleMenu(current.view);
  }, [editorRef]);

  useEffect(() => {
    if (!editableNow) close();
  }, [close, editableNow]);

  const insert = (choice: DocInlineChoice) => {
    const current = editorRef.current;
    if (current === null || current.isDestroyed || !editableNow) return;
    const transaction = replaceDocTrigger(current.state, choice);
    if (transaction === null) {
      close();
      return;
    }
    historyRef.current.breakGroup();
    current.view.dispatch(transaction);
    historyRef.current.breakGroup();
    current.view.focus();
  };

  const showActive = useCallback(
    (active: { listId: string; optionId: string | null } | null) => {
      if (editor === null || editor.isDestroyed) return;
      const text = editor.view.dom;
      const at = triggerRef.current;
      if (active === null || at?.mode !== "typed") {
        text.removeAttribute("aria-controls");
        text.removeAttribute("aria-activedescendant");
        return;
      }
      text.setAttribute("aria-controls", active.listId);
      if (active.optionId === null) text.removeAttribute("aria-activedescendant");
      else text.setAttribute("aria-activedescendant", active.optionId);
    },
    [editor],
  );

  if (!open) return null;
  const inserted = trigger.mode === "inserted";
  return (
    <PeopleMenu
      key={trigger.key}
      ref={menuRef}
      label="People and dates"
      anchorRef={anchorRef}
      query={inserted ? search : trigger.query}
      {...(inserted ? { onQueryChange: setSearch } : {})}
      people={people}
      viewerId={viewerId}
      isOwner={isOwner}
      initialView={trigger.view}
      onPerson={(person: Person) =>
        insert({ type: "mention", attrs: { nodeId: null, label: person.name || person.id, userId: person.id } })
      }
      onDate={(start, end) => insert({ type: "date", attrs: { nodeId: null, start, end } })}
      onClose={(reason) => {
        close();
        if (reason === "escape") focusText();
      }}
      onFocusText={focusText}
      onActiveChange={showActive}
    />
  );
}
