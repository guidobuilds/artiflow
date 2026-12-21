import { parseDocSyncOutbox } from "@artiflow/domain/doc-sync";
import type { DocSyncOutboxStorage } from "../doc-sync-client.ts";

export const DOC_OUTBOX_MAX_CHARS = 200_000;

export type BrowserStorageLike = {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem?: (key: string) => void;
};

export type DocLocalOutboxOptions = {
  userId: string;
  artifactId: string;
  tabId: string;
  local: BrowserStorageLike | null;
  maxChars?: number;
};

const safeStorage = (kind: "local" | "session"): BrowserStorageLike | null => {
  try {
    const storage = kind === "local" ? globalThis.localStorage : globalThis.sessionStorage;
    if (storage === null || typeof storage !== "object") return null;
    const candidate = storage as Partial<BrowserStorageLike>;
    return typeof candidate.getItem === "function" && typeof candidate.setItem === "function"
      ? (candidate as BrowserStorageLike)
      : null;
  } catch {
    return null;
  }
};

export const docOutboxKey = (userId: string, artifactId: string, tabId: string): string =>
  `artiflow:doc:outbox:v1:${encodeURIComponent(userId)}:${encodeURIComponent(artifactId)}:${encodeURIComponent(tabId)}`;

export const docSessionKey = (userId: string, artifactId: string, tabId: string): string =>
  `artiflow:doc:session:v1:${encodeURIComponent(userId)}:${encodeURIComponent(artifactId)}:${encodeURIComponent(tabId)}`;

const nonEmptyString = (value: unknown): value is string => typeof value === "string" && value.length > 0;

export type DocSyncIdentity = { sessionId: string; incarnation: string };

const SESSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;

export function loadDocSyncIdentity(input: {
  userId: string;
  artifactId: string;
  tabId: string;
  outboxRaw: string | null;
  session?: BrowserStorageLike | null;
  randomId?: () => string;
}): DocSyncIdentity {
  let parsed: unknown = null;
  if (input.outboxRaw !== null && input.outboxRaw !== "") {
    try {
      parsed = JSON.parse(input.outboxRaw) as unknown;
    } catch {
      parsed = null;
    }
  }
  const entries = parseDocSyncOutbox(parsed);
  for (const entry of entries) {
    if (entry.state === "pending" || entry.state === "conflict") {
      const actor = entry.request.actor;
      if (SESSION_PATTERN.test(actor.sessionId) && SESSION_PATTERN.test(actor.incarnation)) {
        const identity = { sessionId: actor.sessionId, incarnation: actor.incarnation };
        writeSessionIdentity(input.session ?? null, input.userId, input.artifactId, input.tabId, identity);
        return identity;
      }
    }
  }
  const storage = input.session ?? null;
  if (storage !== null) {
    try {
      const raw = storage.getItem(docSessionKey(input.userId, input.artifactId, input.tabId));
      if (raw !== null && raw !== "") {
        const stored = JSON.parse(raw) as unknown;
        if (
          typeof stored === "object" &&
          stored !== null &&
          nonEmptyString((stored as Record<string, unknown>).sessionId) &&
          nonEmptyString((stored as Record<string, unknown>).incarnation)
        ) {
          const record = stored as Record<string, unknown>;
          if (SESSION_PATTERN.test(record.sessionId as string) && SESSION_PATTERN.test(record.incarnation as string)) {
            return { sessionId: record.sessionId as string, incarnation: record.incarnation as string };
          }
        }
      }
    } catch {
      void 0;
    }
  }
  const randomId =
    input.randomId ??
    ((): string => {
      const cryptoApi = globalThis.crypto as
        { randomUUID?: () => string; getRandomValues?: (array: Uint8Array) => Uint8Array } | undefined;
      if (cryptoApi?.randomUUID !== undefined) return cryptoApi.randomUUID();
      if (cryptoApi?.getRandomValues === undefined) throw new Error("a secure random source is required");
      const bytes = new Uint8Array(12);
      cryptoApi.getRandomValues(bytes);
      return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
    });
  const identity = {
    sessionId: `s_${randomId().replace(/[^A-Za-z0-9._:-]/g, "")}`,
    incarnation: `i_${randomId().replace(/[^A-Za-z0-9._:-]/g, "")}`,
  };
  writeSessionIdentity(storage, input.userId, input.artifactId, input.tabId, identity);
  return identity;
}

function writeSessionIdentity(
  storage: BrowserStorageLike | null,
  userId: string,
  artifactId: string,
  tabId: string,
  identity: DocSyncIdentity,
): void {
  if (storage === null) return;
  try {
    storage.setItem(docSessionKey(userId, artifactId, tabId), JSON.stringify(identity));
  } catch {
    void 0;
  }
}

export class DocLocalOutbox implements DocSyncOutboxStorage {
  readonly key: string;
  readonly maxChars: number;
  private readonly storage: BrowserStorageLike | null;
  private memory: string | null = null;
  private limited = false;

  constructor(
    options: Omit<DocLocalOutboxOptions, "local"> & {
      local?: BrowserStorageLike | null;
      session?: BrowserStorageLike | null;
    },
  ) {
    this.key = docOutboxKey(options.userId, options.artifactId, options.tabId);
    this.maxChars = options.maxChars ?? DOC_OUTBOX_MAX_CHARS;
    this.storage = options.local === undefined ? safeStorage("local") : options.local;
  }

  get sizeLimited(): boolean {
    return this.limited;
  }

  load(): string | null {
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

  save(raw: string): void {
    if (raw === "[]") {
      this.memory = null;
      this.limited = false;
      if (this.storage === null) return;
      try {
        this.storage.removeItem?.(this.key);
        if (this.storage.removeItem === undefined) this.storage.setItem(this.key, "");
      } catch {
        this.limited = true;
      }
      return;
    }
    this.memory = raw;
    if (raw.length > this.maxChars) {
      this.limited = true;
      return;
    }
    this.limited = false;
    if (this.storage === null) return;
    try {
      this.storage.setItem(this.key, raw);
    } catch {
      this.limited = true;
    }
  }
}

export function browserDocLocalOutbox(userId: string, artifactId: string, tabId: string): DocLocalOutbox {
  return new DocLocalOutbox({
    userId,
    artifactId,
    tabId,
    local: safeStorage("local"),
    session: safeStorage("session"),
  });
}

export function browserDocSessionStorage(): BrowserStorageLike | null {
  return safeStorage("session");
}

export function browserDocLocalStorage(): BrowserStorageLike | null {
  return safeStorage("local");
}
