import {
  DOC_SYNC_PROTOCOL_VERSION,
  type DocSyncAck,
  type DocSyncClientMessage,
} from "@artiflow/contracts/document-sync";
import { docDigest } from "@artiflow/domain/doc";
import { writeDocYState, type DocYState } from "@artiflow/domain/doc-sync";
import { Awareness, encodeAwarenessUpdate } from "y-protocols/awareness";
import * as Y from "yjs";

import type { ArtifactStore } from "../application/storage/artifact-store.ts";
import {
  onOperationsApplied,
  openDraft,
  type DocumentStore,
  type OpenedDraftDoc,
} from "../application/documents/service.ts";
import type { DocPersistenceStore } from "../application/documents/doc-persistence.ts";
import {
  createDocSyncAuthority,
  type DocSyncAuthority,
  type DocSyncExternalInput,
  type DocSyncTransport,
} from "./doc-sync.ts";

export const COLLAB_DEBOUNCE_MS = 1_500;

const LOAD_ORIGIN = "collab:doc:load";
const INVALIDATE_ORIGIN = "collab:invalidate";
const STATE_ORIGIN = "collab:doc:state";

export type RoomConnection = {
  readonly userId: string;
  sendUpdate(update: Uint8Array): void;
  sendAwareness(update: Uint8Array): void;
  sendTitle?(title: string): void;
};

export type Room = {
  artifactId: string;
  tabId: string;
  doc: Y.Doc;
  awareness: Awareness;
  clients: Set<RoomConnection>;
  authorId: string;
  closing: boolean;
  docState: {
    authority: DocSyncAuthority;
    state: DocYState;
    processing: Promise<void>;
  };
};

export type RoomJoin = { ok: true; room: Room } | { ok: false; reason: string };

export type InvalidateOutcome =
  | { status: "absent" }
  | { status: "unavailable"; reason: string }
  | { status: "adopted"; text: string }
  | { status: "stale" };

export type Rooms = {
  join(input: { artifactId: string; tabId: string; connection: RoomConnection }): Promise<RoomJoin>;
  leave(input: { room: Room; connection: RoomConnection }): Promise<void>;
  invalidate(artifactId: string, tabId: string): Promise<InvalidateOutcome>;
  invalidateArtifact(artifactId: string): Promise<void>;
  broadcastArtifactTitle(artifactId: string, title: string): void;
  room(artifactId: string, tabId: string): Room | undefined;
  size(): number;
  closeAll(): Promise<void>;
  applyExternalDoc(input: DocSyncExternalInput): Promise<DocSyncAck>;
  receiveDocMessage(input: {
    room: Room;
    transport: DocSyncTransport;
    message: DocSyncClientMessage;
  }): Promise<DocSyncAck | null>;
};

const roomKey = (artifactId: string, tabId: string): string => `${artifactId}:${tabId}`;

const isRoomConnection = (origin: unknown): origin is RoomConnection =>
  typeof origin === "object" &&
  origin !== null &&
  typeof (origin as { userId?: unknown }).userId === "string" &&
  typeof (origin as { sendUpdate?: unknown }).sendUpdate === "function" &&
  typeof (origin as { sendAwareness?: unknown }).sendAwareness === "function";

export type RoomsInput = {
  store: DocumentStore;
  artifactStore: ArtifactStore;
  docPersistence?: DocPersistenceStore;
  debounceMs?: number;
  log?: (line: string) => void;
  now?: () => Date;
};

