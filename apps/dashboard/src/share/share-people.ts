import { useState, type FormEvent, type RefObject } from "react";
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

export function useSharePeople({
  artifactId,
  client,
  toast,
  busy,
  setBusy,
  emailRef,
  setFocusAfter,
}: {
  artifactId: string;
  client: QueryClient;
  toast: ReturnType<typeof useToast>;
  busy: string | null;
  setBusy: (value: string | null) => void;
  emailRef: RefObject<HTMLInputElement | null>;
  setFocusAfter: (value: string | null) => void;
}) {
  const shareQuery = useQuery({
    queryKey: queryKeys.artifact.shares(artifactId),
    queryFn: () => listShares(artifactId),
  });
  const shares = shareRows(shareQuery.data);
  const [email, setEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<ShareRole>(DEFAULT_SHARE_ROLE);
  const [error, setError] = useState<string | null>(null);

  const invite = (event: FormEvent) => {
    event.preventDefault();
    if (busy !== null || !shareEmailLooksValid(email)) return;
    const target = email.trim();
    const role = inviteRole;
    setBusy("invite");
    setError(null);
    void createShare(artifactId, target, role).then((result) => {
      setBusy(null);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      client.setQueryData<ManageResult<ShareGrant[]>>(queryKeys.artifact.shares(artifactId), (current) =>
        current?.ok ? { ...current, value: [...current.value, result.value] } : current,
      );
      setEmail("");
      emailRef.current?.focus({ preventScroll: true });
      void invalidateShareList(client, artifactId);
      toast.toast("Invitation sent");
    });
  };

  const changeRole = (grant: ShareGrant, role: ShareRole) => {
    if (busy !== null) return;
    setBusy(grant.id);
    setError(null);
    void updateShareRole(artifactId, grant.id, role).then((result) => {
      setBusy(null);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      client.setQueryData<ManageResult<ShareGrant[]>>(queryKeys.artifact.shares(artifactId), (current) =>
        current?.ok
          ? {
              ...current,
              value: current.value.map((row) => (row.id === grant.id ? { ...row, role: result.value.role } : row)),
            }
          : current,
      );
      void invalidateShareList(client, artifactId);
      toast.toast("Role changed");
    });
  };

  const removeGrant = (grant: ShareGrant) => {
    if (busy !== null) return;
    const rows = shares.kind === "ready" ? shares.rows : [];
    const index = rows.findIndex((row) => row.id === grant.id);
    const nextId = index >= 0 ? rows[index + 1]?.id : undefined;
    setBusy(grant.id);
    setError(null);
    void revokeShare(artifactId, grant.id).then((result) => {
      setBusy(null);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      client.setQueryData<ManageResult<ShareGrant[]>>(queryKeys.artifact.shares(artifactId), (current) =>
        current?.ok ? { ...current, value: current.value.filter((row) => row.id !== grant.id) } : current,
      );
      setFocusAfter(nextId ?? "email");
      void invalidateShareList(client, artifactId);
      toast.toast(`Removed ${grant.email}`);
    });
  };

  return {
    shareQuery,
    shares,
    email,
    setEmail,
    inviteRole,
    setInviteRole,
    error,
    setError,
    invite,
    changeRole,
    removeGrant,
  };
}
