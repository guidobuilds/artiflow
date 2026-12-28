import { validateDocState, type DocState } from "@artiflow/domain/doc";
import type { DocCollabConflict } from "@artiflow/domain/doc-collab";
import type { BrowserStorageLike } from "./doc-local-storage.ts";
import type { DocDraftSnapshot, DocDraftStore } from "./doc-sync-coordinator.ts";

export const DOC_DRAFT_MAX_CHARS = 400_000;

export const docDraftKey = (userId: string, artifactId: string, tabId: string): string =>
  `artiflow:doc:draft:v1:${encodeURIComponent(userId)}:${encodeURIComponent(artifactId)}:${encodeURIComponent(tabId)}`;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const validState = (value: unknown): value is DocState => {
  if (!isRecord(value)) return false;
  return validateDocState(value).ok;
};

const validConflicts = (value: unknown): value is DocCollabConflict[] =>
  Array.isArray(value) &&
  value.every(
    (entry) =>
      isRecord(entry) &&
      typeof entry.nodeId === "string" &&
      (entry.kind === "text" || entry.kind === "node") &&
      (entry.parentNodeId === null || typeof entry.parentNodeId === "string") &&
      typeof entry.baseIndex === "number" &&
      (entry.localIndex === null || typeof entry.localIndex === "number") &&
      (entry.remoteIndex === null || typeof entry.remoteIndex === "number"),
  );

export class DocLocalDraftStore implements DocDraftStore {
  readonly key: string;
  readonly maxChars: number;
  private readonly storage: BrowserStorageLike | null;
  private memory: string | null = null;

  constructor(input: {
    userId: string;
    artifactId: string;
    tabId: string;
    local: BrowserStorageLike | null;
    maxChars?: number;
  }) {
    this.key = docDraftKey(input.userId, input.artifactId, input.tabId);
    this.maxChars = input.maxChars ?? DOC_DRAFT_MAX_CHARS;
    this.storage = input.local;
  }

  private readRaw(): string | null {
    if (this.storage !== null) {
      try {
        const stored = this.storage.getItem(this.key);
        if (stored !== null) {
          this.memory = stored;
          return stored;
        }
      } catch {
        void 0;
      }
    }
    return this.memory;
  }

  load(): DocDraftSnapshot | null {
    const raw = this.readRaw();
    if (raw === null || raw === "") return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw) as unknown;
    } catch {
      this.clear();
      return null;
    }
    if (
      !isRecord(parsed) ||
      !validState(parsed.baseState) ||
      !validState(parsed.localSyncState) ||
      !validConflicts(parsed.conflicts)
    ) {
      this.clear();
      return null;
    }
    return {
      baseState: parsed.baseState,
      localSyncState: parsed.localSyncState,
      conflicts: parsed.conflicts,
    };
  }

  save(snapshot: DocDraftSnapshot): void {
    const raw = JSON.stringify(snapshot);
    if (raw.length > this.maxChars) return;
    this.memory = raw;
    if (this.storage === null) return;
    try {
      this.storage.setItem(this.key, raw);
    } catch {
      void 0;
    }
  }

  clear(): void {
    this.memory = null;
    if (this.storage === null) return;
    try {
      this.storage.removeItem?.(this.key);
      if (this.storage.removeItem === undefined) this.storage.setItem(this.key, "");
    } catch {
      void 0;
    }
  }
}
