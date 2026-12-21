import { validateDocV2State, type DocV2State } from "@artiflow/domain/doc-v2";
import { applyDocV2Operations, type DocV2TabOperation } from "@artiflow/domain/doc-v2-operations";
import type { DocV2SyncAck, DocV2SyncOutboxEntry } from "@artiflow/contracts/document-sync";
import {
  applyDocV2ConflictDrafts,
  docV2NodesEqual,
  extractDocV2BlockText,
  findDocV2NodeById,
  mergeDocV2States,
  resolveDocV2ConflictsKeepBoth,
  stripDocV2ConflictDrafts,
  type DocV2CollabConflict,
} from "@artiflow/domain/doc-v2-collab";
import { diffDocV2States, docV2StatesSemanticallyEqual } from "@artiflow/domain/doc-v2-editor";
import type { DocV2YStateRead } from "@artiflow/domain/doc-v2-sync";
import type { DocV2SyncConflictResolution } from "../doc-v2-sync-client.ts";
import type { DocV2ServerConnection } from "./doc-v2-sync-state.ts";

export type DocV2CoordinatorTransport = {
  outbox: () => readonly DocV2SyncOutboxEntry[];
  yState: () => DocV2YStateRead;
  enqueueTabOperations: (
    operations: readonly DocV2TabOperation[],
    options?: { tabId?: string; baseSeq?: number },
  ) => string;
  resolveConflict: (requestKey: string, resolution: DocV2SyncConflictResolution) => string | null;
};

export type DocV2DraftSnapshot = {
  baseState: DocV2State;
  localSyncState: DocV2State;
  conflicts: DocV2CollabConflict[];
};

export type DocV2DraftStore = {
  load: () => DocV2DraftSnapshot | null;
  save: (snapshot: DocV2DraftSnapshot) => void;
  clear: () => void;
};

export type DocV2CoordinatorSnapshot = {
  connection: DocV2ServerConnection;
  conflicts: readonly DocV2CollabConflict[];
  hasConflict: boolean;
  localPending: boolean;
  queuedPending: boolean;
  rejected: boolean;
  rejectedReason: string | null;
  preparationError: string | null;
  localState: DocV2State;
  serverSeq: number;
  synced: boolean;
};

export type DocV2CoordinatorOptions = {
  tabId: string;
  transport: DocV2CoordinatorTransport;
  initial: DocV2State;
  initialSeq: number;
  mintNodeId?: () => string;
  draftStore?: DocV2DraftStore;
  quietDelayMs?: number;
  maxWaitMs?: number;
  onEditorState: (state: DocV2State, reason: "remote" | "conflict-resolution" | "hydrate") => void;
  onChange: () => void;
  onNotice: (text: string) => void;
  onRejected?: (ack: Extract<DocV2SyncAck, { status: "rejected" }>) => void;
};

export class DocV2SyncCoordinator {
  private readonly tabId: string;
  private readonly transport: DocV2CoordinatorTransport;
  private readonly mintNodeId?: () => string;
  private readonly draftStore?: DocV2DraftStore;
  private readonly onEditorState: DocV2CoordinatorOptions["onEditorState"];
  private readonly onChange: () => void;
  private readonly onNotice: (text: string) => void;
  private readonly onRejected?: DocV2CoordinatorOptions["onRejected"];
  private readonly quietDelayMs: number;
  private readonly maxWaitMs: number;
  private serverState: DocV2State;
  private serverSeq: number;
  private baseState: DocV2State;
  private localSyncState: DocV2State;
  private editorState: DocV2State;
  private conflicts: DocV2CollabConflict[] = [];
  private readonly pendingMeta = new Map<string, { baseState: DocV2State; targetState: DocV2State }>();
  private queuedTarget: DocV2State | null = null;
  private queuedBaseSeq: number | null = null;
  private localHold = false;
  private rejected = false;
  private rejectedReason: string | null = null;
  private preparationError: string | null = null;
  private connection: DocV2ServerConnection = "connecting";
  private quietTimer: ReturnType<typeof setTimeout> | null = null;
  private maxTimer: ReturnType<typeof setTimeout> | null = null;
  private busy = false;
  private disposed = false;
  private waitingForRemoteSeq: number | null = null;

