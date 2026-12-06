import { MARKDOWN_DOC_FIELD, readMarkdownFromFragment, replaceMarkdownInFragment } from "@artiflow/domain/markdown-doc";
import { Awareness, encodeAwarenessUpdate } from "y-protocols/awareness";
import * as Y from "yjs";

import type { ArtifactStore } from "../domain/storage/artifact-store.ts";
import { onOperationsApplied, openDraft, type DocumentStore } from "../domain/documents/service.ts";
import { flushDocumentText, type FlushBase, type FlushOutcome } from "./flush.ts";

export const COLLAB_DEBOUNCE_MS = 1_500;
export const COLLAB_MARKDOWN_FIELD = MARKDOWN_DOC_FIELD;

const LOAD_ORIGIN = "collab:load";
const INVALIDATE_ORIGIN = "collab:invalidate";

export type RoomConnection = {
  readonly userId: string;
  sendUpdate(update: Uint8Array): void;
  sendAwareness(update: Uint8Array): void;
};

export type Room = {
  artifactId: string;
  tabId: string;
  doc: Y.Doc;
  awareness: Awareness;
  clients: Set<RoomConnection>;
  lastFlushed: FlushBase;
  baseline: string;
  authorId: string;
  timer: ReturnType<typeof setTimeout> | null;
  flushing: Promise<unknown>;
  closing: boolean;
};

export type RoomJoin = { ok: true; room: Room } | { ok: false; reason: string };

export type Rooms = {
  join(input: { artifactId: string; tabId: string; connection: RoomConnection }): Promise<RoomJoin>;
  leave(input: { room: Room; connection: RoomConnection }): Promise<void>;
  invalidate(artifactId: string, tabId: string): Promise<void>;
  invalidateArtifact(artifactId: string): Promise<void>;
  room(artifactId: string, tabId: string): Room | undefined;
  size(): number;
  closeAll(): Promise<void>;
};

const roomKey = (artifactId: string, tabId: string): string => `${artifactId}:${tabId}`;

export type RoomsInput = {
  store: DocumentStore;
  artifactStore: ArtifactStore;
  debounceMs?: number;
  log?: (line: string) => void;
  now?: () => Date;
};

