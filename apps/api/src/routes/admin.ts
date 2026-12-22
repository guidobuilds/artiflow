import { Hono } from "hono";
import { asc, eq } from "drizzle-orm";

import { user } from "../adapters/postgres/db/schema.ts";
import type { Database } from "../adapters/postgres/db/client.ts";
import type { createAuth } from "../auth.ts";
import type { AppConfig } from "../config.ts";
import { sendInvitationEmail, sendResetEmail, type EmailDeliveryDeps } from "../email/delivery.ts";
import { createEmailTransport } from "../email/select.ts";
import type { EmailTransportFactory } from "../email/transport.ts";
import { requireAdministrator } from "../http/admin-guard.ts";
import { authenticatedSession, cookieMutationGuard, jsonError } from "../http/index.ts";
import { ADMINISTRATOR_ROLE, isUserRole } from "../identity/roles.ts";
import { recordAdminEvent } from "../logging/admin-events.ts";
import { AdminUserEditError, adminUserListQuerySchema, listAdminUsers, updateAdminUser } from "../admin/users.ts";
import { deactivateAccount, reactivateAccount } from "../admin/lifecycle.ts";
import {
  createInvitation,
  listPendingInvitations,
  regenerateInvitation,
  revokeInvitation,
  type InvitationRefusal,
} from "../admin/invitations.ts";
import { issueAdminResetLink } from "../admin/reset-links.ts";
import { listAccountSessions, revokeAccountSession, revokeAccountSessions } from "../admin/sessions.ts";
import {
  AccessConfigurationError,
  readAccessConfiguration,
  updateAccessConfiguration,
} from "../settings/access-administration.ts";
import {
  EmailConfigurationError,
  EmailTestError,
  emailDeliveryEnabled,
  readEmailConfiguration,
  updateEmailConfiguration,
} from "../settings/email-administration.ts";
import {
  SsoConfigurationError,
  readSsoConnectionConfiguration,
  updateSsoConnectionConfiguration,
} from "../settings/sso-administration.ts";
import {
  SettingRevisionConflictError,
  ACCESS_METHODS_KEY,
  PASSWORD_POLICY_KEY,
  SSO_CONNECTION_KEY,
} from "../settings/store.ts";
import {
  readPasswordPolicyConfiguration,
  updatePasswordPolicyConfiguration,
} from "../password-policy/administration.ts";
import {
  createAdminInvitationRequestSchema,
  issueAdminResetLinkRequestSchema,
  setUserRoleRequestSchema,
  setUserStatusRequestSchema,
  updateAccessConfigurationRequestSchema,
  updateAdminUserRequestSchema,
  updateEmailConfigurationRequestSchema,
  updatePasswordPolicyRequestSchema,
  updateSsoConnectionRequestSchema,
  type AccessConfiguration,
  type AdminInvitationListResponse,
  type AdminSessionListResponse,
  type AdminUser,
  type AdministratorListResponse,
  type AdminUserListResponse,
  type CreateAdminInvitationResponse,
  type EmailConfiguration,
  type IssueAdminResetLinkResponse,
  type PasswordPolicyConfiguration,
  type RegenerateAdminInvitationResponse,
  type RevokeAdminInvitationResponse,
  type RevokeAdminSessionResponse,
  type RevokeAdminSessionsResponse,
  type SetUserRoleResponse,
  type SetUserStatusResponse,
  type SsoConnectionConfiguration,
  type UpdateAdminUserResponse,
} from "@artiflow/contracts/admin";
import { EMAIL_TEST_ERROR_PREFIX } from "@artiflow/contracts/email";

export type AdminOptions = {
  database: Database;
  auth: ReturnType<typeof createAuth>;
  publicOrigin: string;
  config: Pick<AppConfig, "authProviders" | "secretEncryptionKey">;
  createEmailTransport?: EmailTransportFactory;
};

type AdminEnv = { Variables: { requestId?: string } };

function refusalStatus(reason: InvitationRefusal): 404 | 409 {
  return reason === "invitation_not_found" ? 404 : 409;
}