  constructor(options: DocV2CoordinatorOptions) {
    this.tabId = options.tabId;
    this.transport = options.transport;
    this.mintNodeId = options.mintNodeId;
    this.draftStore = options.draftStore;
    this.onEditorState = options.onEditorState;
    this.onChange = options.onChange;
    this.onNotice = options.onNotice;
    this.onRejected = options.onRejected;
    this.quietDelayMs = options.quietDelayMs ?? 320;
    this.maxWaitMs = options.maxWaitMs ?? 4000;
    this.serverState = options.initial;
    this.serverSeq = options.initialSeq;
    this.baseState = options.initial;
    this.localSyncState = options.initial;
    this.editorState = options.initial;
  }

  editorSnapshot(): DocV2State {
    return this.editorState;
  }

  currentConflicts(): readonly DocV2CollabConflict[] {
    return this.conflicts;
  }

  snapshot(): DocV2CoordinatorSnapshot {
    const queuedPending = this.transport.outbox().length > 0;
    const localPending =
      this.localHold ||
      this.conflicts.length > 0 ||
      !docV2StatesSemanticallyEqual(this.localSyncState, this.serverState) ||
      queuedPending;
    return {
      connection: this.connection,
      conflicts: this.conflicts,
      hasConflict: this.conflicts.length > 0,
      localPending,
      queuedPending,
      rejected: this.rejected,
      rejectedReason: this.rejectedReason,
      preparationError: this.preparationError,
      localState: this.editorState,
      serverSeq: this.serverSeq,
      synced: !localPending && !queuedPending && this.conflicts.length === 0,
    };
  }

  hydrateDraft(draft: DocV2DraftSnapshot | null): void {
    if (draft === null) return;
    if (!this.validState(draft.baseState) || !this.validState(draft.localSyncState)) return;
    this.baseState = draft.baseState;
    this.localSyncState = draft.localSyncState;
    this.conflicts = draft.conflicts;
    this.integrateAgainstBase(this.serverState, this.serverSeq, false);
    this.syncDraftStorage();
  }

  hydrateOutbox(entries: readonly DocV2SyncOutboxEntry[]): void {
    if (entries.length === 0) {
      this.discardOutbox();
      return;
    }
    let state = this.serverState;
    let applied = 0;
    for (const entry of entries) {
      let next = state;
      let failed = false;
      for (const raw of entry.request.operations) {
        if (typeof raw !== "object" || raw === null) continue;
        const operation = raw as { kind?: unknown; tabId?: unknown; operations?: unknown };
        if (operation.kind !== "tab_batch" || operation.tabId !== this.tabId || !Array.isArray(operation.operations)) {
          continue;
        }
        const replay = applyDocV2Operations(next, operation.operations as DocV2TabOperation[], { tabId: this.tabId });
        if (!replay.ok) {
          failed = true;
          break;
        }
        next = replay.value.state;
      }
      if (failed) continue;
      state = next;
      applied += 1;
    }
    if (applied > 0) {
      this.localSyncState = state;
      this.editorState = state;
      this.baseState = this.serverState;
      this.onEditorState(state, "hydrate");
    }
    this.discardOutbox();
    if (applied > 0) this.scheduleFlush();
  }

  dispose(): void {
    this.disposed = true;
    this.clearTimers();
  }

  handleConnection(status: DocV2ServerConnection): void {
    this.connection = status;
    if (status === "online" && this.waitingForRemoteSeq === null) this.scheduleFlush();
    this.onChange();
  }