export function createRooms(input: RoomsInput): Rooms {
  const { store, artifactStore } = input;
  const rooms = new Map<string, Room>();
  const opening = new Map<string, Promise<RoomJoin>>();
  const debounceMs = input.debounceMs ?? COLLAB_DEBOUNCE_MS;
  const log = input.log ?? ((line: string): void => console.error(line));
  const now = input.now ?? ((): Date => new Date());

  const markdownOf = (room: Room): string => readMarkdownFromFragment(room.doc.getXmlFragment(COLLAB_MARKDOWN_FIELD));

  function writeMarkdown(room: Room, next: string, origin: string): void {
    room.doc.transact(() => replaceMarkdownInFragment(room.doc.getXmlFragment(COLLAB_MARKDOWN_FIELD), next), origin);
  }

  function schedule(room: Room): void {
    if (room.timer !== null) clearTimeout(room.timer);
    room.timer = setTimeout(() => {
      room.timer = null;
      void flush(room);
    }, debounceMs);
    room.timer.unref?.();
  }

  function open(artifactId: string, tabId: string, userId: string): Promise<RoomJoin> {
    return openDraft({ store, artifactStore, artifactId, tabId, now: now() }).then((opened) => {
      if (!opened.ok) return { ok: false as const, reason: opened.reason };
      const doc = new Y.Doc();
      const room: Room = {
        artifactId,
        tabId,
        doc,
        awareness: new Awareness(doc),
        clients: new Set(),
        lastFlushed: { text: opened.value.text, seq: opened.value.seq },
        baseline: "",
        authorId: userId,
        timer: null,
        flushing: Promise.resolve(),
        closing: false,
      };
      doc.on("update", (update: Uint8Array, origin: unknown) => {
        if (origin === LOAD_ORIGIN || origin === INVALIDATE_ORIGIN) {
          for (const connection of room.clients) connection.sendUpdate(update);
          return;
        }
        if (typeof origin === "object" && origin !== null && room.clients.has(origin as RoomConnection)) {
          room.authorId = (origin as RoomConnection).userId;
          for (const connection of room.clients) {
            if (connection !== origin) connection.sendUpdate(update);
          }
          schedule(room);
          return;
        }
        room.clients.forEach((connection) => connection.sendUpdate(update));
        schedule(room);
      });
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
      if (opened.value.text.length > 0) writeMarkdown(room, opened.value.text, LOAD_ORIGIN);
      room.baseline = markdownOf(room);
      rooms.set(roomKey(artifactId, tabId), room);
      return { ok: true as const, room };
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

  function flush(room: Room): Promise<FlushOutcome> {
    const run = async (): Promise<FlushOutcome> => {
      try {
        const text = markdownOf(room);
        if (text === room.baseline) return { status: "unchanged", seq: room.lastFlushed.seq };
        const outcome = await flushDocumentText({
          store,
          artifactStore,
          artifactId: room.artifactId,
          tabId: room.tabId,
          authorId: room.authorId,
          text,
          base: room.lastFlushed,
          now: now(),
        });
        if (outcome.status === "applied") {
          room.lastFlushed = { text: outcome.text, seq: outcome.seq };
          room.baseline = outcome.text;
        }
        if (outcome.status === "failed")
          log(
            `[collab] flush of ${room.artifactId}:${room.tabId} failed: ${outcome.reason} after ${outcome.attempts} attempt(s)`,
          );
        return outcome;
      } catch (error) {
        log(
          `[collab] flush of ${room.artifactId}:${room.tabId} threw: ${error instanceof Error ? error.name : "unknown error"}`,
        );
        return { status: "failed", reason: "flush_threw", attempts: 0 };
      }
    };
    const next = room.flushing.then(run, run);
    room.flushing = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  async function leave(leaveInput: { room: Room; connection: RoomConnection }): Promise<void> {
    const { room, connection } = leaveInput;
    const key = roomKey(room.artifactId, room.tabId);
    if (rooms.get(key) !== room) return;
    room.clients.delete(connection);
    if (room.clients.size > 0) return;
    if (room.timer !== null) {
      clearTimeout(room.timer);
      room.timer = null;
    }
    room.closing = true;
    await flush(room);
    if (room.clients.size > 0) {
      room.closing = false;
      return;
    }
    if (rooms.get(key) === room) rooms.delete(key);
    room.closing = false;
    room.doc.destroy();
  }

  async function invalidate(artifactId: string, tabId: string): Promise<void> {
    const key = roomKey(artifactId, tabId);
    try {
      const room = rooms.get(key);
      if (room === undefined) return;
      if (markdownOf(room) !== room.baseline) await flush(room);
      const opened = await openDraft({ store, artifactStore, artifactId, tabId, now: now() });
      if (!opened.ok) {
        log(`[collab] cannot invalidate ${key}: ${opened.reason}`);
        return;
      }
      const current = rooms.get(key);
      if (current !== room) return;
      room.lastFlushed = { text: opened.value.text, seq: opened.value.seq };
      writeMarkdown(room, opened.value.text, INVALIDATE_ORIGIN);
      room.baseline = markdownOf(room);
    } catch (error) {
      log(`[collab] invalidation of ${key} threw: ${error instanceof Error ? error.name : "unknown error"}`);
    }
  }

  async function invalidateArtifact(artifactId: string): Promise<void> {
    const tabIds: string[] = [];
    for (const room of rooms.values()) if (room.artifactId === artifactId) tabIds.push(room.tabId);
    for (const tabId of tabIds) await invalidate(artifactId, tabId);
  }

  async function closeAll(): Promise<void> {
    const open = [...rooms.values()];
    for (const room of open) {
      if (room.timer !== null) {
        clearTimeout(room.timer);
        room.timer = null;
      }
    }
    for (const room of open) {
      await room.flushing.then(
        () => undefined,
        () => undefined,
      );
      await flush(room);
    }
    for (const room of open) {
      if (rooms.get(roomKey(room.artifactId, room.tabId)) !== room) continue;
      rooms.delete(roomKey(room.artifactId, room.tabId));
      room.clients.clear();
      room.doc.destroy();
    }
  }

  return {
    join,
    leave,
    invalidate,
    invalidateArtifact,
    room: (artifactId: string, tabId: string): Room | undefined => rooms.get(roomKey(artifactId, tabId)),
    size: (): number => rooms.size,
    closeAll,
  };
}

export function attachRoomsToDocumentWrites(rooms: Rooms): () => void {
  return onOperationsApplied((event) => {
    void rooms.invalidate(event.artifactId, event.tabId);
  });
}
