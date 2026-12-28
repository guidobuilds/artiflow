import {
  DOC_SYNC_MESSAGE_TYPE,
  DOC_SYNC_PROTOCOL_VERSION,
  docSyncAckSchema,
  docSyncOutboxSchema,
  docSyncTitleSchema,
  docSyncRequestSchema,
  type DocSyncAck,
  type DocSyncActor,
  type DocSyncBase,
  type DocSyncOutboxEntry,
  type DocSyncRequest,
  type DocSyncSaveStatus,
} from "@artiflow/contracts/document-sync";
import {
  docBasesMatch,
  docOperationBases,
  makeDocSyncedRequest,
  parseDocSyncOutbox,
  readDocYState,
  type DocYStateRead,
} from "@artiflow/domain/doc-sync";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from "y-protocols/awareness";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";

import { collabSocketUrl, presenceColor } from "./collab.ts";

const OPEN_READY_STATE = 1;
const SYNC_MESSAGE = 0;
const AWARENESS_MESSAGE = 1;

export type DocSyncOutboxStorage = {
  load: () => string | null;
  save: (raw: string) => void;
};

export type DocSyncSocket = {
  readyState: number;
  binaryType?: string;
  send: (data: Uint8Array) => void;
  close: (code?: number, reason?: string) => void;
  addEventListener?: (type: string, listener: (event: unknown) => void) => void;
  removeEventListener?: (type: string, listener: (event: unknown) => void) => void;
  onopen?: ((event: unknown) => void) | null;
  onmessage?: ((event: unknown) => void) | null;
  onclose?: ((event: unknown) => void) | null;
  onerror?: ((event: unknown) => void) | null;
};

export type DocSyncSocketConstructor = new (url: string) => DocSyncSocket;

export type DocSyncConnectionStatus = "offline" | "connecting" | "online";

export type DocSyncClientEvent =
  | { type: "connection"; status: DocSyncConnectionStatus }
  | { type: "status"; status: DocSyncSaveStatus }
  | { type: "ack"; ack: DocSyncAck; requestKey: string }
  | { type: "conflict"; ack: DocSyncAck; requestKey: string }
  | { type: "state"; state: DocYStateRead }
  | { type: "title"; title: string };

export type DocSyncClientInput = {
  origin: string;
  artifactId: string;
  tabId?: string;
  user: { id: string; name: string; kind?: "person" | "agent"; surface?: DocSyncActor["surface"] };
  sessionId?: string;
  incarnation?: string;
  storage?: DocSyncOutboxStorage;
  websocket?: unknown;
  autoReconnect?: boolean;
  reconnectDelayMs?: number;
  now?: () => number;
  randomId?: () => string;
};

export type DocSyncConflictResolution =
  | { action: "discard" }
  | { action: "rebase" }
  | { action: "replace"; operations: readonly unknown[]; bases?: readonly DocSyncBase[] };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

type SocketMessageEvent = { data: unknown };

const eventData = (event: unknown): SocketMessageEvent | null => {
  if (!isRecord(event)) return null;
  return { data: event.data };
};

const bytesOf = (data: unknown): Uint8Array | null => {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (Array.isArray(data)) return null;
  return null;
};

const defaultRandomId = (): string => {
  const cryptoApi = globalThis.crypto as
    { randomUUID?: () => string; getRandomValues?: (array: Uint8Array) => Uint8Array } | undefined;
  if (cryptoApi?.randomUUID !== undefined) return cryptoApi.randomUUID();
  if (cryptoApi?.getRandomValues === undefined) throw new Error("a secure random source is required");
  const bytes = new Uint8Array(12);
  cryptoApi.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
};

const defaultSocketConstructor = (): DocSyncSocketConstructor | undefined => {
  const candidate = (globalThis as { WebSocket?: unknown }).WebSocket;
  return typeof candidate === "function" ? (candidate as DocSyncSocketConstructor) : undefined;
};

const parseStoredOutbox = (raw: string | null): DocSyncOutboxEntry[] => {
  if (raw === null || raw === "") return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return [];
  }
  const direct = docSyncOutboxSchema.safeParse(parsed);
  if (direct.success) return direct.data;
  return parseDocSyncOutbox(parsed);
};

export class DocSyncClient {
  readonly doc: Y.Doc;
  readonly awareness: Awareness;
  readonly artifactId: string;
  readonly tabId: string;
  readonly user: DocSyncClientInput["user"];
  readonly sessionId: string;
  readonly incarnation: string;
  readonly url: string;

