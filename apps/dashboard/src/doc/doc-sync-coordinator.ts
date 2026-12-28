import { validateDocState, type DocState } from "@artiflow/domain/doc";
import { applyDocOperations, type DocTabOperation } from "@artiflow/domain/doc-operations";
import type { DocSyncAck, DocSyncOutboxEntry } from "@artiflow/contracts/document-sync";
import {
  applyDocConflictDrafts,
  docNodesEqual,
  extractDocBlockText,
  findDocNodeById,
  mergeDocStates,
  resolveDocConflictsKeepBoth,
  stripDocConflictDrafts,
  type DocCollabConflict,
} from "@artiflow/domain/doc-collab";
import { diffDocStates, docStatesSemanticallyEqual } from "@artiflow/domain/doc-editor";
import type { DocYStateRead } from "@artiflow/domain/doc-sync";
import type { DocSyncConflictResolution } from "./doc-sync-client.ts";
import { DOC_TOAST_KEYS, type DocNotify } from "./doc-feedback.ts";
import type { DocServerConnection } from "./doc-sync-state.ts";

export type DocCoordinatorTransport = {
  outbox: () => readonly DocSyncOutboxEntry[];
  yState: () => DocYStateRead;
  enqueueTabOperations: (
    operations: readonly DocTabOperation[],
    options?: { tabId?: string; baseSeq?: number },
  ) => string;
  resolveConflict: (requestKey: string, resolution: DocSyncConflictResolution) => string | null;
};

export type DocDraftSnapshot = {
  baseState: DocState;
  localSyncState: DocState;
  conflicts: DocCollabConflict[];
};

export type DocDraftStore = {
  load: () => DocDraftSnapshot | null;
  save: (snapshot: DocDraftSnapshot) => void;
  clear: () => void;
};

export type DocCoordinatorSnapshot = {
  connection: DocServerConnection;
  conflicts: readonly DocCollabConflict[];
  hasConflict: boolean;
  localPending: boolean;
  queuedPending: boolean;
  quietPending: boolean;
  rejected: boolean;
  rejectedReason: string | null;
  preparationError: string | null;
  localState: DocState;
  serverSeq: number;
  synced: boolean;
};

export type DocCoordinatorOptions = {
  tabId: string;
  transport: DocCoordinatorTransport;
  initial: DocState;
  initialSeq: number;
  mintNodeId?: () => string;
  draftStore?: DocDraftStore;
  quietDelayMs?: number;
  maxWaitMs?: number;
  onEditorState: (state: DocState, reason: "remote" | "conflict-resolution" | "hydrate") => void;
  onChange: () => void;
  onNotice: DocNotify;
  onDismiss?: (key: string) => void;
  onRejected?: (ack: Extract<DocSyncAck, { status: "rejected" }>) => void;
};

const SENT_TARGET_LIMIT = 50;

export class DocSyncCoordinator {
  private readonly tabId: string;
  private readonly transport: DocCoordinatorTransport;
  private readonly mintNodeId?: () => string;
  private readonly draftStore?: DocDraftStore;
  private readonly onEditorState: DocCoordinatorOptions["onEditorState"];
  private readonly onChange: () => void;
  private readonly onNotice: DocNotify;
  private readonly onDismiss?: (key: string) => void;
  private readonly onRejected?: DocCoordinatorOptions["onRejected"];
  private readonly quietDelayMs: number;
  private readonly maxWaitMs: number;
  private serverState: DocState;
  private serverSeq: number;
  private baseState: DocState;
  private localSyncState: DocState;
  private editorState: DocState;
  private conflicts: DocCollabConflict[] = [];
  private readonly pendingMeta = new Map<string, { baseState: DocState; targetState: DocState }>();
  private sentTargets: { baseSeq: number; state: DocState }[] = [];
  private queuedTarget: DocState | null = null;
  private queuedBaseSeq: number | null = null;
  private localHold = false;
  private rejected = false;
  private rejectedReason: string | null = null;
  private preparationError: string | null = null;
  private connection: DocServerConnection = "connecting";
  private quietTimer: ReturnType<typeof setTimeout> | null = null;
  private quietPeriodTimer: ReturnType<typeof setTimeout> | null = null;
  private maxTimer: ReturnType<typeof setTimeout> | null = null;
  private busy = false;
  private disposed = false;
  private waitingForRemoteSeq: number | null = null;
  private syncErrorVisible = false;

  constructor(options: DocCoordinatorOptions) {
    this.tabId = options.tabId;
    this.transport = options.transport;
    this.mintNodeId = options.mintNodeId;
    this.draftStore = options.draftStore;
    this.onEditorState = options.onEditorState;
    this.onChange = options.onChange;
    this.onNotice = options.onNotice;
    this.onDismiss = options.onDismiss;
    this.onRejected = options.onRejected;
    this.quietDelayMs = options.quietDelayMs ?? 320;
    this.maxWaitMs = options.maxWaitMs ?? 4000;
    this.serverState = options.initial;
    this.serverSeq = options.initialSeq;
    this.baseState = options.initial;
    this.localSyncState = options.initial;
    this.editorState = options.initial;
  }

