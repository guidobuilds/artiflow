import { useEffect, useRef, useState } from "react";

import {
  accessScreenOf,
  currentVersionPath,
  loginReturnHref,
  type AccessAction,
  type AccessReason,
} from "@artiflow/domain/artifact-access";
import { Icon } from "@/components/ui/icon.tsx";
import { useOnline } from "@/lib/use-online.ts";
import { signOut } from "../lib/auth-client.ts";

export type AccessScreenProps = {
  reason: AccessReason;
  email?: string | null;
  versionNumber?: number | null;
  returnTo?: string;
  focusTitle?: boolean;
  onRetry?: () => void;
};

const currentAddress = (): string =>
  typeof window === "undefined" ? "/" : `${window.location.pathname}${window.location.search}${window.location.hash}`;

const PRIMARY =
  "inline-flex h-11 cursor-pointer items-center justify-center rounded-[10px] bg-fg px-[18px] text-[14px] leading-none font-medium text-bg no-underline transition-opacity duration-120 hover:opacity-[0.86] disabled:cursor-not-allowed disabled:opacity-40";
const SECONDARY =
  "inline-flex h-11 cursor-pointer items-center justify-center rounded-[10px] border border-line-strong bg-transparent px-[18px] text-[14px] leading-none font-medium text-fg no-underline transition-colors duration-120 hover:bg-surface-3 disabled:cursor-not-allowed disabled:opacity-40";

export function AccessScreen({
  reason,
  email = null,
  versionNumber = null,
  returnTo,
  focusTitle = false,
  onRetry,
}: AccessScreenProps) {
  const screen = accessScreenOf(reason, { email, versionNumber });
  const address = returnTo ?? currentAddress();
  const heading = useRef<HTMLHeadingElement>(null);
  const online = useOnline();
  const wasOffline = useRef(!online);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    document.title = screen.title;
  }, [screen.title]);

  useEffect(() => {
    if (focusTitle) heading.current?.focus();
  }, [focusTitle]);

  useEffect(() => {
    const recovered = wasOffline.current && online;
    wasOffline.current = !online;
    if (recovered && reason === "net" && onRetry !== undefined) onRetry();
  }, [online, onRetry, reason]);

  const switchAccount = () => {
    if (busy) return;
    setBusy(true);
    void signOut().then(() => {
      window.location.assign(loginReturnHref(address));
    });
  };

  const actionNode = (action: AccessAction, index: number) => {
    const className = index === 0 ? PRIMARY : SECONDARY;
    if (action.kind === "sign-in")
      return (
        <a key={action.kind} href={loginReturnHref(address)} className={className}>
          {action.label}
        </a>
      );
    if (action.kind === "switch-account")
      return (
        <button key={action.kind} type="button" onClick={switchAccount} disabled={busy} className={className}>
          {action.label}
        </button>
      );
    if (action.kind === "go-library")
      return (
        <a key={action.kind} href="/library" className={className}>
          {action.label}
        </a>
      );
    if (action.kind === "open-current")
      return (
        <a key={action.kind} href={currentVersionPath(address)} className={className}>
          {action.label}
        </a>
      );
    if (onRetry !== undefined)
      return (
        <button key={action.kind} type="button" onClick={onRetry} className={className}>
          {action.label}
        </button>
      );
    return (
      <a key={action.kind} href={address} className={className}>
        {action.label}
      </a>
    );
  };

  return (
    <div className="@container flex min-h-dvh flex-col bg-bg text-fg">
      <header className="flex h-[52px] shrink-0 items-center gap-0.5 border-b border-line bg-bg px-2 @max-[680px]:gap-0 @max-[680px]:px-1">
        {reason === "login" || reason === "link" || reason === "expired" ? null : (
          <a
            href="/library"
            aria-label="Back to library"
            className="grid size-9 shrink-0 place-items-center rounded-lg text-fg no-underline transition-colors duration-120 hover:bg-hover @max-[680px]:size-11"
          >
            <Icon name="left" className="size-[18px]" />
          </a>
        )}
        <span className="inline-flex items-center px-2 text-[16px] leading-none font-semibold tracking-[-0.03em] whitespace-nowrap @max-[680px]:px-1.5">
          artiflow
          <span aria-hidden="true" className="ml-0.5 inline-block size-[6px] rounded-full bg-accent" />
        </span>
      </header>
      <main className="grid flex-1 place-content-center justify-items-center px-6 pb-[52px] text-center">
        <Icon name={screen.icon} strokeWidth={1.1} className="mb-[17.5px] size-[46px] text-accent-text" />
        <h1
          ref={heading}
          tabIndex={-1}
          className="m-0 max-w-full text-balance text-[32px] leading-[1.15] font-semibold tracking-[-0.02em] text-fg outline-none @max-[680px]:text-[27px]"
        >
          {screen.title}
        </h1>
        <p className="m-0 mt-[14px] max-w-[42ch] text-[16px] leading-[1.5] text-fg-muted">{screen.text}</p>
        <div className="mt-[24.5px] flex flex-wrap justify-center gap-2.5">
          {screen.actions.map((action, index) => actionNode(action, index))}
        </div>
      </main>
    </div>
  );
}