  private readonly SocketCtor: DocSyncSocketConstructor;
  private readonly storage: DocSyncOutboxStorage;
  private readonly autoReconnect: boolean;
  private readonly reconnectDelayMs: number;
  private readonly now: () => number;
  private readonly randomId: () => string;
  private socket: DocSyncSocket | null = null;
  private entries: DocSyncOutboxEntry[] = [];
  private readonly listeners = new Set<(event: DocSyncClientEvent) => void>();
  private readonly syncWaiters = new Set<{ resolve: () => void; reject: (error: Error) => void }>();
  private readonly seqByTab = new Map<string, number>();
  private readonly sentOnConnection = new Set<string>();
  private connectionStatus: DocSyncConnectionStatus = "offline";
  private synced = false;
  private helloAdopted = false;
  private stopped = false;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(input: DocSyncClientInput) {
    this.artifactId = input.artifactId;
    this.tabId = input.tabId ?? "main";
    this.user = input.user;
    this.sessionId = input.sessionId ?? `s_${defaultRandomId()}`;
    this.incarnation = input.incarnation ?? `i_${defaultRandomId()}`;
    this.url = collabSocketUrl(input.origin, input.artifactId, this.tabId);
    const socketCtor = input.websocket ?? defaultSocketConstructor();
    if (socketCtor === undefined) throw new Error("a WebSocket constructor is required for document sync");
    this.SocketCtor = socketCtor as DocSyncSocketConstructor;
    this.autoReconnect = input.autoReconnect ?? false;
    this.reconnectDelayMs = input.reconnectDelayMs ?? 50;
    this.now = input.now ?? ((): number => Date.now());
    this.randomId = input.randomId ?? defaultRandomId;
    let memory = "";
    this.storage =
      input.storage ??
      ({
        load: (): string | null => (memory === "" ? null : memory),
        save: (raw: string): void => {
          memory = raw;
        },
      } as DocSyncOutboxStorage);
    this.doc = new Y.Doc();
    this.awareness = new Awareness(this.doc);
    this.awareness.setLocalState({
      user: { id: this.user.id, name: this.user.name },
      doc: {
        kind: this.user.kind ?? "person",
        surface: this.user.surface ?? "web",
        artifactId: this.artifactId,
        tabId: this.tabId,
        color: presenceColor(this.user.id),
      },
    });
    this.awareness.on("update", (_changes: unknown, origin: string) => {
      if (origin === "local") this.sendAwareness();
    });
    this.entries = parseStoredOutbox(this.storage.load());
    for (const entry of this.entries) {
      for (const tab of entry.request.bases) {
        const current = this.seqByTab.get(tab.tabId) ?? 0;
        if (tab.seq > current) this.seqByTab.set(tab.tabId, tab.seq);
      }
    }
    this.doc.on("update", (_update: Uint8Array, origin: unknown) => {
      if (origin === "remote") {
        const read = readDocYState(this.doc);
        this.emit({ type: "state", state: read });
        if (read.ok) {
          const current = this.seqByTab.get(this.tabId) ?? 0;
          if (read.value.seq > current) this.seqByTab.set(this.tabId, read.value.seq);
          this.markSynced();
        }
      }
    });
  }

  setLocalPresence(
    presence: {
      cursor?: { nodeId: string; offset: number } | null;
      selection?: {
        anchorNodeId: string;
        anchorOffset: number;
        headNodeId: string;
        headOffset: number;
      } | null;
    } | null,
  ): void {
    const current = this.awareness.getLocalState();
    const base =
      typeof current === "object" && current !== null
        ? (current as Record<string, unknown>)
        : ({} as Record<string, unknown>);
    const doc = typeof base.doc === "object" && base.doc !== null ? { ...(base.doc as Record<string, unknown>) } : {};
    if (presence === null || presence.cursor === undefined || presence.cursor === null) delete doc.cursor;
    else doc.cursor = presence.cursor;
    if (presence === null || presence.selection === undefined || presence.selection === null) delete doc.selection;
    else doc.selection = presence.selection;
    this.awareness.setLocalState({ ...base, doc });
  }

  private actor(): DocSyncActor {
    return {
      authorId: this.user.id,
      authorKind: this.user.kind ?? "person",
      surface: this.user.surface ?? "web",
      sessionId: this.sessionId,
      incarnation: this.incarnation,
    };
  }

  private emit(event: DocSyncClientEvent): void {
    for (const listener of this.listeners) listener(event);
  }

  private setConnection(status: DocSyncConnectionStatus): void {
    if (this.connectionStatus === status) return;
    this.connectionStatus = status;
    this.emit({ type: "connection", status });
  }

  private persist(): void {
    this.storage.save(JSON.stringify(this.entries));
  }