  editorSnapshot(): DocState {
    return this.editorState;
  }

  currentConflicts(): readonly DocCollabConflict[] {
    return this.conflicts;
  }

  snapshot(): DocCoordinatorSnapshot {
    const queuedPending = this.transport.outbox().length > 0;
    const localPending =
      this.localHold ||
      this.conflicts.length > 0 ||
      !docStatesSemanticallyEqual(this.localSyncState, this.serverState) ||
      queuedPending;
    return {
      connection: this.connection,
      conflicts: this.conflicts,
      hasConflict: this.conflicts.length > 0,
      localPending,
      queuedPending,
      quietPending: this.quietPeriodTimer !== null,
      rejected: this.rejected,
      rejectedReason: this.rejectedReason,
      preparationError: this.preparationError,
      localState: this.editorState,
      serverSeq: this.serverSeq,
      synced: !localPending && !queuedPending && this.conflicts.length === 0,
    };
  }

  hydrateDraft(draft: DocDraftSnapshot | null): void {
    if (draft === null) return;
    if (!this.validState(draft.baseState) || !this.validState(draft.localSyncState)) return;
    this.baseState = draft.baseState;
    this.localSyncState = draft.localSyncState;
    this.conflicts = draft.conflicts;
    this.integrateAgainstBase(this.serverState, this.serverSeq, false);
    this.syncDraftStorage();
  }

  hydrateOutbox(entries: readonly DocSyncOutboxEntry[]): void {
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
        const replay = applyDocOperations(next, operation.operations as DocTabOperation[], { tabId: this.tabId });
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
    this.clearQuietPeriod();
  }

  handleConnection(status: DocServerConnection): void {
    this.connection = status;
    if (status === "online" && this.waitingForRemoteSeq === null) this.scheduleFlush();
    this.onChange();
  }

  handleStateEvent(read: DocYStateRead): void {
    if (this.disposed || !read.ok) return;
    if (this.waitingForRemoteSeq !== null && read.value.seq < this.waitingForRemoteSeq) {
      this.onChange();
      return;
    }
    const resumed = this.waitingForRemoteSeq !== null;
    this.waitingForRemoteSeq = null;
    const changed = this.applyRemote(read.value.state, read.value.seq, true);
    if (changed || resumed) this.runFlush("event");
  }

