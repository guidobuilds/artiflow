import {
  DOC_V2_SYNC_PROTOCOL_VERSION,
  type DocV2SyncAck,
  type DocV2SyncClientMessage,
} from "@artiflow/contracts/document-sync";
import { pendingIntent } from "@artiflow/domain/document-blocks";
import { documentBlocks } from "@artiflow/domain/document-operations";
import { docV2Digest } from "@artiflow/domain/doc-v2";
import { writeDocV2YState, type DocV2YState } from "@artiflow/domain/doc-v2-sync";
import { MARKDOWN_DOC_FIELD, readMarkdownFromFragment, replaceMarkdownInFragment } from "@artiflow/domain/markdown-doc";
import { Awareness, encodeAwarenessUpdate } from "y-protocols/awareness";
import * as Y from "yjs";

import type { ArtifactStore } from "../domain/storage/artifact-store.ts";
import {
  onOperationsApplied,
  openDraft,
  type DocumentStore,
  type OpenedDraftDoc,
} from "../domain/documents/service.ts";
import type { DocV2PersistenceStore } from "../domain/documents/doc-v2-persistence.ts";
import { mergeDocumentText } from "./text-merge.ts";
import { flushDocumentText, type FlushBase, type FlushOutcome } from "./flush.ts";
import {
  createDocV2SyncAuthority,
  type DocV2SyncAuthority,
  type DocV2SyncExternalInput,
  type DocV2SyncTransport,
} from "./doc-v2-sync.ts";

export const COLLAB_DEBOUNCE_MS = 1_500;
export const COLLAB_MARKDOWN_FIELD = MARKDOWN_DOC_FIELD;

const LOAD_ORIGIN = "collab:load";
const INVALIDATE_ORIGIN = "collab:invalidate";
const V2_STATE_ORIGIN = "collab:v2:state";
const V2_LOAD_ORIGIN = "collab:v2:load";

const PENDING_MARKER = "[!pending]";
const ESCAPED_PENDING_MARKER = "\\[!pending\\]";

type PendingCandidate = { kind: "reservation" | "escaped"; content: string };

type XmlChild = Y.XmlText | Y.XmlElement | Y.XmlHook;

type PendingOrigin = {
  canonical: string;
  native: string;
  children: Array<{ node: XmlChild; text: string }>;
};

const nodeText = (node: XmlChild): string => {
  if (node instanceof Y.XmlText) return node.toString();
  if (node instanceof Y.XmlElement) return node.toArray().map(nodeText).join("");
  return "";
};

const markerBlockquotes = (fragment: Y.XmlFragment): Y.XmlElement[] =>
  fragment
    .toArray()
    .filter(
      (node): node is Y.XmlElement =>
        node instanceof Y.XmlElement &&
        node.nodeName === "blockquote" &&
        nodeText(node).trimStart().startsWith(PENDING_MARKER),
    );

const quoteBody = (content: string): string | null => {
  const head = content.trimStart();
  if (!head.startsWith(">")) return null;
  return head.slice(1).trimStart();
};

const isEscapedQuoteBlock = (content: string): boolean => (quoteBody(content) ?? "").startsWith(ESCAPED_PENDING_MARKER);

const isMarkerQuoteBlock = (content: string): boolean => {
  const body = quoteBody(content);
  if (body === null) return false;
  return body.startsWith(PENDING_MARKER) || body.startsWith(ESCAPED_PENDING_MARKER);
};

const canonicalCandidates = (text: string): PendingCandidate[] => {
  const candidates: PendingCandidate[] = [];
  for (const block of documentBlocks(text)) {
    if (pendingIntent(block.content) !== undefined) candidates.push({ kind: "reservation", content: block.content });
    else if (isMarkerQuoteBlock(block.content)) candidates.push({ kind: "escaped", content: block.content });
  }
  return candidates;
};