export function createRooms(input: RoomsInput): Rooms {
  const { store, artifactStore } = input;
  const rooms = new Map<string, Room>();
  const opening = new Map<string, Promise<RoomJoin>>();
  const log = input.log ?? ((line: string): void => console.error(line));
  const now = input.now ?? ((): Date => new Date());
  const docAuthority =
    input.docPersistence === undefined ? null : createDocSyncAuthority({ store: input.docPersistence, log, now });
  if (docAuthority !== null) {
    docAuthority.subscribe((event) => {
      for (const tab of event.tabs) {
        const room = rooms.get(roomKey(event.artifactId, tab.tabId));
        if (room === undefined) continue;
        if (tab.seq < room.docState.state.seq) continue;
        const unchanged = tab.seq === room.docState.state.seq && tab.digest === room.docState.state.digest;
        const nextState: DocYState = { state: tab.state, seq: tab.seq, digest: tab.digest };
        room.docState.state = nextState;
        if (!unchanged) writeDocYState(room.doc, nextState, INVALIDATE_ORIGIN);
      }
    });
  }

  function wireAwareness(room: Room): void {
    room.awareness.on(
      "update",
      (changed: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
        const clientIds = [...changed.added, ...changed.updated, ...changed.removed];
        if (clientIds.length === 0) return;
        const encoded = encodeAwarenessUpdate(room.awareness, clientIds);
        for (const connection of room.clients) {
          if (connection !== origin) connection.sendAwareness(encoded);
        }
      },
    );
  }

  function openDocRoom(
    artifactId: string,
    tabId: string,
    userId: string,
    opened: OpenedDraftDoc,
    authority: DocSyncAuthority,
  ): RoomJoin {
    const doc = new Y.Doc();
    const initial: DocYState = {
      state: opened.doc,
      seq: opened.seq,
      digest: docDigest(opened.doc),
    };
    const room: Room = {
      artifactId,
      tabId,
      doc,
      awareness: new Awareness(doc),
      clients: new Set(),
      authorId: userId,
      closing: false,
      docState: { authority, state: initial, processing: Promise.resolve() },
    };
    writeDocYState(doc, initial, LOAD_ORIGIN);
    doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === LOAD_ORIGIN || origin === INVALIDATE_ORIGIN || origin === STATE_ORIGIN) {
        for (const connection of room.clients) connection.sendUpdate(update);
        return;
      }
      if (isRoomConnection(origin)) {
        const canonical = room.docState.state;
        writeDocYState(room.doc, canonical, STATE_ORIGIN);
      }
    });
    wireAwareness(room);
    rooms.set(roomKey(artifactId, tabId), room);
    return { ok: true as const, room };
  }

  function open(artifactId: string, tabId: string, userId: string): Promise<RoomJoin> {
    return openDraft({ store, artifactStore, artifactId, tabId, now: now() }).then((opened) => {
      if (!opened.ok) return { ok: false as const, reason: opened.reason };
      if (!("doc" in opened.value)) return { ok: false as const, reason: "version_mismatch" };
      if (docAuthority === null) return { ok: false as const, reason: "doc_sync_unavailable" };
      return openDocRoom(artifactId, tabId, userId, opened.value, docAuthority);
    });
  }

  function attach(room: Room, connection: RoomConnection): RoomJoin {
    room.closing = false;
    room.authorId = connection.userId;
    room.clients.add(connection);
    return { ok: true, room };
  }

  async function join(joinInput: { artifactId: string; tabId: string; connection: RoomConnection }): Promise<RoomJoin> {
    const key = roomKey(joinInput.artifactId, joinInput.tabId);
    const existing = rooms.get(key);
    if (existing !== undefined) return attach(existing, joinInput.connection);
    const inFlight = opening.get(key);
    if (inFlight !== undefined) {
      const created = await inFlight;
      return created.ok ? attach(created.room, joinInput.connection) : created;
    }
    const creating = open(joinInput.artifactId, joinInput.tabId, joinInput.connection.userId).finally(() => {
      opening.delete(key);
    });
    opening.set(key, creating);
    const created = await creating;
    return created.ok ? attach(created.room, joinInput.connection) : created;
  }

  async function leave(leaveInput: { room: Room; connection: RoomConnection }): Promise<void> {
    const { room, connection } = leaveInput;
    const key = roomKey(room.artifactId, room.tabId);
    if (rooms.get(key) !== room) return;
    room.clients.delete(connection);
    if (room.clients.size > 0) return;
    room.closing = true;
    await room.docState.processing.catch(() => undefined);
    if (room.clients.size > 0) {
      room.closing = false;
      return;
    }
    if (rooms.get(key) === room) rooms.delete(key);
    room.closing = false;
    room.doc.destroy();
  }

  async function invalidate(artifactId: string, tabId: string): Promise<InvalidateOutcome> {
    const key = roomKey(artifactId, tabId);
    try {
      const room = rooms.get(key);
      if (room === undefined) return { status: "absent" };
      const opened = await openDraft({ store, artifactStore, artifactId, tabId, now: now() });
      if (!opened.ok) return { status: "unavailable", reason: opened.reason };
      if (!("doc" in opened.value)) return { status: "unavailable", reason: "version_mismatch" };
      const next: DocYState = {
        state: opened.value.doc,
        seq: opened.value.seq,
        digest: docDigest(opened.value.doc),
      };
      if (next.seq < room.docState.state.seq) return { status: "stale" };
      const changed = next.seq !== room.docState.state.seq || next.digest !== room.docState.state.digest;
      room.docState.state = next;
      if (changed) writeDocYState(room.doc, next, INVALIDATE_ORIGIN);
      return { status: "adopted", text: "" };
    } catch (error) {
      log(`[collab] invalidation of ${key} threw: ${error instanceof Error ? error.name : "unknown error"}`);
      return { status: "unavailable", reason: "invalidation_threw" };
    }
  }

  async function invalidateArtifact(artifactId: string): Promise<void> {
    const tabIds: string[] = [];
    for (const room of rooms.values()) if (room.artifactId === artifactId) tabIds.push(room.tabId);
    for (const tabId of tabIds) await invalidate(artifactId, tabId);
  }

  function broadcastArtifactTitle(artifactId: string, title: string): void {
    for (const room of rooms.values()) {
      if (room.artifactId !== artifactId) continue;
      for (const connection of room.clients) connection.sendTitle?.(title);
    }
  }

  async function closeAll(): Promise<void> {
    const openRooms = [...rooms.values()];
    for (const room of openRooms) {
      await room.docState.processing.catch(() => undefined);
    }
    for (const room of openRooms) {
      if (rooms.get(roomKey(room.artifactId, room.tabId)) !== room) continue;
      rooms.delete(roomKey(room.artifactId, room.tabId));
      room.clients.clear();
      room.doc.destroy();
    }
  }

  const rejectedAck = (
    request: { requestKey: string; artifactId: string; tabId: string },
    kind: string,
    reason: string,
  ): DocSyncAck => ({
    type: "ack",
    protocolVersion: DOC_SYNC_PROTOCOL_VERSION,
    requestKey: request.requestKey,
    artifactId: request.artifactId,
    tabId: request.tabId,
    status: "rejected",
    kind,
    reason,
  });

  async function applyExternalDoc(external: DocSyncExternalInput): Promise<DocSyncAck> {
    if (docAuthority === null) {
      return rejectedAck(external, "unavailable", "doc_sync_unavailable");
    }
    return docAuthority.applyExternal(external);
  }

  async function receiveDocMessage(receive: {
    room: Room;
    transport: DocSyncTransport;
    message: DocSyncClientMessage;
  }): Promise<DocSyncAck | null> {
    const { room, transport, message } = receive;
    if (message.type === "hello") return null;
    if (message.artifactId !== room.artifactId) {
      return rejectedAck(message, "validation", "artifact_mismatch");
    }
    if (message.tabId !== room.tabId) {
      return rejectedAck(message, "validation", "tab_mismatch");
    }
    const state = room.docState;
    const run = (): Promise<DocSyncAck> => state.authority.applyRequest({ request: message, transport });
    const next = state.processing.then(run, run);
    state.processing = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  return {
    join,
    leave,
    invalidate,
    invalidateArtifact,
    broadcastArtifactTitle,
    room: (artifactId: string, tabId: string): Room | undefined => rooms.get(roomKey(artifactId, tabId)),
    size: (): number => rooms.size,
    closeAll,
    applyExternalDoc,
    receiveDocMessage,
  };
}

export function attachRoomsToDocumentWrites(rooms: Rooms): () => void {
  return onOperationsApplied((event) => {
    void rooms.invalidate(event.artifactId, event.tabId);
  });
}