  handleAck(ack: DocSyncAck): void {
    if (this.disposed) return;
    if (ack.status === "rejected") {
      this.rejected = true;
      this.rejectedReason = ack.reason;
      this.discardOutbox();
      this.onRejected?.(ack);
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
      ((ackSeq !== undefined && y.value.seq > ackSeq) || !docStatesSemanticallyEqual(y.value.state, meta.targetState))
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

  handleConflict(ack: Extract<DocSyncAck, { status: "conflict" | "rejected" }>): void {
    if (this.disposed || ack.status === "rejected") return;
    const expectedSeq = ack.currentSeq ?? null;
    this.discardOutbox();
    this.pendingMeta.clear();
    this.queuedTarget = null;
    this.queuedBaseSeq = null;
    const y = this.transport.yState();
    if (y.ok && (expectedSeq === null || y.value.seq >= expectedSeq)) {
      this.waitingForRemoteSeq = null;
      this.applyRemote(y.value.state, y.value.seq, true);
      this.runFlush("event");
      return;
    }
    this.waitingForRemoteSeq = expectedSeq;
    this.onChange();
  }

  syncFromEditor(editorState: DocState): boolean {
    if (this.disposed) return false;
    this.editorState = editorState;
    if (this.conflicts.length > 0) {
      const stripped = stripDocConflictDrafts({
        editorState,
        syncState: this.localSyncState,
        conflicts: this.conflicts,
        tabId: this.tabId,
      });
      if (!stripped.ok) {
        this.reportSyncError(`This edit could not be separated from the conflict (${stripped.reason}).`);
        return false;
      }
      this.clearSyncError();
      this.localSyncState = stripped.value.syncState;
      this.conflicts = stripped.value.conflicts;
    } else {
      this.localSyncState = editorState;
    }
    this.rejected = false;
    this.rejectedReason = null;
    this.localHold = true;
    this.scheduleQuietPeriod();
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
    const resolved = resolveDocConflictsKeepBoth({
      state: this.localSyncState,
      conflicts: this.conflicts,
      tabId: this.tabId,
      ...(this.mintNodeId === undefined ? {} : { mintNodeId: this.mintNodeId }),
    });
    if (!resolved.ok) {
      this.reportSyncError(`Could not keep both versions (${resolved.reason}).`);
      return false;
    }
    this.clearSyncError();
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
    const hadQuietPeriod = this.quietPeriodTimer !== null;
    this.clearQuietPeriod();
    this.runFlush(quiet ? "manual" : "max");
    if (hadQuietPeriod) this.onChange();
  }

  private validState(state: DocState): boolean {
    return validateDocState(state, { tabId: this.tabId }).ok;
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

  private scheduleQuietPeriod(): void {
    if (this.quietPeriodTimer !== null) clearTimeout(this.quietPeriodTimer);
    this.quietPeriodTimer = setTimeout(() => {
      this.quietPeriodTimer = null;
      this.onChange();
    }, this.quietDelayMs);
  }

  private clearQuietPeriod(): void {
    if (this.quietPeriodTimer === null) return;
    clearTimeout(this.quietPeriodTimer);
    this.quietPeriodTimer = null;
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
    if (this.conflicts.length === 0 && docStatesSemanticallyEqual(this.localSyncState, this.serverState)) {
      this.draftStore.clear();
      return;
    }
    this.draftStore.save({
      baseState: this.baseState,
      localSyncState: this.localSyncState,
      conflicts: this.conflicts,
    });
  }

  private integrateAgainstBase(remote: DocState, seq: number, emitEditor: boolean): boolean {
    const previousEditor = this.editorState;
    const merged = mergeDocStates({
      base: this.baseState,
      local: this.localSyncState,
      remote,
      tabId: this.tabId,
    });
    if (!merged.ok) {
      this.reportSyncError(`Remote changes could not be merged (${merged.reason}).`);
      return false;
    }
    const mergedSync = merged.value.remotePreference;
    const existing = new Map(this.conflicts.map((conflict) => [conflict.nodeId, conflict]));
    const nextConflicts: DocCollabConflict[] = [];
    for (const conflict of this.conflicts) {
      const located = findDocNodeById(mergedSync, conflict.nodeId);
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
      if (conflict.local !== null && docNodesEqual(conflict.local, located.node)) {
        continue;
      }
      nextConflicts.push({
        ...conflict,
        remote: located.node,
        remoteText: extractDocBlockText(located.node),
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
    let overlayFailed = false;
    if (this.conflicts.length > 0) {
      const overlaid = applyDocConflictDrafts({
        state: mergedSync,
        conflicts: this.conflicts,
        tabId: this.tabId,
      });
      if (overlaid.ok) nextEditor = overlaid.value;
      else {
        overlayFailed = true;
        this.reportSyncError(`Conflict drafts could not be overlaid (${overlaid.reason}).`);
      }
    }
    if (!overlayFailed) this.clearSyncError();
    this.editorState = nextEditor;
    if (emitEditor && !docStatesSemanticallyEqual(previousEditor, nextEditor)) {
      this.onEditorState(nextEditor, "remote");
    }
    this.discardOutbox();
    this.pendingMeta.clear();
    this.sentTargets = [];
    this.queuedTarget = null;
    this.queuedBaseSeq = null;
    this.syncDraftStorage();
    this.onChange();
    return true;
  }

  private applyRemote(remote: DocState, seq: number, emitEditor: boolean): boolean {
    if (docStatesSemanticallyEqual(remote, this.serverState) && seq === this.serverSeq) return false;
    const matched = this.sentTargets.findIndex(
      (sent) => seq > sent.baseSeq && docStatesSemanticallyEqual(sent.state, remote),
    );
    if (matched >= 0) {
      this.sentTargets = this.sentTargets.slice(matched + 1);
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
    if (y.value.seq !== this.serverSeq || !docStatesSemanticallyEqual(y.value.state, this.serverState)) {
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
      const diff = diffDocStates(this.serverState, this.localSyncState, { tabId: this.tabId });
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
        this.clearSyncError();
        this.syncDraftStorage();
        this.onChange();
        return;
      }
      const alreadyQueued =
        this.queuedTarget !== null &&
        this.queuedBaseSeq === this.serverSeq &&
        docStatesSemanticallyEqual(this.queuedTarget, this.localSyncState) &&
        this.transport.outbox().length > 0;
      if (!alreadyQueued) {
        this.discardOutbox();
        this.pendingMeta.clear();
        this.sentTargets = this.sentTargets.slice(-SENT_TARGET_LIMIT);
        let running = this.serverState;
        let chunkIndex = 0;
        for (let offset = 0; offset < diff.operations.length; offset += 50) {
          const chunk = diff.operations.slice(offset, offset + 50);
          const applied = applyDocOperations(running, chunk, { tabId: this.tabId });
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
          this.sentTargets.push({ baseSeq, state: targetState });
          running = targetState;
          chunkIndex += 1;
        }
        this.queuedTarget = this.localSyncState;
        this.queuedBaseSeq = this.serverSeq;
      }
      this.localHold = false;
      this.clearSyncError();
      this.onChange();
    } catch (error) {
      this.reportSyncError(`The change could not be queued (${error instanceof Error ? error.name : "sync_error"}).`);
    } finally {
      this.busy = false;
    }
  }

  private reportSyncError(message: string): void {
    this.syncErrorVisible = true;
    this.onNotice(message, { tone: "error", key: DOC_TOAST_KEYS.sync });
  }

  private clearSyncError(): void {
    if (!this.syncErrorVisible) return;
    this.syncErrorVisible = false;
    this.onDismiss?.(DOC_TOAST_KEYS.sync);
  }
}
