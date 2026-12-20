import { validateDocV2State, type DocV2State } from "@artiflow/domain/doc-v2";
import type { DocV2CollabConflict } from "@artiflow/domain/doc-v2-collab";
import type { BrowserStorageLike } from "./doc-v2-local-storage.ts";
import type { DocV2DraftSnapshot, DocV2DraftStore } from "./doc-v2-sync-coordinator.ts";

export const DOC_V2_DRAFT_MAX_CHARS = 400_000;

export const docV2DraftKey = (userId: string, artifactId: string, tabId: string): string =>
  `artiflow:doc-v2:draft:v1:${encodeURIComponent(userId)}:${encodeURIComponent(artifactId)}:${encodeURIComponent(tabId)}`;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const validState = (value: unknown): value is DocV2State => {
  if (!isRecord(value)) return false;
  return validateDocV2State(value).ok;
};

const validConflicts = (value: unknown): value is DocV2CollabConflict[] =>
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

export class DocV2LocalDraftStore implements DocV2DraftStore {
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
    this.key = docV2DraftKey(input.userId, input.artifactId, input.tabId);
    this.maxChars = input.maxChars ?? DOC_V2_DRAFT_MAX_CHARS;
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

  load(): DocV2DraftSnapshot | null {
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

  save(snapshot: DocV2DraftSnapshot): void {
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
