import { and, eq, gt, lt } from "drizzle-orm";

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

export type EmbedSessionStore = {
  mintCode(input: EmbedSessionCodeInput): Promise<void>;
  exchangeCode(input: EmbedSessionExchangeInput): Promise<string | null>;
  resolveUser(input: { tokenHash: string; now: Date }): Promise<string | null>;
  revokeUser(userId: string): Promise<void>;
  sweepExpired(now: Date): Promise<void>;
};

export function drizzleEmbedSessions(db: AppDb, input: EmbedSessionStoreInput): EmbedSessionStore {
  const codeScope = () => and(eq(embedSessionCodes.purpose, input.purpose), eq(embedSessionCodes.origin, input.origin));
  const sessionScope = () => and(eq(embedSessions.purpose, input.purpose), eq(embedSessions.origin, input.origin));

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

    async resolveUser(resolve) {
      const rows = await db
        .select({ userId: embedSessions.userId })
        .from(embedSessions)
        .innerJoin(user, eq(user.id, embedSessions.userId))
        .where(
          and(
            sessionScope(),
            eq(embedSessions.tokenHash, resolve.tokenHash),
            gt(embedSessions.expiresAt, resolve.now),
            eq(user.status, "active"),
            eq(user.banned, false),
          ),
        )
        .limit(1);
      return rows[0]?.userId ?? null;
    },

    revokeUser: (userId) => revokeEmbedSessions(db, userId),

    async sweepExpired(now) {
      await db.delete(embedSessionCodes).where(lt(embedSessionCodes.expiresAt, now));
      await db.delete(embedSessions).where(lt(embedSessions.expiresAt, now));
    },
  };
}
