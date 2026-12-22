import type { FormEvent } from "react";
import { isShareRole, type ShareRole } from "@artiflow/contracts/shares";

import { shareEmailLooksValid } from "../lib/auth-client.ts";
import { Select } from "../components/ui/select.tsx";
import { ToolbarButton } from "../components/ui/toolbar.tsx";
import { cn } from "../lib/utils.ts";
import { frameSizes, type ShareFrame } from "./share-frame.ts";
import { ROLE_OPTIONS } from "./share-roles.ts";

export function InviteRow({
  email,
  setEmail,
  inputRef,
  role,
  setRole,
  busy,
  error,
  invite,
  frame,
  portalContainer,
}: {
  email: string;
  setEmail: (value: string) => void;
  inputRef: React.RefObject<HTMLInputElement | null>;
  role: ShareRole;
  setRole: (value: ShareRole) => void;
  busy: string | null;
  error: string | null;
  invite: (event: FormEvent) => void;
  frame: ShareFrame;
  portalContainer?: HTMLElement | null;
}) {
  const sizes = frameSizes(frame);
  const emailReady = shareEmailLooksValid(email);
  const sending = busy === "invite";
  const inviteReason = sending ? "One moment" : emailReady ? undefined : "Write an email first";
  return (
    <div>
      <form
        className={cn(
          "flex h-10 items-center gap-0.5 rounded-[9px] border border-line-strong bg-bg pr-1 pl-2.5 focus-within:border-accent",
          sizes.h,
        )}
        onSubmit={invite}
        noValidate
      >
        <input
          ref={inputRef}
          type="email"
          aria-label="Email"
          placeholder="Email"
          autoComplete="off"
          data-1p-ignore
          data-lpignore="true"
          data-form-type="other"
          className="h-full min-w-0 flex-1 border-0 bg-transparent px-0 text-[14px] text-fg outline-none placeholder:text-fg-muted"
          value={email}
          onChange={(event) => {
            setEmail(event.target.value);
          }}
        />
        <Select
          label="Role for the invitation"
          className="ml-1.5 h-8 w-[132px] shrink-0 border-0 bg-transparent ring-0 focus:bg-surface-3 focus-visible:bg-surface-3 focus-visible:ring-0 aria-expanded:bg-surface-3 enabled:hover:bg-surface-3 @max-[681px]:h-8 max-[681px]:h-8"
          value={role}
          options={ROLE_OPTIONS}
          busy={busy === "invite"}
          portalContainer={portalContainer}
          onChange={(next) => {
            if (isShareRole(next)) setRole(next);
          }}
        />
        <ToolbarButton
          label="Invite"
          icon="plus"
          size="md"
          className={cn("h-9 w-9", sizes.square)}
          disabledReason={inviteReason}
          onClick={(event) => {
            invite(event);
          }}
        />
      </form>
      {error === null ? null : (
        <p role="alert" className="mt-2 mb-0 text-[13px] text-danger-text">
          {error}
        </p>
      )}
    </div>
  );
}