const identifyPendingNodes = (fragment: Y.XmlFragment, text: string): Map<Y.XmlElement, PendingOrigin> => {
  const candidates = canonicalCandidates(text);
  const nodes = markerBlockquotes(fragment);
  const pending = new Map<Y.XmlElement, PendingOrigin>();
  const nativeBlocks = documentBlocks(readMarkdownFromFragment(fragment)).filter((block) =>
    isEscapedQuoteBlock(block.content),
  );
  const count = Math.min(candidates.length, nodes.length);
  for (let index = 0; index < count; index += 1) {
    const candidate = candidates[index];
    const node = nodes[index];
    if (candidate === undefined || node === undefined || candidate.kind !== "reservation") continue;
    const nativeBlock = nativeBlocks[index];
    pending.set(node, {
      canonical: candidate.content,
      native: nativeBlock?.content ?? "",
      children: node.toArray().map((child) => ({ node: child, text: nodeText(child) })),
    });
  }
  return pending;
};

const stripQuotePrefix = (line: string): string => {
  if (!line.startsWith(">")) return line;
  const after = line.slice(1);
  return after.startsWith(" ") ? after.slice(1) : after;
};

const isParagraphElement = (node: XmlChild): node is Y.XmlElement =>
  node instanceof Y.XmlElement && node.nodeName === "paragraph";

const quoteChunks = (lines: readonly string[]): string[][] => {
  const chunks: string[][] = [];
  let current: string[] = [];
  for (const line of lines) {
    if (line === ">" || line === "> ") {
      if (current.length > 0) {
        chunks.push(current);
        current = [];
      }
      continue;
    }
    current.push(line);
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
};

const joinQuoteChunks = (chunks: readonly string[][]): string[] => {
  const lines: string[] = [];
  for (const [index, chunk] of chunks.entries()) {
    if (index > 0) lines.push(">");
    lines.push(...chunk);
  }
  return lines;
};

type ReservationOutcome = { kind: "lines"; lines: string[] } | { kind: "escape" };

const serializeReservationBlock = (
  node: Y.XmlElement,
  origin: PendingOrigin,
  blockLines: readonly string[],
): ReservationOutcome | null => {
  const currentChildren = node.toArray();
  const originalCount = origin.children.length;
  const prefixed = originalCount > 0 && origin.children.every((entry, index) => currentChildren[index] === entry.node);
  const textsIntact =
    prefixed &&
    origin.children.every((entry, index) => {
      const current = currentChildren[index];
      return current !== undefined && nodeText(current) === entry.text;
    });
  const originLines = origin.native.split("\n");
  const nativeIntact =
    textsIntact && originLines.length > 0 && originLines.every((line, index) => blockLines[index] === line);
  if (currentChildren.length === originalCount) {
    if (nativeIntact) return { kind: "lines", lines: origin.canonical.split("\n") };
    if (prefixed) {
      const restored = [...blockLines];
      restored[0] = restorePendingMarker(restored[0] ?? "");
      return { kind: "lines", lines: restored };
    }
    return null;
  }
  if (currentChildren.length < originalCount) return null;
  const extras = prefixed ? currentChildren.slice(originalCount) : [];
  if (!prefixed || !extras.every(isParagraphElement)) return { kind: "escape" };
  const chunks = quoteChunks(blockLines);
  if (chunks.length !== currentChildren.length) return { kind: "escape" };
  const reservationChunks = chunks.slice(0, originalCount);
  const extraChunks = chunks.slice(originalCount);
  let reservationLines: string[];
  if (nativeIntact) {
    reservationLines = origin.canonical.split("\n");
  } else {
    reservationLines = joinQuoteChunks(reservationChunks);
    if (reservationLines.length === 0) return { kind: "escape" };
    reservationLines[0] = restorePendingMarker(reservationLines[0] as string);
  }
  const noteLines: string[] = [];
  for (const chunk of extraChunks) {
    const stripped = chunk.map(stripQuotePrefix);
    while (stripped.length > 0 && (stripped[0] as string).trim() === "") stripped.shift();
    while (stripped.length > 0 && (stripped[stripped.length - 1] as string).trim() === "") stripped.pop();
    if (stripped.length === 0) continue;
    if (noteLines.length > 0) noteLines.push("");
    noteLines.push(...stripped);
  }
  if (noteLines.length === 0) return { kind: "lines", lines: reservationLines };
  return { kind: "lines", lines: [...reservationLines, "", ...noteLines] };
};

const restorePendingMarker = (line: string): string => {
  const quote = line.indexOf(">");
  if (quote < 0) return line;
  const after = line.slice(quote + 1);
  const lead = after.length - after.trimStart().length;
  const rest = after.slice(lead);
  if (!rest.startsWith(ESCAPED_PENDING_MARKER)) return line;
  return `${line.slice(0, quote + 1)}${after.slice(0, lead)}${PENDING_MARKER}${rest.slice(ESCAPED_PENDING_MARKER.length)}`;
};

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
  lastFlushed: FlushBase;
  baseline: string;
  conflict: string | null;
  pendingNodes: Map<Y.XmlElement, PendingOrigin>;
  authorId: string;
  timer: ReturnType<typeof setTimeout> | null;
  flushing: Promise<unknown>;
  closing: boolean;
  lastFlushOutcome?: FlushOutcome;
  mode?: "v1" | "v2";
  docV2?: {
    authority: DocV2SyncAuthority;
    state: DocV2YState;
    processing: Promise<void>;
  };
};