  handleStateEvent(read: DocV2YStateRead): void {
    if (this.disposed || !read.ok) return;
    if (this.waitingForRemoteSeq !== null && read.value.seq < this.waitingForRemoteSeq) {
      this.onChange();
      return;
    }
    this.waitingForRemoteSeq = null;
    const changed = this.applyRemote(read.value.state, read.value.seq, true);
    if (changed) this.runFlush("event");
  }

  handleAck(ack: DocV2SyncAck): void {
    if (this.disposed) return;
    if (ack.status === "rejected") {
      this.rejected = true;
      this.rejectedReason = ack.reason;
      this.discardOutbox();
      this.onRejected?.(ack);
      this.onNotice(`The server refused the change (${ack.reason}).`);
      this.onChange();
      this.syncDraftStorage();
      return;
    }
    if (ack.status !== "applied") return;
    const meta = this.pendingMeta.get(ack.requestKey);
    this.pendingMeta.delete(ack.requestKey);
    if (meta === undefined) {
      this.runFlush("event");
      return;
    }
    const ackSeq = ack.tabs.find((tab) => tab.tabId === this.tabId)?.seq;
    const y = this.transport.yState();
    this.baseState = meta.targetState;
    if (
      y.ok &&
      ((ackSeq !== undefined && y.value.seq > ackSeq) || !docV2StatesSemanticallyEqual(y.value.state, meta.targetState))
    ) {
      this.serverState = meta.targetState;
      this.serverSeq = ackSeq ?? this.serverSeq + 1;
      this.applyRemote(y.value.state, y.value.seq, true);
    } else {
      this.serverState = meta.targetState;
      this.serverSeq = ackSeq ?? this.serverSeq + 1;
    }
    if (this.transport.outbox().length === 0) {
      this.queuedTarget = null;
      this.queuedBaseSeq = null;
    }
    this.runFlush("event");
  }

  handleConflict(ack: Extract<DocV2SyncAck, { status: "conflict" | "rejected" }>): void {
    if (this.disposed || ack.status === "rejected") return;
    const expectedSeq = ack.currentSeq ?? null;
    this.discardOutbox();
    this.pendingMeta.clear();
    this.queuedTarget = null;
    this.queuedBaseSeq = null;
    const y = this.transport.yState();
    if (y.ok && (expectedSeq === null || y.value.seq >= expectedSeq)) {
      this.waitingForRemoteSeq = null;
      const changed = this.applyRemote(y.value.state, y.value.seq, true);
      if (changed) this.runFlush("event");
      return;
    }
    this.waitingForRemoteSeq = expectedSeq;
    this.onChange();
  }

  syncFromEditor(editorState: DocV2State): boolean {
    if (this.disposed) return false;
    this.editorState = editorState;
    if (this.conflicts.length > 0) {
      const stripped = stripDocV2ConflictDrafts({
        editorState,
        syncState: this.localSyncState,
        conflicts: this.conflicts,
        tabId: this.tabId,
      });
      if (!stripped.ok) {
        this.onNotice(`This edit could not be separated from the conflict (${stripped.reason}).`);
        return false;
      }
      this.localSyncState = stripped.value.syncState;
      this.conflicts = stripped.value.conflicts;
    } else {
      this.localSyncState = editorState;
    }
    this.rejected = false;
    this.rejectedReason = null;
    this.localHold = true;
    this.scheduleFlush();
    this.syncDraftStorage();
    this.onChange();
    return true;
  }

  retryRejected(): void {
    this.rejected = false;
    this.rejectedReason = null;
    this.preparationError = null;
    this.scheduleFlush();
    this.onChange();
  }

  resolveKeepBoth(): boolean {
    if (this.conflicts.length === 0) return false;
    const resolved = resolveDocV2ConflictsKeepBoth({
      state: this.localSyncState,
      conflicts: this.conflicts,
      tabId: this.tabId,
      ...(this.mintNodeId === undefined ? {} : { mintNodeId: this.mintNodeId }),
    });
    if (!resolved.ok) {
      this.onNotice(`Could not keep both versions (${resolved.reason}).`);
      return false;
    }
    this.conflicts = [];
    this.localSyncState = resolved.value;
    this.editorState = resolved.value;
    this.rejected = false;
    this.rejectedReason = null;
    this.localHold = false;
    this.onEditorState(resolved.value, "conflict-resolution");
    this.syncDraftStorage();
    this.onChange();
    this.runFlush("manual");
    return true;
  }

