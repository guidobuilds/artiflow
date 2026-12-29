import { useId, type FormEvent } from "react";
import { isShareRole, type ShareRole } from "@artiflow/contracts/shares";

import { shareEmailLooksValid } from "../lib/auth-client.ts";
import { Button } from "../components/ui/button.tsx";
import { Select } from "../components/ui/select.tsx";
import { cn } from "../lib/utils.ts";
import { roleOptionsOf } from "./share-roles.ts";

export function InviteRow({
  kind,
  email,
  setEmail,
  role,
  setRole,
  busy,
  error,
  invite,
  touch,
  portalContainer,
}: {
  kind: string;
  email: string;
  setEmail: (value: string) => void;
  role: ShareRole;
  setRole: (value: ShareRole) => void;
  busy: string | null;
  error: string | null;
  invite: (event: FormEvent) => void;
  touch: boolean;
  portalContainer?: HTMLElement | null;
}) {
  const errorId = useId();
  const sending = busy === "invite";
  return (
    <div>
      <form className="flex min-w-0 items-center gap-2 max-[359px]:flex-wrap" onSubmit={invite} noValidate>
        <div
          className={cn(
            "flex min-w-0 flex-1 items-center rounded-[9px] border border-line-strong bg-bg pl-2.5 focus-within:border-accent",
            "max-[359px]:contents",
            touch ? "h-[46px]" : "h-10",
            error !== null && "border-danger",
          )}
        >
          <input
            type="email"
            aria-label="Email"
            aria-invalid={error === null ? undefined : true}
            aria-describedby={error === null ? undefined : errorId}
            data-share-focus="email"
            placeholder="Email"
            autoComplete="off"
            data-1p-ignore
            data-lpignore="true"
            data-form-type="other"
            className={cn(
              "h-full min-w-0 flex-1 border-0 bg-transparent px-0 text-fg outline-none placeholder:text-fg-muted",
              "max-[359px]:h-11 max-[359px]:basis-full max-[359px]:rounded-[9px] max-[359px]:border max-[359px]:border-line-strong max-[359px]:bg-bg max-[359px]:px-2.5 max-[359px]:focus:border-accent",
              touch ? "text-[16px]" : "text-[14px]",
            )}
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
          <Select
            label="Role for the invitation"
            align="end"
            className={cn(
              "w-[124px] shrink-0 border-0 bg-transparent ring-0 focus:bg-surface-3 focus-visible:bg-surface-3 focus-visible:ring-0 enabled:hover:bg-surface-3 aria-expanded:bg-surface-3",
              "max-[359px]:w-auto max-[359px]:flex-1 max-[359px]:border max-[359px]:border-line-strong",
              touch ? "h-11" : "h-[38px]",
            )}
            value={role}
            options={roleOptionsOf(kind)}
            busy={sending}
            portalContainer={portalContainer}
            onChange={(next) => {
              if (isShareRole(next)) setRole(next);
            }}
          />
        </div>
        <Button
          type="submit"
          variant={shareEmailLooksValid(email) ? "primary" : "secondary"}
          className={cn("shrink-0", touch ? "h-11" : "h-10")}
          aria-busy={sending ? true : undefined}
        >
          {sending ? "Inviting…" : "Invite"}
        </Button>
      </form>
      {error === null ? null : (
        <p id={errorId} role="alert" className="mt-2 mb-0 text-[13px] text-danger-text">
          {error}
        </p>
      )}
    </div>
  );
}