  private markSynced(): void {
    if (this.synced) return;
    this.synced = true;
    for (const waiter of this.syncWaiters) waiter.resolve();
    this.syncWaiters.clear();
  }

  private lastSaveStatus: DocSyncSaveStatus | null = null;

  private emitSaveStatus(): void {
    const status = this.saveStatus();
    if (this.lastSaveStatus === status) return;
    this.lastSaveStatus = status;
    this.emit({ type: "status", status });
  }

  subscribe(listener: (event: DocSyncClientEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  connection(): DocSyncConnectionStatus {
    return this.connectionStatus;
  }

  online(): boolean {
    return this.connectionStatus === "online";
  }

  saveStatus(): DocSyncSaveStatus {
    if (this.entries.some((entry) => entry.state === "conflict")) return "conflict";
    if (this.entries.length > 0) return "unconfirmed";
    return "saved";
  }

  outbox(): DocSyncOutboxEntry[] {
    return JSON.parse(JSON.stringify(this.entries)) as DocSyncOutboxEntry[];
  }

  conflictOf(requestKey: string): DocSyncAck | null {
    const entry = this.entries.find((candidate) => candidate.request.requestKey === requestKey);
    if (entry === undefined || entry.state !== "conflict") return null;
    return entry.ack ?? null;
  }

  yState(): DocYStateRead {
    return readDocYState(this.doc);
  }

  knownSeq(tabId = this.tabId): number {
    const acknowledged = this.seqByTab.get(tabId) ?? 0;
    if (tabId !== this.tabId) return acknowledged;
    const read = readDocYState(this.doc);
    if (!read.ok) return acknowledged;
    return Math.max(acknowledged, read.value.seq);
  }

  waitForSync(timeoutMs = 4000): Promise<void> {
    if (this.synced) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const waiter = {
        resolve: (): void => {
          clearTimeout(timer);
          resolve();
        },
        reject: (error: Error): void => {
          clearTimeout(timer);
          reject(error);
        },
      };
      const timer = setTimeout(() => {
        this.syncWaiters.delete(waiter);
        reject(new Error("timed out waiting for document sync"));
      }, timeoutMs);
      this.syncWaiters.add(waiter);
    });
  }

  private onSocket(type: string, listener: (event: unknown) => void): void {
    const socket = this.socket;
    if (socket === null) return;
    if (typeof socket.addEventListener === "function") socket.addEventListener(type, listener);
    else if (type === "open") socket.onopen = listener;
    else if (type === "message") socket.onmessage = listener;
    else if (type === "close") socket.onclose = listener;
    else if (type === "error") socket.onerror = listener;
  }

  private sendBytes(bytes: Uint8Array): void {
    const socket = this.socket;
    if (socket === null || socket.readyState !== OPEN_READY_STATE) return;
    socket.send(bytes);
  }

