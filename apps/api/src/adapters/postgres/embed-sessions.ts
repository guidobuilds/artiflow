import { and, eq, gt, lt, type SQL } from "drizzle-orm";

import type { AppDb, AppTx } from "./db/client.ts";
import { embedSessionCodes, embedSessions } from "./db/embed-session-schema.ts";
import { user } from "./db/schema.ts";

export async function revokeEmbedSessions(db: AppDb | AppTx, userId: string): Promise<void> {
  await db.delete(embedSessionCodes).where(eq(embedSessionCodes.userId, userId));
  await db.delete(embedSessions).where(eq(embedSessions.userId, userId));
}

export type EmbedSessionStoreInput = {
  origin: string;
  purpose: string;
};

export type EmbedSessionCodeInput = {
  userId: string;
  codeHash: string;
  expiresAt: Date;
};

export type EmbedSessionExchangeInput = {
  codeHash: string;
  tokenHash: string;
  expiresAt: Date;
  now: Date;
};

export type EmbedSessionRecord = {
  id: string;
  userId: string;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type EmbedSessionStore = {
  mintCode(input: EmbedSessionCodeInput): Promise<void>;
  exchangeCode(input: EmbedSessionExchangeInput): Promise<string | null>;
  resolveSession(input: { tokenHash: string; now: Date }): Promise<EmbedSessionRecord | null>;
  resolveSessionById(input: { id: string; now: Date }): Promise<EmbedSessionRecord | null>;
  revokeUser(userId: string): Promise<void>;
  sweepExpired(now: Date): Promise<void>;
};

export function drizzleEmbedSessions(db: AppDb, input: EmbedSessionStoreInput): EmbedSessionStore {
  const codeScope = () => and(eq(embedSessionCodes.purpose, input.purpose), eq(embedSessionCodes.origin, input.origin));
  const sessionScope = () => and(eq(embedSessions.purpose, input.purpose), eq(embedSessions.origin, input.origin));
  const findSession = async (match: SQL, now: Date): Promise<EmbedSessionRecord | null> => {
    const rows = await db
      .select({ id: embedSessions.id, userId: embedSessions.userId })
      .from(embedSessions)
      .innerJoin(user, eq(user.id, embedSessions.userId))
      .where(
        and(sessionScope(), match, gt(embedSessions.expiresAt, now), eq(user.status, "active"), eq(user.banned, false)),
      )
      .limit(1);
    const row = rows[0];
    return row === undefined ? null : { id: row.id, userId: row.userId };
  };

  return {
    async mintCode(code) {
      await db.insert(embedSessionCodes).values({
        userId: code.userId,
        purpose: input.purpose,
        origin: input.origin,
        codeHash: code.codeHash,
        expiresAt: code.expiresAt,
      });
    },

    async exchangeCode(exchange) {
      return db.transaction(async (tx) => {
        const consumed = await tx
          .delete(embedSessionCodes)
          .where(
            and(
              codeScope(),
              eq(embedSessionCodes.codeHash, exchange.codeHash),
              gt(embedSessionCodes.expiresAt, exchange.now),
            ),
          )
          .returning({ userId: embedSessionCodes.userId });
        const row = consumed[0];
        if (row === undefined) return null;
        await tx.insert(embedSessions).values({
          userId: row.userId,
          purpose: input.purpose,
          origin: input.origin,
          tokenHash: exchange.tokenHash,
          expiresAt: exchange.expiresAt,
        });
        return row.userId;
      });
    },

    async resolveSession(resolve) {
      return findSession(eq(embedSessions.tokenHash, resolve.tokenHash), resolve.now);
    },

    async resolveSessionById(resolve) {
      if (!UUID_RE.test(resolve.id)) return null;
      return findSession(eq(embedSessions.id, resolve.id), resolve.now);
    },

    revokeUser: (userId) => revokeEmbedSessions(db, userId),

    async sweepExpired(now) {
      await db.delete(embedSessionCodes).where(lt(embedSessionCodes.expiresAt, now));
      await db.delete(embedSessions).where(lt(embedSessions.expiresAt, now));
    },
  };
}
