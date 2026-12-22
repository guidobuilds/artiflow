import type { EmailDelivery } from "@artiflow/contracts/email";

import type { PurgeContent } from "../../admin/purge.ts";

export type RoleGrantResult = "missing" | "unchanged" | "changed";

export type RoleRevokeResult = "missing" | "not-administrator" | "revoked";

export type LifecycleResult = "missing" | "unchanged" | "changed";

export type PurgeResult = "missing" | "target-missing" | "same-account" | "purged";

export type InviteResult = { kind: "created"; link: string; delivery?: EmailDelivery } | { kind: "email-in-use" };

export type ResetLinkResult = { kind: "issued"; link: string; delivery?: EmailDelivery } | { kind: "no-account" };

export type AccountRef = { id: string };

export type AccountsStore = {
  grantAdministrator(email: string): Promise<RoleGrantResult>;
  revokeAdministrator(email: string): Promise<RoleRevokeResult>;
  listAdministrators(): Promise<string[]>;
  invite(email: string, publicOrigin: string): Promise<InviteResult>;
  issueResetLink(email: string, publicOrigin: string): Promise<ResetLinkResult>;
  findAccount(email: string): Promise<AccountRef | null>;
  deactivateAccount(userId: string): Promise<LifecycleResult>;
  reactivateAccount(userId: string): Promise<LifecycleResult>;
  purgeAccount(input: { userId: string; content: PurgeContent }): Promise<PurgeResult>;
};

export type AccountsDeps = { store: AccountsStore; publicOrigin: string };
