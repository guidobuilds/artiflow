import { randomUUID } from "node:crypto";

import { asc, eq, sql } from "drizzle-orm";

import type { AppDb } from "../../adapters/postgres/db/client.ts";
import { registrationInvite } from "../../adapters/postgres/db/invite-schema.ts";
import { user } from "../../adapters/postgres/db/schema.ts";
import { findAccountByEmail } from "../../admin/accounts.ts";
import {
  deactivateAccount as deactivateLifecycle,
  reactivateAccount as reactivateLifecycle,
} from "../../admin/lifecycle.ts";
import { purgeAccount as purgeStoredAccount } from "../../admin/purge.ts";
import { sendInvitationEmail, sendResetEmail, type EmailDeliveryDeps } from "../../email/delivery.ts";
import { ADMINISTRATOR_ROLE, MEMBER_ROLE } from "../../identity/roles.ts";
import { createInviteToken, inviteUrl } from "../../invites/token.ts";
import { recordAdminEvent, recordConsoleAdminEvent } from "../../logging/admin-events.ts";
import { issuePasswordReset } from "../../password-reset/service.ts";
import { resetPasswordUrl } from "../../password-reset/token.ts";
import type { AccountsStore } from "./types.ts";

const CONSOLE_ACTOR_ID = "console";

export type AccountsEmail = Pick<EmailDeliveryDeps, "key" | "createTransport">;

export function createAccountsStore(db: AppDb, email: AccountsEmail): AccountsStore {
  const emailDeps = (publicOrigin: string): EmailDeliveryDeps => ({
    ...email,
    db,
    publicOrigin,
    record: recordConsoleAdminEvent,
  });

  return {
    async grantAdministrator(email) {
      return await db.transaction(async (tx) => {
        const rows = await tx
          .select({ id: user.id, role: user.role })
          .from(user)
          .where(sql`lower(btrim(${user.email})) = ${email}`)
          .limit(1);
        const account = rows[0];
        if (account === undefined) return "missing";
        if (account.role === ADMINISTRATOR_ROLE) return "unchanged";
        const updated = await tx
          .update(user)
          .set({ role: ADMINISTRATOR_ROLE, updatedAt: new Date() })
          .where(eq(user.id, account.id))
          .returning({ id: user.id });
        const subject = updated[0];
        if (subject === undefined) return "missing";
        recordAdminEvent({
          event: "role.granted",
          actorId: CONSOLE_ACTOR_ID,
          actorRole: "console",
          subjectId: subject.id,
          outcome: "applied",
        });
        return "changed";
      });
    },

    async revokeAdministrator(email) {
      return await db.transaction(async (tx) => {
        const rows = await tx
          .select({ id: user.id, role: user.role })
          .from(user)
          .where(sql`lower(btrim(${user.email})) = ${email}`)
          .limit(1);
        const account = rows[0];
        if (account === undefined) return "missing";
        if (account.role !== ADMINISTRATOR_ROLE) return "not-administrator";
        const updated = await tx
          .update(user)
          .set({ role: MEMBER_ROLE, updatedAt: new Date() })
          .where(eq(user.id, account.id))
          .returning({ id: user.id });
        const subject = updated[0];
        if (subject === undefined) return "missing";
        recordAdminEvent({
          event: "role.revoked",
          actorId: CONSOLE_ACTOR_ID,
          actorRole: "console",
          subjectId: subject.id,
          outcome: "applied",
        });
        return "revoked";
      });
    },

    async listAdministrators() {
      const rows = await db
        .select({ email: user.email })
        .from(user)
        .where(eq(user.role, ADMINISTRATOR_ROLE))
        .orderBy(asc(user.email));
      return rows.map((row) => row.email);
    },

    async invite(address, publicOrigin) {
      const existing = await db
        .select({ id: user.id })
        .from(user)
        .where(sql`lower(btrim(${user.email})) = ${address}`)
        .limit(1);
      if (existing.length > 0) return { kind: "email-in-use" };

      const issued = createInviteToken();
      const invitationId = randomUUID();
      await db.insert(registrationInvite).values({
        id: invitationId,
        email: address,
        tokenHash: issued.tokenHash,
        expiresAt: issued.expiresAt,
      });
      recordConsoleAdminEvent({
        event: "invitation.created",
        actorId: CONSOLE_ACTOR_ID,
        actorRole: "console",
        subjectId: invitationId,
        outcome: "applied",
      });
      const link = inviteUrl(publicOrigin, issued.token);
      const delivery = await sendInvitationEmail(emailDeps(publicOrigin), {
        to: address,
        link,
        subjectId: invitationId,
        actorId: CONSOLE_ACTOR_ID,
        actorRole: "console",
      });
      return { kind: "created", link, delivery };
    },

    async issueResetLink(address, publicOrigin) {
      const issued = await issuePasswordReset(db, address);
      if (issued.kind === "no-account") return { kind: "no-account" };
      recordConsoleAdminEvent({
        event: "password.reset.issued",
        actorId: CONSOLE_ACTOR_ID,
        actorRole: "console",
        subjectId: issued.userId,
        outcome: "applied",
      });
      const link = resetPasswordUrl(publicOrigin, issued.token);
      const delivery = await sendResetEmail(emailDeps(publicOrigin), {
        to: address,
        link,
        subjectId: issued.userId,
        actorId: CONSOLE_ACTOR_ID,
        actorRole: "console",
      });
      return { kind: "issued", link, delivery };
    },

    async findAccount(email) {
      const found = await findAccountByEmail(db, email);
      return found === null ? null : { id: found.id };
    },

    async deactivateAccount(userId) {
      const outcome = await deactivateLifecycle({
        db,
        userId,
        actorId: CONSOLE_ACTOR_ID,
        actorRole: "console",
      });
      if (outcome.kind === "missing") return "missing";
      if (outcome.kind === "unchanged") return "unchanged";
      return "changed";
    },

    async reactivateAccount(userId) {
      const outcome = await reactivateLifecycle({
        db,
        userId,
        actorId: CONSOLE_ACTOR_ID,
        actorRole: "console",
      });
      if (outcome.kind === "missing") return "missing";
      if (outcome.kind === "unchanged") return "unchanged";
      return "changed";
    },

    async purgeAccount(input) {
      const outcome = await purgeStoredAccount({
        db,
        userId: input.userId,
        content: input.content,
        actorId: CONSOLE_ACTOR_ID,
        actorRole: "console",
      });
      if (outcome.kind === "purged") return "purged";
      if (outcome.kind === "target-missing") return "target-missing";
      if (outcome.kind === "same-account") return "same-account";
      return "missing";
    },
  };
}