export function createAdminApp(options: AdminOptions): Hono<AdminEnv> {
  const app = new Hono<AdminEnv>();
  const deps = { auth: options.auth, database: options.database };
  const email: EmailDeliveryDeps = {
    db: options.database.db,
    key: options.config.secretEncryptionKey ?? null,
    publicOrigin: options.publicOrigin,
    createTransport: options.createEmailTransport ?? createEmailTransport,
  };

  app.get("/api/admin/administrators", async (c) => {
    const guard = await requireAdministrator(deps, c.req.raw.headers);
    if (guard.kind === "refusal") return jsonError(c, guard.error, guard.status);
    const rows = await options.database.db
      .select({ id: user.id, name: user.name, email: user.email, role: user.role })
      .from(user)
      .where(eq(user.role, ADMINISTRATOR_ROLE))
      .orderBy(asc(user.email));
    return c.json({ administrators: rows } satisfies AdministratorListResponse);
  });

  app.post("/api/admin/users/:id/role", async (c) => {
    const mutationRefusal = cookieMutationGuard(c, options.publicOrigin);
    if (mutationRefusal !== null)
      return jsonError(c, mutationRefusal, mutationRefusal === "origin_not_allowed" ? 403 : 415);
    const guard = await requireAdministrator(deps, c.req.raw.headers);
    if (guard.kind === "refusal") return jsonError(c, guard.error, guard.status);

    const body = await c.req.json().catch(() => null);
    const parsed = setUserRoleRequestSchema.safeParse(body);
    if (!parsed.success) return jsonError(c, "invalid_body", 400);
    if (!isUserRole(parsed.data.role)) return jsonError(c, "invalid_role", 400);

    const subjectId = c.req.param("id");
    const requestedRole = parsed.data.role;
    const outcome = await options.database.db.transaction(async (tx) => {
      const rows = await tx.select({ role: user.role }).from(user).where(eq(user.id, subjectId)).limit(1);
      const current = rows[0];
      if (current === undefined) return { kind: "missing" as const };
      if (current.role === requestedRole) return { kind: "unchanged" as const, id: subjectId, role: current.role };
      const updated = await tx
        .update(user)
        .set({ role: requestedRole, updatedAt: new Date() })
        .where(eq(user.id, subjectId))
        .returning({ id: user.id, role: user.role });
      const subject = updated[0];
      if (subject === undefined) return { kind: "missing" as const };
      recordAdminEvent({
        event: subject.role === ADMINISTRATOR_ROLE ? "role.granted" : "role.revoked",
        actorId: guard.actorId,
        actorRole: guard.actorRole,
        subjectId: subject.id,
        outcome: "applied",
        requestId: c.get("requestId"),
      });
      return { kind: "changed" as const, id: subject.id, role: subject.role };
    });
    if (outcome.kind === "missing") return jsonError(c, "user_not_found", 404);
    return c.json({
      user: { id: outcome.id, role: outcome.role },
      changed: outcome.kind === "changed",
    } satisfies SetUserRoleResponse);
  });

  app.post("/api/admin/users/:id/status", async (c) => {
    const mutationRefusal = cookieMutationGuard(c, options.publicOrigin);
    if (mutationRefusal !== null)
      return jsonError(c, mutationRefusal, mutationRefusal === "origin_not_allowed" ? 403 : 415);
    const guard = await requireAdministrator(deps, c.req.raw.headers);
    if (guard.kind === "refusal") return jsonError(c, guard.error, guard.status);

    const body = await c.req.json().catch(() => null);
    const parsed = setUserStatusRequestSchema.safeParse(body);
    if (!parsed.success) return jsonError(c, "invalid_body", 400);

    const change = {
      db: options.database.db,
      userId: c.req.param("id"),
      actorId: guard.actorId,
      actorRole: guard.actorRole,
      ...(c.get("requestId") === undefined ? {} : { requestId: c.get("requestId") }),
    };
    const outcome =
      parsed.data.status === "deactivated" ? await deactivateAccount(change) : await reactivateAccount(change);
    if (outcome.kind === "missing") return jsonError(c, "user_not_found", 404);
    if (outcome.kind === "unchanged") return jsonError(c, "status_unchanged", 409);
    return c.json({ user: outcome.user } satisfies SetUserStatusResponse);
  });

  app.get("/api/admin/users", async (c) => {
    const guard = await requireAdministrator(deps, c.req.raw.headers);
    if (guard.kind === "refusal") return jsonError(c, guard.error, guard.status);
    const parsed = adminUserListQuerySchema.safeParse(c.req.query());
    if (!parsed.success) return jsonError(c, "invalid_query", 400);
    const page = await listAdminUsers({ db: options.database.db, query: parsed.data });
    return c.json({ ...page, emailEnabled: await emailDeliveryEnabled(email) } satisfies AdminUserListResponse);
  });

  app.patch("/api/admin/users/:id", async (c) => {
    const mutationRefusal = cookieMutationGuard(c, options.publicOrigin);
    if (mutationRefusal !== null)
      return jsonError(c, mutationRefusal, mutationRefusal === "origin_not_allowed" ? 403 : 415);
    const guard = await requireAdministrator(deps, c.req.raw.headers);
    if (guard.kind === "refusal") return jsonError(c, guard.error, guard.status);

    const body = await c.req.json().catch(() => null);
    const parsed = updateAdminUserRequestSchema.safeParse(body);
    if (!parsed.success) return jsonError(c, "invalid_body", 400);

    let updated: AdminUser | null;
    try {
      updated = await updateAdminUser({
        db: options.database.db,
        userId: c.req.param("id"),
        name: parsed.data.name,
        email: parsed.data.email,
        actorId: guard.actorId,
        actorRole: guard.actorRole,
        requestId: c.get("requestId"),
      });
    } catch (error) {
      if (error instanceof AdminUserEditError)
        return jsonError(c, error.code, error.code === "email_in_use" ? 409 : 400);
      throw error;
    }
    if (updated === null) return jsonError(c, "user_not_found", 404);
    return c.json({ user: updated } satisfies UpdateAdminUserResponse);
  });

  app.get("/api/admin/users/:id/sessions", async (c) => {
    const guard = await requireAdministrator(deps, c.req.raw.headers);
    if (guard.kind === "refusal") return jsonError(c, guard.error, guard.status);
    const caller = await authenticatedSession(options.auth, c.req.raw.headers);
    const sessions = await listAccountSessions({
      db: options.database.db,
      userId: c.req.param("id"),
      currentSessionId: caller?.sessionId ?? null,
    });
    if (sessions === null) return jsonError(c, "user_not_found", 404);
    return c.json({ sessions } satisfies AdminSessionListResponse);
  });

  app.post("/api/admin/users/:id/sessions/revoke", async (c) => {
    const mutationRefusal = cookieMutationGuard(c, options.publicOrigin);
    if (mutationRefusal !== null)
      return jsonError(c, mutationRefusal, mutationRefusal === "origin_not_allowed" ? 403 : 415);
    const guard = await requireAdministrator(deps, c.req.raw.headers);
    if (guard.kind === "refusal") return jsonError(c, guard.error, guard.status);
    const outcome = await revokeAccountSessions({
      db: options.database.db,
      userId: c.req.param("id"),
      actorId: guard.actorId,
      actorRole: guard.actorRole,
      requestId: c.get("requestId"),
    });
    if (outcome.kind === "missing") return jsonError(c, "user_not_found", 404);
    return c.json({ revoked: outcome.revoked } satisfies RevokeAdminSessionsResponse);
  });

  app.post("/api/admin/users/:id/sessions/:sessionId/revoke", async (c) => {
    const mutationRefusal = cookieMutationGuard(c, options.publicOrigin);
    if (mutationRefusal !== null)
      return jsonError(c, mutationRefusal, mutationRefusal === "origin_not_allowed" ? 403 : 415);
    const guard = await requireAdministrator(deps, c.req.raw.headers);
    if (guard.kind === "refusal") return jsonError(c, guard.error, guard.status);
    const sessionId = c.req.param("sessionId");
    const outcome = await revokeAccountSession({
      db: options.database.db,
      userId: c.req.param("id"),
      sessionId,
      actorId: guard.actorId,
      actorRole: guard.actorRole,
      requestId: c.get("requestId"),
    });
    if (outcome.kind === "missing") return jsonError(c, "session_not_found", 404);
    return c.json({ session: { id: sessionId } } satisfies RevokeAdminSessionResponse);
  });

  app.get("/api/admin/invitations", async (c) => {
    const guard = await requireAdministrator(deps, c.req.raw.headers);
    if (guard.kind === "refusal") return jsonError(c, guard.error, guard.status);
    const invitations = await listPendingInvitations({ db: options.database.db });
    return c.json({
      invitations,
      emailEnabled: await emailDeliveryEnabled(email),
    } satisfies AdminInvitationListResponse);
  });

  app.post("/api/admin/invitations", async (c) => {
    const mutationRefusal = cookieMutationGuard(c, options.publicOrigin);
    if (mutationRefusal !== null)
      return jsonError(c, mutationRefusal, mutationRefusal === "origin_not_allowed" ? 403 : 415);
    const guard = await requireAdministrator(deps, c.req.raw.headers);
    if (guard.kind === "refusal") return jsonError(c, guard.error, guard.status);

    const body = await c.req.json().catch(() => null);
    const parsed = createAdminInvitationRequestSchema.safeParse(body);
    if (!parsed.success) return jsonError(c, "invalid_body", 400);

    const outcome = await createInvitation({
      db: options.database.db,
      email: parsed.data.email,
      actorId: guard.actorId,
      actorRole: guard.actorRole,
      publicOrigin: options.publicOrigin,
      requestId: c.get("requestId"),
    });
    if (outcome.kind === "invalid-email") return jsonError(c, "invalid_email", 400);
    if (outcome.kind === "email-in-use") return jsonError(c, "email_in_use", 409);
    const delivery = await sendInvitationEmail(email, {
      to: outcome.invitation.email,
      link: outcome.link,
      subjectId: outcome.invitation.id,
      actorId: guard.actorId,
      actorRole: guard.actorRole,
      requestId: c.get("requestId"),
    });
    return c.json({
      invitation: outcome.invitation,
      link: outcome.link,
      reactivated: outcome.reactivated,
      delivery,
    } satisfies CreateAdminInvitationResponse);
  });

  app.post("/api/admin/invitations/:id/revoke", async (c) => {
    const mutationRefusal = cookieMutationGuard(c, options.publicOrigin);
    if (mutationRefusal !== null)
      return jsonError(c, mutationRefusal, mutationRefusal === "origin_not_allowed" ? 403 : 415);
    const guard = await requireAdministrator(deps, c.req.raw.headers);
    if (guard.kind === "refusal") return jsonError(c, guard.error, guard.status);

    const outcome = await revokeInvitation({
      db: options.database.db,
      invitationId: c.req.param("id"),
      actorId: guard.actorId,
      actorRole: guard.actorRole,
      publicOrigin: options.publicOrigin,
      requestId: c.get("requestId"),
    });
    if (outcome.kind === "refused") return jsonError(c, outcome.reason, refusalStatus(outcome.reason));
    return c.json({ invitation: outcome.invitation } satisfies RevokeAdminInvitationResponse);
  });

  app.post("/api/admin/invitations/:id/regenerate", async (c) => {
    const mutationRefusal = cookieMutationGuard(c, options.publicOrigin);
    if (mutationRefusal !== null)
      return jsonError(c, mutationRefusal, mutationRefusal === "origin_not_allowed" ? 403 : 415);
    const guard = await requireAdministrator(deps, c.req.raw.headers);
    if (guard.kind === "refusal") return jsonError(c, guard.error, guard.status);

    const outcome = await regenerateInvitation({
      db: options.database.db,
      invitationId: c.req.param("id"),
      actorId: guard.actorId,
      actorRole: guard.actorRole,
      publicOrigin: options.publicOrigin,
      requestId: c.get("requestId"),
    });
    if (outcome.kind === "refused") return jsonError(c, outcome.reason, refusalStatus(outcome.reason));
    const delivery = await sendInvitationEmail(email, {
      to: outcome.invitation.email,
      link: outcome.link,
      subjectId: outcome.invitation.id,
      actorId: guard.actorId,
      actorRole: guard.actorRole,
      requestId: c.get("requestId"),
    });
    return c.json({
      invitation: outcome.invitation,
      link: outcome.link,
      delivery,
    } satisfies RegenerateAdminInvitationResponse);
  });

  app.post("/api/admin/reset-links", async (c) => {
    const mutationRefusal = cookieMutationGuard(c, options.publicOrigin);
    if (mutationRefusal !== null)
      return jsonError(c, mutationRefusal, mutationRefusal === "origin_not_allowed" ? 403 : 415);
    const guard = await requireAdministrator(deps, c.req.raw.headers);
    if (guard.kind === "refusal") return jsonError(c, guard.error, guard.status);

    const body = await c.req.json().catch(() => null);
    const parsed = issueAdminResetLinkRequestSchema.safeParse(body);
    if (!parsed.success) return jsonError(c, "invalid_body", 400);

    const outcome = await issueAdminResetLink({
      db: options.database.db,
      email: parsed.data.email,
      actorId: guard.actorId,
      actorRole: guard.actorRole,
      publicOrigin: options.publicOrigin,
      requestId: c.get("requestId"),
    });
    if (outcome.kind === "invalid-email") return jsonError(c, "invalid_email", 400);
    if (outcome.kind === "no-account") return jsonError(c, "user_not_found", 404);
    if (outcome.kind === "account-deactivated") return jsonError(c, "account_deactivated", 409);
    const delivery = await sendResetEmail(email, {
      to: outcome.account.email,
      link: outcome.link,
      subjectId: outcome.account.id,
      actorId: guard.actorId,
      actorRole: guard.actorRole,
      requestId: c.get("requestId"),
    });
    return c.json({ link: outcome.link, expiresAt: outcome.expiresAt, delivery } satisfies IssueAdminResetLinkResponse);
  });

  app.get("/api/admin/access", async (c) => {
    const guard = await requireAdministrator(deps, c.req.raw.headers);
    if (guard.kind === "refusal") return jsonError(c, guard.error, guard.status);
    const configuration = await readAccessConfiguration({
      db: options.database.db,
      providers: options.config.authProviders,
      publicOrigin: options.publicOrigin,
    });
    return c.json(configuration satisfies AccessConfiguration);
  });

  app.put("/api/admin/access", async (c) => {
    const mutationRefusal = cookieMutationGuard(c, options.publicOrigin);
    if (mutationRefusal !== null)
      return jsonError(c, mutationRefusal, mutationRefusal === "origin_not_allowed" ? 403 : 415);
    const guard = await requireAdministrator(deps, c.req.raw.headers);
    if (guard.kind === "refusal") return jsonError(c, guard.error, guard.status);

    const body = await c.req.json().catch(() => null);
    const parsed = updateAccessConfigurationRequestSchema.safeParse(body);
    if (!parsed.success) return jsonError(c, "invalid_body", 400);

    let configuration: AccessConfiguration;
    try {
      configuration = await updateAccessConfiguration({
        db: options.database.db,
        key: options.config.secretEncryptionKey ?? null,
        change: parsed.data,
        actorId: guard.actorId,
        publicOrigin: options.publicOrigin,
      });
    } catch (error) {
      if (error instanceof SettingRevisionConflictError) return jsonError(c, "revision_conflict", 409);
      if (error instanceof AccessConfigurationError) return jsonError(c, error.code, 400);
      throw error;
    }

    recordAdminEvent({
      event: "access.methods.updated",
      actorId: guard.actorId,
      actorRole: guard.actorRole,
      settingKey: ACCESS_METHODS_KEY,
      outcome: "applied",
      requestId: c.get("requestId"),
    });
    return c.json(configuration satisfies AccessConfiguration);
  });

  app.get("/api/admin/sso", async (c) => {
    const guard = await requireAdministrator(deps, c.req.raw.headers);
    if (guard.kind === "refusal") return jsonError(c, guard.error, guard.status);
    const configuration = await readSsoConnectionConfiguration({
      db: options.database.db,
      publicOrigin: options.publicOrigin,
    });
    return c.json(configuration satisfies SsoConnectionConfiguration);
  });

  app.put("/api/admin/sso", async (c) => {
    const mutationRefusal = cookieMutationGuard(c, options.publicOrigin);
    if (mutationRefusal !== null)
      return jsonError(c, mutationRefusal, mutationRefusal === "origin_not_allowed" ? 403 : 415);
    const guard = await requireAdministrator(deps, c.req.raw.headers);
    if (guard.kind === "refusal") return jsonError(c, guard.error, guard.status);

    const body = await c.req.json().catch(() => null);
    const parsed = updateSsoConnectionRequestSchema.safeParse(body);
    if (!parsed.success) return jsonError(c, "invalid_body", 400);

    let configuration: SsoConnectionConfiguration;
    try {
      configuration = await updateSsoConnectionConfiguration({
        db: options.database.db,
        key: options.config.secretEncryptionKey ?? null,
        change: parsed.data,
        publicOrigin: options.publicOrigin,
        actorId: guard.actorId,
      });
    } catch (error) {
      if (error instanceof SettingRevisionConflictError) return jsonError(c, "revision_conflict", 409);
      if (error instanceof SsoConfigurationError) return jsonError(c, error.code, 400);
      throw error;
    }

    recordAdminEvent({
      event: "access.sso.updated",
      actorId: guard.actorId,
      actorRole: guard.actorRole,
      settingKey: SSO_CONNECTION_KEY,
      outcome: "applied",
      requestId: c.get("requestId"),
    });
    return c.json(configuration satisfies SsoConnectionConfiguration);
  });

  app.get("/api/admin/email", async (c) => {
    const guard = await requireAdministrator(deps, c.req.raw.headers);
    if (guard.kind === "refusal") return jsonError(c, guard.error, guard.status);
    const configuration = await readEmailConfiguration({ db: email.db, key: email.key });
    return c.json(configuration satisfies EmailConfiguration);
  });

  app.put("/api/admin/email", async (c) => {
    const mutationRefusal = cookieMutationGuard(c, options.publicOrigin);
    if (mutationRefusal !== null)
      return jsonError(c, mutationRefusal, mutationRefusal === "origin_not_allowed" ? 403 : 415);
    const guard = await requireAdministrator(deps, c.req.raw.headers);
    if (guard.kind === "refusal") return jsonError(c, guard.error, guard.status);

    const body = await c.req.json().catch(() => null);
    const parsed = updateEmailConfigurationRequestSchema.safeParse(body);
    if (!parsed.success) return jsonError(c, "invalid_body", 400);

    try {
      const configuration = await updateEmailConfiguration({
        ...email,
        change: parsed.data,
        actorId: guard.actorId,
        actorRole: guard.actorRole,
        requestId: c.get("requestId"),
      });
      return c.json(configuration satisfies EmailConfiguration);
    } catch (error) {
      if (error instanceof SettingRevisionConflictError) return jsonError(c, "revision_conflict", 409);
      if (error instanceof EmailConfigurationError) return jsonError(c, error.code, 400);
      if (error instanceof EmailTestError) return jsonError(c, `${EMAIL_TEST_ERROR_PREFIX}${error.code}`, 400);
      throw error;
    }
  });

  app.get("/api/admin/password-policy", async (c) => {
    const guard = await requireAdministrator(deps, c.req.raw.headers);
    if (guard.kind === "refusal") return jsonError(c, guard.error, guard.status);
    const configuration = await readPasswordPolicyConfiguration({ db: options.database.db });
    return c.json(configuration satisfies PasswordPolicyConfiguration);
  });

  app.put("/api/admin/password-policy", async (c) => {
    const mutationRefusal = cookieMutationGuard(c, options.publicOrigin);
    if (mutationRefusal !== null)
      return jsonError(c, mutationRefusal, mutationRefusal === "origin_not_allowed" ? 403 : 415);
    const guard = await requireAdministrator(deps, c.req.raw.headers);
    if (guard.kind === "refusal") return jsonError(c, guard.error, guard.status);

    const body = await c.req.json().catch(() => null);
    const parsed = updatePasswordPolicyRequestSchema.safeParse(body);
    if (!parsed.success) return jsonError(c, "invalid_body", 400);

    let configuration: PasswordPolicyConfiguration;
    try {
      configuration = await updatePasswordPolicyConfiguration({
        db: options.database.db,
        change: parsed.data,
        actorId: guard.actorId,
      });
    } catch (error) {
      if (error instanceof SettingRevisionConflictError) return jsonError(c, "revision_conflict", 409);
      throw error;
    }

    recordAdminEvent({
      event: "password.policy.updated",
      actorId: guard.actorId,
      actorRole: guard.actorRole,
      settingKey: PASSWORD_POLICY_KEY,
      outcome: "applied",
      requestId: c.get("requestId"),
    });
    return c.json(configuration satisfies PasswordPolicyConfiguration);
  });

  return app;
}