  private sendDocMessage(message: unknown): void {
    const payload = new TextEncoder().encode(JSON.stringify(message));
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, DOC_SYNC_MESSAGE_TYPE);
    encoding.writeVarUint8Array(encoder, payload);
    this.sendBytes(encoding.toUint8Array(encoder));
  }

  private sendRequest(request: DocSyncRequest): void {
    this.sendDocMessage(request);
  }

  private sendAwareness(): void {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, AWARENESS_MESSAGE);
    encoding.writeVarUint8Array(encoder, encodeAwarenessUpdate(this.awareness, [this.doc.clientID]));
    this.sendBytes(encoding.toUint8Array(encoder));
  }

  private sendSyncStepOne(): void {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, SYNC_MESSAGE);
    syncProtocol.writeSyncStep1(encoder, this.doc);
    this.sendBytes(encoding.toUint8Array(encoder));
  }

  private sendPending(): void {
    if (!this.helloAdopted) return;
    for (const entry of this.entries) {
      if (entry.state !== "pending") continue;
      if (this.sentOnConnection.has(entry.request.requestKey)) continue;
      this.sentOnConnection.add(entry.request.requestKey);
      this.sendRequest(entry.request);
    }
  }

  private handleAck(raw: unknown): void {
    const parsed = docSyncAckSchema.safeParse(raw);
    if (!parsed.success) return;
    const ack = parsed.data;
    const index = this.entries.findIndex((entry) => entry.request.requestKey === ack.requestKey);
    if (index < 0) {
      this.emit({ type: "ack", ack, requestKey: ack.requestKey });
      return;
    }
    const entry = this.entries[index] as DocSyncOutboxEntry;
    if (ack.status === "applied") {
      this.entries.splice(index, 1);
      for (const tab of ack.tabs) {
        const current = this.seqByTab.get(tab.tabId) ?? 0;
        if (tab.seq > current) this.seqByTab.set(tab.tabId, tab.seq);
      }
      this.persist();
      this.emit({ type: "ack", ack, requestKey: ack.requestKey });
      this.emitSaveStatus();
      return;
    }
    entry.state = "conflict";
    entry.ack = ack;
    this.persist();
    this.emit({ type: "ack", ack, requestKey: ack.requestKey });
    this.emit({ type: "conflict", ack, requestKey: ack.requestKey });
    this.emitSaveStatus();
  }

  private handleMessage(event: unknown): void {
    const envelope = eventData(event);
    if (envelope === null) return;
    const bytes = bytesOf(envelope.data);
    if (bytes === null) return;
    const decoder = decoding.createDecoder(bytes);
    let messageType: number;
    try {
      messageType = decoding.readVarUint(decoder);
    } catch {
      return;
    }
    if (messageType === SYNC_MESSAGE) {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, SYNC_MESSAGE);
      syncProtocol.readSyncMessage(decoder, encoder, this.doc, "remote");
      if (encoding.length(encoder) > 1) this.sendBytes(encoding.toUint8Array(encoder));
      const read = readDocYState(this.doc);
      if (read.ok) this.markSynced();
      return;
    }
    if (messageType === AWARENESS_MESSAGE) {
      const update = decoding.readVarUint8Array(decoder);
      applyAwarenessUpdate(this.awareness, update, "remote");
      return;
    }
    if (messageType === DOC_SYNC_MESSAGE_TYPE) {
      const payload = new TextDecoder().decode(decoding.readVarUint8Array(decoder));
      let raw: unknown;
      try {
        raw = JSON.parse(payload) as unknown;
      } catch {
        return;
      }
      const title = docSyncTitleSchema.safeParse(raw);
      if (title.success) {
        if (title.data.artifactId === this.artifactId) this.emit({ type: "title", title: title.data.title });
        return;
      }
      this.handleAck(raw);
    }
  }

  private scheduleReconnect(): void {
    if (!this.autoReconnect || this.stopped || this.reconnectTimer !== null) return;
    const delay = Math.min(this.reconnectDelayMs * 2 ** this.reconnectAttempt, 30_000);
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.stopped && this.socket === null) this.connect({ background: true });
    }, delay);
    const timer = this.reconnectTimer as { unref?: () => void };
    timer.unref?.();
  }

  private onSocketClosed(): void {
    const wasSynced = this.synced;
    this.synced = false;
    this.helloAdopted = false;
    this.socket = null;
    this.sentOnConnection.clear();
    this.setConnection("offline");
    if (!wasSynced) {
      for (const waiter of this.syncWaiters) waiter.reject(new Error("connection closed before sync"));
      this.syncWaiters.clear();
    }
    this.scheduleReconnect();
  }

  connect(options: { background?: boolean } = {}): void {
    if (this.stopped) this.stopped = false;
    if (this.socket !== null) return;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (options.background === true) {
      this.setConnection("offline");
    } else {
      this.reconnectAttempt = 0;
      this.setConnection("connecting");
    }
    const socket = new this.SocketCtor(this.url);
    this.socket = socket;
    try {
      socket.binaryType = "arraybuffer";
    } catch {
      return;
    }
    this.onSocket("open", () => {
      if (this.socket !== socket) return;
      this.reconnectAttempt = 0;
      this.setConnection("online");
      this.sendSyncStepOne();
      this.sendAwareness();
      this.sendDocMessage({
        type: "hello",
        protocolVersion: DOC_SYNC_PROTOCOL_VERSION,
        sessionId: this.sessionId,
        incarnation: this.incarnation,
      });
      this.helloAdopted = true;
      this.sendPending();
    });
    this.onSocket("message", (event) => {
      if (this.socket !== socket) return;
      this.handleMessage(event);
    });
    this.onSocket("close", () => {
      if (this.socket !== socket) return;
      this.onSocketClosed();
    });
    this.onSocket("error", () => {
      if (this.socket !== socket) return;
      try {
        socket.close();
      } catch {
        this.onSocketClosed();
      }
    });
  }

  disconnect(): void {
    this.stopped = true;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const socket = this.socket;
    this.socket = null;
    this.synced = false;
    this.helloAdopted = false;
    this.sentOnConnection.clear();
    if (socket !== null) {
      try {
        socket.close();
      } catch {
        return;
      }
    }
    this.setConnection("offline");
  }

  dropConnection(): void {
    const socket = this.socket;
    if (socket !== null) {
      try {
        socket.close();
      } catch {
        this.onSocketClosed();
      }
    }
  }

  reconnect(): void {
    this.stopped = false;
    const socket = this.socket;
    this.socket = null;
    this.synced = false;
    this.helloAdopted = false;
    this.sentOnConnection.clear();
    if (socket !== null) {
      try {
        socket.close();
      } catch {
        return;
      }
    }
    this.setConnection("offline");
    this.connect();
  }

  close(): void {
    this.disconnect();
    this.listeners.clear();
    this.doc.destroy();
    this.awareness.destroy();
  }

  flushPending(): void {
    this.sentOnConnection.clear();
    this.sendPending();
  }

  private requestKey(): string {
    const suffix = this.randomId();
    return `sync:${suffix}`;
  }

  enqueueDocumentOperations(
    operations: readonly unknown[],
    options: { tabId?: string; bases?: readonly DocSyncBase[] } = {},
  ): string {
    const derived = docOperationBases(operations);
    if (!derived.ok) throw new Error(derived.reason);
    const bases = options.bases ?? derived.bases;
    if (!docBasesMatch(bases, derived.bases)) throw new Error("bases_mismatch");
    const request = makeDocSyncedRequest({
      requestKey: this.requestKey(),
      artifactId: this.artifactId,
      tabId: options.tabId ?? this.tabId,
      actor: this.actor(),
      operations,
      bases,
    });
    const parsed = docSyncRequestSchema.safeParse(request);
    if (!parsed.success) throw new Error("invalid_sync_request");
    const entry: DocSyncOutboxEntry = {
      request: parsed.data,
      createdAt: new Date(this.now()).toISOString(),
      state: "pending",
    };
    this.entries.push(entry);
    this.persist();
    this.emitSaveStatus();
    this.sendPending();
    return entry.request.requestKey;
  }

  enqueueTabOperations(operations: readonly unknown[], options: { tabId?: string; baseSeq?: number } = {}): string {
    const tabId = options.tabId ?? this.tabId;
    const baseSeq = options.baseSeq ?? this.knownSeq(tabId);
    return this.enqueueDocumentOperations(
      [
        {
          kind: "tab_batch",
          tabId,
          baseSeq,
          operations: [...operations],
        },
      ],
      { tabId },
    );
  }

  resolveConflict(requestKey: string, resolution: DocSyncConflictResolution): string | null {
    const index = this.entries.findIndex((entry) => entry.request.requestKey === requestKey);
    if (index < 0) return null;
    const entry = this.entries[index] as DocSyncOutboxEntry;
    if (resolution.action === "discard") {
      this.entries.splice(index, 1);
      this.persist();
      this.emitSaveStatus();
      return null;
    }
    let operations: readonly unknown[];
    if (resolution.action === "replace") {
      operations = resolution.operations;
    } else {
      const ack = entry.ack;
      const currentSeq =
        ack?.status === "conflict" && ack.currentSeq !== undefined
          ? ack.currentSeq
          : this.knownSeq(entry.request.tabId);
      const rebased: unknown[] = [];
      for (const raw of entry.request.operations) {
        if (
          isRecord(raw) &&
          raw.kind === "tab_batch" &&
          raw.tabId === entry.request.tabId &&
          Array.isArray(raw.operations)
        ) {
          rebased.push({ ...raw, baseSeq: currentSeq });
        } else {
          throw new Error("cannot_rebase_operation");
        }
      }
      operations = rebased;
    }
    const derived = docOperationBases(operations);
    if (!derived.ok) throw new Error(derived.reason);
    const bases = resolution.action === "replace" && resolution.bases !== undefined ? resolution.bases : derived.bases;
    if (!docBasesMatch(bases, derived.bases)) throw new Error("bases_mismatch");
    const nextRequest = makeDocSyncedRequest({
      requestKey: this.requestKey(),
      artifactId: this.artifactId,
      tabId: entry.request.tabId,
      actor: this.actor(),
      operations,
      bases,
    });
    const parsed = docSyncRequestSchema.safeParse(nextRequest);
    if (!parsed.success) throw new Error("invalid_sync_request");
    this.entries.splice(index, 1);
    const nextEntry: DocSyncOutboxEntry = {
      request: parsed.data,
      createdAt: new Date(this.now()).toISOString(),
      state: "pending",
    };
    this.entries.push(nextEntry);
    this.persist();
    this.emitSaveStatus();
    this.sendPending();
    return nextEntry.request.requestKey;
  }
}

export function createDocSyncClient(input: DocSyncClientInput): DocSyncClient {
  return new DocSyncClient(input);
}