  flushNow(quiet = true): void {
    if (this.disposed) return;
    this.runFlush(quiet ? "manual" : "max");
  }

  private validState(state: DocV2State): boolean {
    return validateDocV2State(state, { tabId: this.tabId }).ok;
  }

  private clearTimers(): void {
    if (this.quietTimer !== null) {
      clearTimeout(this.quietTimer);
      this.quietTimer = null;
    }
    if (this.maxTimer !== null) {
      clearTimeout(this.maxTimer);
      this.maxTimer = null;
    }
  }

  private scheduleFlush(): void {
    if (this.disposed) return;
    if (this.quietTimer !== null) clearTimeout(this.quietTimer);
    this.quietTimer = setTimeout(() => {
      this.quietTimer = null;
      this.runFlush("quiet");
    }, this.quietDelayMs);
    if (this.maxTimer === null) {
      this.maxTimer = setTimeout(() => {
        this.maxTimer = null;
        this.runFlush("max");
      }, this.maxWaitMs);
    }
  }

  private discardOutbox(): void {
    for (const entry of this.transport.outbox()) {
      this.transport.resolveConflict(entry.request.requestKey, { action: "discard" });
    }
  }

  private syncDraftStorage(): void {
    if (this.draftStore === undefined) return;
    if (this.conflicts.length === 0 && docV2StatesSemanticallyEqual(this.localSyncState, this.serverState)) {
      this.draftStore.clear();
      return;
    }
    this.draftStore.save({
      baseState: this.baseState,
      localSyncState: this.localSyncState,
      conflicts: this.conflicts,
    });
  }

  private integrateAgainstBase(remote: DocV2State, seq: number, emitEditor: boolean): boolean {
    const previousEditor = this.editorState;
    const merged = mergeDocV2States({
      base: this.baseState,
      local: this.localSyncState,
      remote,
      tabId: this.tabId,
    });
    if (!merged.ok) {
      this.onNotice(`Remote changes could not be merged (${merged.reason}).`);
      return false;
    }
    const mergedSync = merged.value.remotePreference;
    const existing = new Map(this.conflicts.map((conflict) => [conflict.nodeId, conflict]));
    const nextConflicts: DocV2CollabConflict[] = [];
    for (const conflict of this.conflicts) {
      const located = findDocV2NodeById(mergedSync, conflict.nodeId);
      if (located === null) {
        nextConflicts.push({
          ...conflict,
          remote: null,
          remoteText: "",
          remoteIndex: null,
          localIndex: null,
        });
        continue;
      }
      if (conflict.local !== null && docV2NodesEqual(conflict.local, located.node)) {
        continue;
      }
      nextConflicts.push({
        ...conflict,
        remote: located.node,
        remoteText: extractDocV2BlockText(located.node),
        remoteIndex: located.index,
        localIndex: conflict.localIndex,
      });
    }
    for (const conflict of merged.value.conflicts) {
      if (!existing.has(conflict.nodeId)) nextConflicts.push(conflict);
    }
    this.conflicts = nextConflicts;
    this.localSyncState = mergedSync;
    this.baseState = remote;
    this.serverState = remote;
    this.serverSeq = seq;
    let nextEditor = mergedSync;
    if (this.conflicts.length > 0) {
      const overlaid = applyDocV2ConflictDrafts({
        state: mergedSync,
        conflicts: this.conflicts,
        tabId: this.tabId,
      });
      if (overlaid.ok) nextEditor = overlaid.value;
      else this.onNotice(`Conflict drafts could not be overlaid (${overlaid.reason}).`);
    }
    this.editorState = nextEditor;
    if (emitEditor && !docV2StatesSemanticallyEqual(previousEditor, nextEditor)) {
      this.onEditorState(nextEditor, "remote");
    }
    this.discardOutbox();
    this.pendingMeta.clear();
    this.queuedTarget = null;
    this.queuedBaseSeq = null;
    this.syncDraftStorage();
    this.onChange();
    return true;
  }

