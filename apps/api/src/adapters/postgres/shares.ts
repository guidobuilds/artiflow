import { and, asc, eq, sql } from "drizzle-orm";

import type { ShareRole } from "@artiflow/contracts/shares";

import { ACTIVE_ACCOUNT_STATUS } from "../../identity/account-status.ts";
import { artifactShares } from "./db/artifact-schema.ts";
import type { AppDb } from "./db/client.ts";
import { user } from "./db/schema.ts";

export async function listShares(db: AppDb, artifactId: string) {
  return db
    .select({
      id: artifactShares.id,
      sharedWithUserId: artifactShares.sharedWithUserId,
      email: user.email,
      createdAt: artifactShares.createdAt,
      role: artifactShares.role,
    })
    .from(artifactShares)
    .innerJoin(user, eq(user.id, artifactShares.sharedWithUserId))
    .where(eq(artifactShares.artifactId, artifactId))
    .orderBy(asc(artifactShares.createdAt), asc(artifactShares.id))
    .limit(200);
}

export async function findRecipient(db: AppDb, email: string) {
  return (
    await db
      .select({ id: user.id, email: user.email })
      .from(user)
      .where(and(sql`lower(${user.email}) = lower(${email})`, eq(user.status, ACTIVE_ACCOUNT_STATUS)))
  )[0];
}

export async function grantShare(db: AppDb, artifactId: string, recipientId: string, ownerId: string, role: ShareRole) {
  return (
    await db
      .insert(artifactShares)
      .values({ artifactId, sharedWithUserId: recipientId, grantedByUserId: ownerId, role })
      .onConflictDoNothing({ target: [artifactShares.artifactId, artifactShares.sharedWithUserId] })
      .returning({ id: artifactShares.id, createdAt: artifactShares.createdAt, role: artifactShares.role })
  )[0];
}

export async function updateShareRole(db: AppDb, shareId: string, artifactId: string, role: ShareRole) {
  return (
    await db
      .update(artifactShares)
      .set({ role })
      .where(and(eq(artifactShares.id, shareId), eq(artifactShares.artifactId, artifactId)))
      .returning({
        id: artifactShares.id,
        role: artifactShares.role,
        sharedWithUserId: artifactShares.sharedWithUserId,
      })
  )[0];
}

export async function revokeShare(db: AppDb, shareId: string, artifactId: string) {
  return db
    .delete(artifactShares)
    .where(and(eq(artifactShares.id, shareId), eq(artifactShares.artifactId, artifactId)))
    .returning({ id: artifactShares.id, sharedWithUserId: artifactShares.sharedWithUserId });
}
