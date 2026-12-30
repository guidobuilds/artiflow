import { useState, type FormEvent } from "react";
import { useQuery, type QueryClient } from "@tanstack/react-query";
import { DEFAULT_SHARE_ROLE, type ShareRole } from "@artiflow/contracts/shares";

import {
  createShare,
  listShares,
  revokeShare,
  shareEmailLooksValid,
  updateShareRole,
  type ManageResult,
  type ShareGrant,
} from "../lib/auth-client.ts";
import type { useToast } from "../components/ui/toast.tsx";
import { queryKeys } from "../query/keys.ts";
import { invalidateShareList, shareRows } from "../query/shares.ts";
import type { ShareFocus } from "./share-focus.ts";
import { SHARE_TEXT } from "./share-model.ts";
import { settleInvite, settleRemove, settleRole } from "./share-requests.ts";

export const SHARE_TIMEOUT = { timeoutMs: 15_000 };

export function useSharePeople({
  artifactId,
  client,
  toast,
  begin,
  finish,
  focusOn,
  tellIfClosed,
  onLost,
}: {
  artifactId: string;
  client: QueryClient;
  toast: ReturnType<typeof useToast>["toast"];
  begin: (work: string) => boolean;
  finish: () => void;
  focusOn: ShareFocus;
  tellIfClosed: (message: string) => boolean;
  onLost: () => void;
}) {
  const queryKey = queryKeys.artifact.shares(artifactId);
  const shareQuery = useQuery({
    queryKey: queryKeys.artifact.shares(artifactId),
    queryFn: () => listShares(artifactId, SHARE_TIMEOUT),
    refetchOnMount: "always",
  });
  const shares = shareRows(shareQuery.data);
  const [email, setEmailValue] = useState("");
  const [inviteRole, setInviteRole] = useState<ShareRole>(DEFAULT_SHARE_ROLE);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [roleError, setRoleError] = useState<{ grantId: string; message: string } | null>(null);

  const readPeople = async () => {
    await client.cancelQueries({ queryKey });
    return client.fetchQuery({ queryKey, queryFn: () => listShares(artifactId, SHARE_TIMEOUT), staleTime: 0 });
  };

  const updateRows = (change: (rows: ShareGrant[]) => ShareGrant[]) => {
    client.setQueryData<ManageResult<ShareGrant[]>>(queryKey, (current) =>
      current?.ok ? { ...current, value: change(current.value) } : current,
    );
    void invalidateShareList(client, artifactId);
  };

  const setEmail = (value: string) => {
    setEmailValue(value);
    setInviteError(null);
  };

  const invite = async (event: FormEvent) => {
    event.preventDefault();
    if (!shareEmailLooksValid(email)) {
      setInviteError(SHARE_TEXT.invalidEmail);
      focusOn("email");
      return;
    }
    if (!begin("invite")) return;
    const target = email.trim();
    setInviteError(null);
    const settled = await settleInvite({
      invite: () => createShare(artifactId, target, inviteRole, SHARE_TIMEOUT),
      readPeople,
      email: target,
    });
    finish();
    if (settled.kind === "lost") return onLost();
    if (settled.kind !== "done") {
      const message = settled.kind === "failed" ? settled.message : SHARE_TEXT.inviteFailed;
      if (tellIfClosed(message)) return;
      setInviteError(message);
      focusOn("email");
      return;
    }
    const grant = settled.value;
    updateRows((rows) => (rows.some((row) => row.id === grant.id) ? rows : [...rows, grant]));
    setEmailValue("");
    focusOn("email");
    toast(`${grant.email} now has access`);
  };

  const changeRole = async (grant: ShareGrant, role: ShareRole) => {
    if (role === grant.role || !begin(grant.id)) return;
    setRoleError(null);
    const settled = await settleRole({
      change: () => updateShareRole(artifactId, grant.id, role, SHARE_TIMEOUT),
      readPeople,
      grantId: grant.id,
      role,
    });
    finish();
    if (settled.kind === "lost") return onLost();
    if (settled.kind === "failed") {
      if (!tellIfClosed(settled.message)) setRoleError({ grantId: grant.id, message: settled.message });
      return;
    }
    if (settled.kind === "gone") {
      updateRows((rows) => rows.filter((row) => row.id !== grant.id));
      focusOn("people-title");
      toast(SHARE_TEXT.personGone, { tone: "info" });
      return;
    }
    updateRows((rows) => rows.map((row) => (row.id === grant.id ? { ...row, role } : row)));
    toast("Role changed");
  };

  const removeGrant = async (grant: ShareGrant): Promise<{ removed: boolean; message: string | null }> => {
    if (!begin("remove")) return { removed: false, message: null };
    setRoleError(null);
    const settled = await settleRemove({
      remove: () => revokeShare(artifactId, grant.id, SHARE_TIMEOUT),
      readPeople,
      grantId: grant.id,
    });
    finish();
    if (settled.kind === "lost") {
      onLost();
      return { removed: false, message: null };
    }
    if (settled.kind === "failed") return { removed: false, message: settled.message };
    updateRows((rows) => rows.filter((row) => row.id !== grant.id));
    toast(`${grant.email} no longer has access`);
    return { removed: true, message: null };
  };

  return {
    shareQuery,
    shares,
    email,
    setEmail,
    inviteRole,
    setInviteRole,
    inviteError,
    invite,
    roleError,
    changeRole,
    removeGrant,
  };
}