export type RoomJoin = { ok: true; room: Room } | { ok: false; reason: string };

export type InvalidateOutcome =
  | { status: "absent" }
  | { status: "unavailable"; reason: string }
  | { status: "adopted"; text: string }
  | { status: "reconciled"; text: string }
  | { status: "conflict"; reason: string }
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
  applyExternalDocV2(input: DocV2SyncExternalInput): Promise<DocV2SyncAck>;
  receiveDocV2Message(input: {
    room: Room;
    transport: DocV2SyncTransport;
    message: DocV2SyncClientMessage;
  }): Promise<DocV2SyncAck | null>;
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
  docV2Persistence?: DocV2PersistenceStore;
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
  const docV2Authority =
    input.docV2Persistence === undefined ? null : createDocV2SyncAuthority({ store: input.docV2Persistence, log, now });
  if (docV2Authority !== null) {
    docV2Authority.subscribe((event) => {
      for (const tab of event.tabs) {
        const room = rooms.get(roomKey(event.artifactId, tab.tabId));
        if (room === undefined || room.mode !== "v2" || room.docV2 === undefined) continue;
        if (tab.seq < room.docV2.state.seq) continue;
        const unchanged = tab.seq === room.docV2.state.seq && tab.digest === room.docV2.state.digest;
        const nextState: DocV2YState = { state: tab.state, seq: tab.seq, digest: tab.digest };
        room.docV2.state = nextState;
        room.lastFlushed = { text: "", seq: tab.seq };
        if (!unchanged) writeDocV2YState(room.doc, nextState, INVALIDATE_ORIGIN);
      }
    });
  }

  const markdownOf = (room: Room): string => {
    const fragment = room.doc.getXmlFragment(COLLAB_MARKDOWN_FIELD);
    const native = readMarkdownFromFragment(fragment);
    if (room.pendingNodes.size === 0) return native;
    const nodes = markerBlockquotes(fragment);
    if (nodes.length === 0) return native;
    const lines = native.split("\n");
    const replacements: Array<{ start: number; end: number; lines: string[] }> = [];
    let cursor = 0;
    for (const block of documentBlocks(native)) {
      if (cursor >= nodes.length) break;
      if (!isEscapedQuoteBlock(block.content)) continue;
      const node = nodes[cursor];
      cursor += 1;
      if (node === undefined) continue;
      const origin = room.pendingNodes.get(node);
      if (origin === undefined) continue;
      const start = block.line - 1;
      const blockLines = lines.slice(start, block.endLine);
      const outcome = serializeReservationBlock(node, origin, blockLines);
      if (outcome?.kind === "escape") continue;
      if (outcome?.kind === "lines") {
        replacements.push({ start, end: block.endLine, lines: outcome.lines });
        continue;
      }
      const line = lines[start];
      if (line === undefined) continue;
      lines[start] = restorePendingMarker(line);
    }
    for (const replacement of replacements.sort((left, right) => right.start - left.start)) {
      lines.splice(replacement.start, replacement.end - replacement.start, ...replacement.lines);
    }
    return lines.join("\n");
  };

  function writeMarkdown(room: Room, next: string, origin: string): void {
    room.doc.transact(() => replaceMarkdownInFragment(room.doc.getXmlFragment(COLLAB_MARKDOWN_FIELD), next), origin);
    room.pendingNodes = identifyPendingNodes(room.doc.getXmlFragment(COLLAB_MARKDOWN_FIELD), next);
  }

  function schedule(room: Room): void {
    if (room.timer !== null) clearTimeout(room.timer);
    room.timer = setTimeout(() => {
      room.timer = null;
      void flush(room);
    }, debounceMs);
    room.timer.unref?.();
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

  function openDocV2Room(
    artifactId: string,
    tabId: string,
    userId: string,
    opened: OpenedDraftDoc,
    authority: DocV2SyncAuthority,
  ): RoomJoin {
    const doc = new Y.Doc();
    const initial: DocV2YState = {
      state: opened.doc,
      seq: opened.seq,
      digest: docV2Digest(opened.doc),
    };
    const room: Room = {
      artifactId,
      tabId,
      doc,
      awareness: new Awareness(doc),
      clients: new Set(),
      lastFlushed: { text: "", seq: opened.seq },
      baseline: "",
      conflict: null,
      pendingNodes: new Map<Y.XmlElement, PendingOrigin>(),
      authorId: userId,
      timer: null,
      flushing: Promise.resolve(),
      closing: false,
      mode: "v2",
      docV2: { authority, state: initial, processing: Promise.resolve() },
    };
    writeDocV2YState(doc, initial, V2_LOAD_ORIGIN);
    doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === V2_LOAD_ORIGIN || origin === INVALIDATE_ORIGIN || origin === V2_STATE_ORIGIN) {
        for (const connection of room.clients) connection.sendUpdate(update);
        return;
      }
      if (isRoomConnection(origin)) {
        const canonical = room.docV2?.state;
        if (canonical !== undefined) writeDocV2YState(room.doc, canonical, V2_STATE_ORIGIN);
      }
    });
    wireAwareness(room);
    rooms.set(roomKey(artifactId, tabId), room);
    return { ok: true as const, room };
  }

  function open(artifactId: string, tabId: string, userId: string): Promise<RoomJoin> {
    return openDraft({ store, artifactStore, artifactId, tabId, now: now() }).then((opened) => {
      if (!opened.ok) return { ok: false as const, reason: opened.reason };
      if ("doc" in opened.value) {
        if (docV2Authority === null) return { ok: false as const, reason: "version_mismatch" };
        return openDocV2Room(artifactId, tabId, userId, opened.value, docV2Authority);
      }
      const doc = new Y.Doc();
      const room: Room = {
        artifactId,
        tabId,
        doc,
        awareness: new Awareness(doc),
        clients: new Set(),
        lastFlushed: { text: opened.value.text, seq: opened.value.seq },
        baseline: "",
        conflict: null,
        pendingNodes: new Map<Y.XmlElement, PendingOrigin>(),
        authorId: userId,
        timer: null,
        flushing: Promise.resolve(),
        closing: false,
        mode: "v1",
      };
      doc.on("update", (update: Uint8Array, origin: unknown) => {
        if (origin === LOAD_ORIGIN || origin === INVALIDATE_ORIGIN) {
          for (const connection of room.clients) connection.sendUpdate(update);
          return;
        }
        if (isRoomConnection(origin)) room.authorId = origin.userId;
        for (const connection of room.clients) {
          if (connection !== origin) connection.sendUpdate(update);
        }
        schedule(room);
      });
      wireAwareness(room);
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

  function markConflict(room: Room, reason: string | null): void {
    room.conflict = reason;
  }

  function signalConflict(room: Room, reason: string): void {
    markConflict(room, reason);
    log(`[collab] conflict on ${room.artifactId}:${room.tabId}: ${reason}`);
  }

  function flush(room: Room): Promise<FlushOutcome> {
    const run = async (): Promise<FlushOutcome> => {
      try {
        if (room.conflict !== null) {
          const opened = await openDraft({
            store,
            artifactStore,
            artifactId: room.artifactId,
            tabId: room.tabId,
            now: now(),
          });
          if (!opened.ok) {
            log(`[collab] conflict retry of ${room.artifactId}:${room.tabId} skipped: ${opened.reason}`);
            return { status: "failed", reason: "conflict_pending", attempts: 0 };
          }
          if ("doc" in opened.value) return { status: "failed", reason: "version_mismatch", attempts: 0 };
          reconcile(room, opened.value.text, opened.value.seq);
          if (room.conflict !== null) {
            log(`[collab] flush of ${room.artifactId}:${room.tabId} skipped while a conflict is pending`);
            return { status: "failed", reason: "conflict_pending", attempts: 0 };
          }
        }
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
          markConflict(room, null);
          adoptFlushOutcome(room, text, outcome.text);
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

  function adoptFlushOutcome(room: Room, flushText: string, savedText: string): void {
    const docNow = markdownOf(room);
    let target = savedText;
    if (docNow !== savedText && docNow !== flushText) {
      const reconciled = mergeDocumentText({ base: flushText, mine: docNow, theirs: savedText });
      if (reconciled.status !== "clean") {
        signalConflict(room, reconciled.reason);
        return;
      }
      target = reconciled.text;
    }
    writeMarkdown(room, target, INVALIDATE_ORIGIN);
    if (markdownOf(room) !== room.baseline) schedule(room);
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
    if (room.mode === "v2") {
      await room.docV2?.processing.catch(() => undefined);
      if (room.clients.size > 0) {
        room.closing = false;
        return;
      }
      if (rooms.get(key) === room) rooms.delete(key);
      room.closing = false;
      room.doc.destroy();
      return;
    }
    room.lastFlushOutcome = await flush(room);
    if (room.clients.size > 0) {
      room.closing = false;
      return;
    }
    if (room.lastFlushOutcome.status === "failed") {
      signalConflict(room, room.lastFlushOutcome.reason);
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
      if (room.mode === "v2") {
        const opened = await openDraft({ store, artifactStore, artifactId, tabId, now: now() });
        if (!opened.ok) return { status: "unavailable", reason: opened.reason };
        if (!("doc" in opened.value)) return { status: "unavailable", reason: "version_mismatch" };
        const next: DocV2YState = {
          state: opened.value.doc,
          seq: opened.value.seq,
          digest: docV2Digest(opened.value.doc),
        };
        if (room.docV2 === undefined) return { status: "unavailable", reason: "doc_v2_state_missing" };
        if (next.seq < room.docV2.state.seq) return { status: "stale" };
        const changed = next.seq !== room.docV2.state.seq || next.digest !== room.docV2.state.digest;
        room.docV2.state = next;
        room.lastFlushed = { text: "", seq: next.seq };
        if (changed) writeDocV2YState(room.doc, next, INVALIDATE_ORIGIN);
        return { status: "adopted", text: "" };
      }
      if (room.conflict !== null) {
        const retry = await openDraft({ store, artifactStore, artifactId, tabId, now: now() });
        if (!retry.ok) {
          log(`[collab] cannot invalidate ${key}: ${retry.reason}`);
          return { status: "unavailable", reason: retry.reason };
        }
        if ("doc" in retry.value) return { status: "unavailable", reason: "version_mismatch" };
        const current = rooms.get(key);
        if (current !== room) return { status: "absent" };
        return reconcile(room, retry.value.text, retry.value.seq);
      }
      await flush(room);
      const opened = await openDraft({ store, artifactStore, artifactId, tabId, now: now() });
      if (!opened.ok) {
        log(`[collab] cannot invalidate ${key}: ${opened.reason}`);
        return { status: "unavailable", reason: opened.reason };
      }
      if ("doc" in opened.value) return { status: "unavailable", reason: "version_mismatch" };
      const current = rooms.get(key);
      if (current !== room) return { status: "absent" };
      if (markdownOf(room) !== room.baseline) return reconcile(room, opened.value.text, opened.value.seq);
      return adopt(room, opened.value.text, opened.value.seq);
    } catch (error) {
      log(`[collab] invalidation of ${key} threw: ${error instanceof Error ? error.name : "unknown error"}`);
      return { status: "unavailable", reason: "invalidation_threw" };
    }
  }

  function adopt(room: Room, remoteText: string, remoteSeq: number): InvalidateOutcome {
    if (remoteSeq < room.lastFlushed.seq) return { status: "stale" };
    room.lastFlushed = { text: remoteText, seq: remoteSeq };
    writeMarkdown(room, remoteText, INVALIDATE_ORIGIN);
    room.baseline = remoteText;
    markConflict(room, null);
    return { status: "adopted", text: remoteText };
  }

  function reconcile(room: Room, theirs: string, seq: number): InvalidateOutcome {
    if (seq < room.lastFlushed.seq) return { status: "stale" };
    const mine = markdownOf(room);
    const merge =
      mine === theirs
        ? { status: "clean" as const, text: mine }
        : mergeDocumentText({ base: room.lastFlushed.text, mine, theirs });
    if (merge.status !== "clean") {
      signalConflict(room, merge.reason);
      return { status: "conflict", reason: merge.reason };
    }
    const merged = merge.text;
    room.lastFlushed = { text: theirs, seq };
    writeMarkdown(room, merged, INVALIDATE_ORIGIN);
    room.baseline = theirs;
    markConflict(room, null);
    if (merged !== theirs) schedule(room);
    return { status: "reconciled", text: merged };
  }

  async function invalidateArtifact(artifactId: string): Promise<void> {
    const tabIds: string[] = [];
    for (const room of rooms.values()) if (room.artifactId === artifactId) tabIds.push(room.tabId);
    for (const tabId of tabIds) await invalidate(artifactId, tabId);
  }

  function broadcastArtifactTitle(artifactId: string, title: string): void {
    for (const room of rooms.values()) {
      if (room.artifactId !== artifactId || room.mode !== "v2") continue;
      for (const connection of room.clients) connection.sendTitle?.(title);
    }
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
      if (room.mode === "v2") {
        await room.docV2?.processing.catch(() => undefined);
        continue;
      }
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
      if (room.mode === "v2") {
        room.doc.destroy();
        continue;
      }
      markConflict(room, null);
      room.doc.destroy();
    }
  }

  const rejectedV2Ack = (
    request: { requestKey: string; artifactId: string; tabId: string },
    kind: string,
    reason: string,
  ): DocV2SyncAck => ({
    type: "ack",
    protocolVersion: DOC_V2_SYNC_PROTOCOL_VERSION,
    requestKey: request.requestKey,
    artifactId: request.artifactId,
    tabId: request.tabId,
    status: "rejected",
    kind,
    reason,
  });

  async function applyExternalDocV2(external: DocV2SyncExternalInput): Promise<DocV2SyncAck> {
    if (docV2Authority === null) {
      return rejectedV2Ack(external, "unavailable", "doc_v2_sync_unavailable");
    }
    return docV2Authority.applyExternal(external);
  }

  async function receiveDocV2Message(receive: {
    room: Room;
    transport: DocV2SyncTransport;
    message: DocV2SyncClientMessage;
  }): Promise<DocV2SyncAck | null> {
    const { room, transport, message } = receive;
    if (message.type === "hello") return null;
    if (room.mode !== "v2" || room.docV2 === undefined) {
      return rejectedV2Ack(message, "version_mismatch", "room_is_not_doc_v2");
    }
    if (message.artifactId !== room.artifactId) {
      return rejectedV2Ack(message, "validation", "artifact_mismatch");
    }
    if (message.tabId !== room.tabId) {
      return rejectedV2Ack(message, "validation", "tab_mismatch");
    }
    const v2 = room.docV2;
    const run = (): Promise<DocV2SyncAck> => v2.authority.applyRequest({ request: message, transport });
    const next = v2.processing.then(run, run);
    v2.processing = next.then(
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
    applyExternalDocV2,
    receiveDocV2Message,
  };
}

export function attachRoomsToDocumentWrites(rooms: Rooms): () => void {
  return onOperationsApplied((event) => {
    void rooms.invalidate(event.artifactId, event.tabId);
  });
}
