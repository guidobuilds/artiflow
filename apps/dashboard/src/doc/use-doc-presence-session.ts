import type { Editor } from "@tiptap/react";
import { type RefObject, useCallback, useEffect } from "react";

import type { GenerationLiveSnapshot } from "../lib/generation-live.ts";
import {
  createDocPresenceMarksPlugin,
  DOC_PRESENCE_MARKS_KEY,
  localPresenceAtSelection,
} from "./doc-presence-marks.ts";
import { useDocPeoplePresence, useDocPresenceFollow } from "./doc-presence-ui.tsx";
import { docPeoplePresenceOf } from "./doc-presence.ts";
import type { DocSyncClient } from "./doc-sync-client.ts";

export type DocPresenceSessionInput = {
  artifactId: string;
  tabId: string;
  canEdit: boolean;
  embed: boolean;
  liveSnapshot: GenerationLiveSnapshot | null;
  scrollerRef: RefObject<HTMLDivElement | null>;
  clientRef: RefObject<DocSyncClient | null>;
  localPermissionLost: boolean;
  presenceTargetId: string | null;
  editor: Editor;
};

export function useDocPresenceSession({
  artifactId,
  tabId,
  canEdit,
  embed,
  liveSnapshot,
  scrollerRef,
  clientRef,
  localPermissionLost,
  presenceTargetId,
  editor,
}: DocPresenceSessionInput) {
  useEffect(() => {
    if (editor === null || editor.isDestroyed) return;
    editor.registerPlugin(
      createDocPresenceMarksPlugin(() => {
        const client = clientRef.current;
        if (client === null) return [];
        return docPeoplePresenceOf(client.awareness.getStates(), {
          artifactId,
          tabId,
          selfConnectionId: client.doc.clientID,
        });
      }),
    );
    return () => {
      if (!editor.isDestroyed) editor.unregisterPlugin(DOC_PRESENCE_MARKS_KEY);
    };
  }, [editor, artifactId, tabId]);
  const presenceFollow = useDocPresenceFollow({
    targetId: presenceTargetId,
    contentKey: liveSnapshot?.shareableSeq ?? 0,
    live: liveSnapshot?.generation?.status === "active",
    enabled: canEdit && !embed && !localPermissionLost,
    editor,
    scrollerRef,
  });
  const presencePeople = useDocPeoplePresence(
    canEdit && !embed && !localPermissionLost ? clientRef.current : null,
    artifactId,
    tabId,
  );
  const headerPeople = presencePeople.map((person) => ({
    id: person.userId === "" ? person.connectionId : person.userId,
    name: person.name,
  }));

  const syncLocalPresence = useCallback((currentEditor: Editor): void => {
    const client = clientRef.current;
    if (client === null || currentEditor.isDestroyed) return;
    client.setLocalPresence(localPresenceAtSelection(currentEditor));
  }, []);

  return { presenceFollow, headerPeople, syncLocalPresence };
}