  private applyRemote(remote: DocV2State, seq: number, emitEditor: boolean): boolean {
    if (docV2StatesSemanticallyEqual(remote, this.serverState) && seq === this.serverSeq) return false;
    const matched = [...this.pendingMeta.values()].some((meta) =>
      docV2StatesSemanticallyEqual(meta.targetState, remote),
    );
    if (matched) {
      this.baseState = remote;
      this.serverState = remote;
      this.serverSeq = seq;
      this.discardOutbox();
      this.pendingMeta.clear();
      this.queuedTarget = null;
      this.queuedBaseSeq = null;
      this.onChange();
      return true;
    }
    return this.integrateAgainstBase(remote, seq, emitEditor);
  }

  private refreshRemote(): void {
    const y = this.transport.yState();
    if (!y.ok) return;
    if (y.value.seq !== this.serverSeq || !docV2StatesSemanticallyEqual(y.value.state, this.serverState)) {
      this.applyRemote(y.value.state, y.value.seq, true);
    }
  }

  private runFlush(reason: "quiet" | "max" | "event" | "manual"): void {
    if (this.disposed || this.busy) return;
    this.clearTimers();
    this.busy = true;
    try {
      if (reason !== "event") this.refreshRemote();
      if (this.waitingForRemoteSeq !== null) return;
      if (this.rejected) return;
      const diff = diffDocV2States(this.serverState, this.localSyncState, { tabId: this.tabId });
      if (!diff.ok) {
        const nextError = diff.reason;
        if (this.preparationError !== nextError) {
          this.preparationError = nextError;
          this.onChange();
        }
        return;
      }
      if (this.preparationError !== null) this.preparationError = null;
      if (diff.operations.length === 0) {
        if (this.transport.outbox().length > 0) this.discardOutbox();
        this.pendingMeta.clear();
        this.queuedTarget = null;
        this.queuedBaseSeq = null;
        this.localHold = false;
        this.syncDraftStorage();
        this.onChange();
        return;
      }
      const alreadyQueued =
        this.queuedTarget !== null &&
        this.queuedBaseSeq === this.serverSeq &&
        docV2StatesSemanticallyEqual(this.queuedTarget, this.localSyncState) &&
        this.transport.outbox().length > 0;
      if (!alreadyQueued) {
        this.discardOutbox();
        this.pendingMeta.clear();
        let running = this.serverState;
        let chunkIndex = 0;
        for (let offset = 0; offset < diff.operations.length; offset += 50) {
          const chunk = diff.operations.slice(offset, offset + 50);
          const applied = applyDocV2Operations(running, chunk, { tabId: this.tabId });
          if (!applied.ok) {
            const nextError = applied.error.reason;
            if (this.preparationError !== nextError) {
              this.preparationError = nextError;
              this.onChange();
            }
            return;
          }
          const targetState = applied.value.state;
          const baseSeq = this.serverSeq + chunkIndex;
          const key = this.transport.enqueueTabOperations(chunk, { tabId: this.tabId, baseSeq });
          this.pendingMeta.set(key, { baseState: running, targetState });
          running = targetState;
          chunkIndex += 1;
        }
        this.queuedTarget = this.localSyncState;
        this.queuedBaseSeq = this.serverSeq;
      }
      this.localHold = false;
      this.onChange();
    } catch (error) {
      this.onNotice(`The change could not be queued (${error instanceof Error ? error.name : "sync_error"}).`);
    } finally {
      this.busy = false;
    }
  }
}
