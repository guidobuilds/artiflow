import { createHash, randomBytes } from "node:crypto";

import type { AppDb } from "../adapters/postgres/db/client.ts";
import { EMBED_SESSION_PURPOSE } from "../adapters/postgres/db/embed-session-schema.ts";
import { drizzleEmbedSessions, type EmbedSessionRecord } from "../adapters/postgres/embed-sessions.ts";

export type { EmbedSessionRecord };

export const EMBED_CODE_TTL_MS = 60_000;
export const EMBED_SESSION_TTL_MS = 12 * 60 * 60_000;

export type EmbedSessions = {
  mint(userId: string): Promise<string>;
  exchange(code: string): Promise<string | null>;
  resolve(token: string): Promise<EmbedSessionRecord | null>;
  resolveById(id: string): Promise<EmbedSessionRecord | null>;
  revoke(userId: string): Promise<void>;
};

const opaque = (): string => randomBytes(32).toString("base64url");

const sha256Hex = (value: string): string => createHash("sha256").update(value).digest("hex");

export function createEmbedSessions(db: AppDb, origin: string): EmbedSessions {
  const store = drizzleEmbedSessions(db, { origin, purpose: EMBED_SESSION_PURPOSE });

  return {
    async mint(userId) {
      const now = new Date();
      await store.sweepExpired(now);
      const code = opaque();
      await store.mintCode({
        userId,
        codeHash: sha256Hex(code),
        expiresAt: new Date(now.getTime() + EMBED_CODE_TTL_MS),
      });
      return code;
    },

    async exchange(code) {
      const now = new Date();
      await store.sweepExpired(now);
      const token = opaque();
      const userId = await store.exchangeCode({
        codeHash: sha256Hex(code),
        tokenHash: sha256Hex(token),
        expiresAt: new Date(now.getTime() + EMBED_SESSION_TTL_MS),
        now,
      });
      return userId === null ? null : token;
    },

    async resolve(token) {
      return store.resolveSession({ tokenHash: sha256Hex(token), now: new Date() });
    },

    async resolveById(id) {
      return store.resolveSessionById({ id, now: new Date() });
    },

    async revoke(userId) {
      await store.revokeUser(userId);
    },
  };
}
