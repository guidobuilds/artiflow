import type { Editor } from "@tiptap/react";
import { type Dispatch, type RefObject, type SetStateAction, useEffect, useRef } from "react";

import type { ArtifactAccess } from "@artiflow/domain/comment-permissions";
import type { DocState } from "@artiflow/domain/doc";

import type { AuthUser } from "../lib/auth-client.ts";
import type { Document } from "../lib/editor-api.ts";
import { createDocNodeMint } from "./doc-actions.ts";
import type { DocFeedback } from "./doc-feedback.ts";
import { DocLocalDraftStore } from "./doc-draft-storage.ts";
import {
  browserDocLocalStorage,
  browserDocSessionStorage,
  DocLocalOutbox,
  loadDocSyncIdentity,
} from "./doc-local-storage.ts";
import { DOC_PRESENCE_MARKS_KEY, localPresenceAtSelection } from "./doc-presence-marks.ts";
import type { SavedSelection } from "./doc-selection.ts";
import { createDocSyncClient, type DocSyncClient } from "./doc-sync-client.ts";
import { DocSyncCoordinator } from "./doc-sync-coordinator.ts";

const openDocSyncClient = (input: Parameters<typeof createDocSyncClient>[0]): DocSyncClient =>
  createDocSyncClient(input);

export type DocFlushOnLeaveInput = {
  coordinatorRef: RefObject<DocSyncCoordinator | null>;
};

export function useDocFlushOnLeave({ coordinatorRef }: DocFlushOnLeaveInput) {
  useEffect(() => {
    const flush = (): void => coordinatorRef.current?.flushNow(true);
    const onBeforeUnload = (event: BeforeUnloadEvent): void => {
      const snapshot = coordinatorRef.current?.snapshot();
      if (snapshot === undefined) return;
      flush();
      if (snapshot.preparationError !== null) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    const onVisibility = (): void => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("pagehide", flush);
    window.addEventListener("beforeunload", onBeforeUnload);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", flush);
      window.removeEventListener("beforeunload", onBeforeUnload);
      document.removeEventListener("visibilitychange", onVisibility);
      flush();
    };
  }, []);
}

export type DocSyncSessionInput = {
  artifactId: string;
  tabId: string;
  canEdit: boolean;
  role: ArtifactAccess;
  setDocTitle: (next: string) => void;
  initialDocument: Document;
  editorRef: RefObject<Editor | null>;
  clientRef: RefObject<DocSyncClient | null>;
  coordinatorRef: RefObject<DocSyncCoordinator | null>;
  localStateRef: RefObject<DocState>;
  setLocalState: Dispatch<SetStateAction<DocState>>;
  setSyncTick: Dispatch<SetStateAction<number>>;
  feedback: DocFeedback;
  setLocalPermissionLost: Dispatch<SetStateAction<boolean>>;
  sessionUser: AuthUser | null;
  patchEditorToState: (
    next: DocState,
    options?: {
      selectionBefore?: SavedSelection | null;
      focusNodeId?: string | null;
      preserveMappedSelection?: boolean;
    },
  ) => void;
  onPermissionCheckRef: RefObject<(() => void) | undefined>;
};

export function useDocSyncSession({
  artifactId,
  tabId,
  canEdit,
  role,
  setDocTitle,
  initialDocument,
  editorRef,
  clientRef,
  coordinatorRef,
  localStateRef,
  setLocalState,
  setSyncTick,
  feedback,
  setLocalPermissionLost,
  sessionUser,
  patchEditorToState,
  onPermissionCheckRef,
}: DocSyncSessionInput) {
  const draftStoreRef = useRef<DocLocalDraftStore | null>(null);

  const sessionKey = sessionUser === null ? null : `${sessionUser.id}:${artifactId}:${tabId}`;

  useEffect(() => {
    if (sessionUser === null || sessionKey === null || !canEdit) return;
    const local = browserDocLocalStorage();
    const sessionStorage = browserDocSessionStorage();
    const outboxStorage = new DocLocalOutbox({ userId: sessionUser.id, artifactId, tabId, local });
    const draftStore = new DocLocalDraftStore({ userId: sessionUser.id, artifactId, tabId, local });
    draftStoreRef.current = draftStore;
    const storedRaw = outboxStorage.load();
    const identity = loadDocSyncIdentity({
      userId: sessionUser.id,
      artifactId,
      tabId,
      outboxRaw: storedRaw,
      session: sessionStorage,
    });
    const client = openDocSyncClient({
      origin: window.location.origin,
      artifactId,
      tabId,
      user: { id: sessionUser.id, name: sessionUser.name ?? "Someone", kind: "person", surface: "web" },
      sessionId: identity.sessionId,
      incarnation: identity.incarnation,
      storage: outboxStorage,
      autoReconnect: true,
      reconnectDelayMs: 400,
    });
    clientRef.current = client;
    let coordinator: DocSyncCoordinator;
    coordinator = new DocSyncCoordinator({
      tabId,
      transport: client,
      initial: initialDocument.doc,
      initialSeq: initialDocument.seq ?? 0,
      mintNodeId: () => createDocNodeMint(coordinator.editorSnapshot())(),
      draftStore,
      onEditorState: (next) => {
        patchEditorToState(next, { preserveMappedSelection: true });
        localStateRef.current = next;
        setLocalState(next);
      },
      onChange: () => setSyncTick((tick) => tick + 1),
      onNotice: (text, options) => feedback.notify(text, options),
      onDismiss: (key) => feedback.dismiss(key),
      onRejected: (ack) => {
        if (ack.kind === "forbidden") {
          setLocalPermissionLost(true);
          onPermissionCheckRef.current?.();
        }
      },
    });
    coordinatorRef.current = coordinator;
    const draft = draftStore.load();
    if (draft !== null) coordinator.hydrateDraft(draft);
    else coordinator.hydrateOutbox(client.outbox());
    const unsubscribe = client.subscribe((event) => {
      if (event.type === "connection") {
        coordinator.handleConnection(event.status);
        return;
      }
      if (event.type === "title") {
        setDocTitle(event.title);
        return;
      }
      if (event.type === "state") {
        coordinator.handleStateEvent(event.state);
        return;
      }
      if (event.type === "ack") {
        coordinator.handleAck(event.ack);
        return;
      }
      if (event.type === "conflict" && event.ack.status === "conflict") {
        coordinator.handleConflict(event.ack);
      }
    });
    const refreshPresenceMarks = (): void => {
      const currentEditor = editorRef.current;
      if (currentEditor === null || currentEditor.isDestroyed) return;
      currentEditor.view.dispatch(currentEditor.state.tr.setMeta(DOC_PRESENCE_MARKS_KEY, true));
    };
    client.awareness.on("change", refreshPresenceMarks);
    const currentEditor = editorRef.current;
    if (currentEditor !== null && !currentEditor.isDestroyed) {
      client.setLocalPresence(localPresenceAtSelection(currentEditor));
    }
    refreshPresenceMarks();
    client.connect();
    coordinator.handleConnection(client.connection());
    setSyncTick((tick) => tick + 1);
    return () => {
      client.awareness.off("change", refreshPresenceMarks);
      coordinator.flushNow(true);
      unsubscribe();
      coordinator.dispose();
      if (coordinatorRef.current === coordinator) coordinatorRef.current = null;
      if (draftStoreRef.current === draftStore) draftStoreRef.current = null;
      if (clientRef.current === client) clientRef.current = null;
      client.close();
    };
  }, [sessionKey, artifactId, tabId, canEdit, initialDocument, patchEditorToState, role, setDocTitle, feedback]);
}
