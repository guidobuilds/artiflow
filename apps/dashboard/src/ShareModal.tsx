import { useEffect, useRef, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { DEFAULT_SHARE_ROLE, isShareRole, type ShareRole } from "@artiflow/contracts/shares";
import { rendersScene } from "@artiflow/domain/kinds";

import {
  createLink,
  createShare,
  listLinks,
  listShares,
  revokeLink,
  revokeShare,
  rotateLink,
  setLinkShowComments,
  shareEmailLooksValid,
  updateShareRole,
  type ManageResult,
  type PublicLinkRow,
  type ShareGrant,
} from "./auth-client.ts";
import { listRevisions } from "./revisions/revisions-api.ts";
import { ArtifactPopover, ArtifactWindowButton } from "./components/chrome/artifact-popover.tsx";
import { Avatar, UserAvatar } from "./components/ui/avatar.tsx";
import { DISMISS_LEVEL } from "./components/ui/dismiss-stack.ts";
import { Dialog, DialogContent, DialogHead, DialogSection, DialogTitle } from "./components/ui/dialog.tsx";
import { Icon } from "./components/ui/icon.tsx";
import { Select, type SelectOption } from "./components/ui/select.tsx";
import { ToolbarButton } from "./components/ui/toolbar.tsx";
import { useToast } from "./components/ui/toast.tsx";
import { useDismissLayer } from "./components/ui/use-dismiss-layer.ts";
import { queryKeys } from "./query/keys.ts";
import { useSessionUser } from "./query/session.ts";
import { invalidateLinkList, invalidateShareList, shareRows } from "./query/shares.ts";
import { cn } from "./lib/utils.ts";

const dayOf = (iso: string): string => (/^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : "date unknown");

const ROLE_LABEL: Record<ShareRole, string> = {
  reader: "Can view",
  commenter: "Can comment",
  editor: "Can edit",
};
const ROLE_ENTRIES = Object.entries(ROLE_LABEL) as [ShareRole, string][];
const ROLE_OPTIONS: SelectOption<ShareRole>[] = ROLE_ENTRIES.map(([value, label]) => ({ value, label }));
const LINK_COPY_REASON = "Renew the link to copy it: the address is only shown once";

export type ShareFrame = "container" | "viewport";

const frameSizes = (frame: ShareFrame) =>
  frame === "container"
    ? {
        h: "@max-[681px]:h-11",
        minH: "@max-[681px]:min-h-11",
        square: "@max-[681px]:h-11 @max-[681px]:w-11 @max-[681px]:min-w-11",
      }
    : {
        h: "max-[681px]:h-11",
        minH: "max-[681px]:min-h-11",
        square: "max-[681px]:h-11 max-[681px]:w-11 max-[681px]:min-w-11",
      };

const NAMED_FOCUS = [
  "email",
  "copy-link",
  "create-link",
  "turn-off-link",
  "renew-link",
  "keep-it",
  "cancel-renew",
] as const;

type NamedFocus = (typeof NAMED_FOCUS)[number];

const isNamedFocus = (value: string): value is NamedFocus => (NAMED_FOCUS as readonly string[]).includes(value);

function InviteRow({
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

export function ShareContent({
  artifactId,
  kind,
  frame = "container",
  portalContainer,
}: {
  artifactId: string;
  kind?: string;
  frame?: ShareFrame;
  portalContainer?: HTMLElement | null;
}) {
  const sizes = frameSizes(frame);
  const commentsOffered = kind === undefined || !rendersScene(kind);
  const toast = useToast();
  const client = useQueryClient();
  const owner = useSessionUser();
  const shareQuery = useQuery({
    queryKey: queryKeys.artifact.shares(artifactId),
    queryFn: () => listShares(artifactId),
  });
  const linkQuery = useQuery({ queryKey: queryKeys.artifact.links(artifactId), queryFn: () => listLinks(artifactId) });
  const revisionQuery = useQuery({
    queryKey: queryKeys.artifact.revisions(artifactId),
    queryFn: () => listRevisions(artifactId),
  });
  const revisions = revisionQuery.data?.ok === true ? revisionQuery.data.value : [];
  const shares = shareRows(shareQuery.data);
  const links = shareRows(linkQuery.data);
  const [email, setEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<ShareRole>(DEFAULT_SHARE_ROLE);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [pin, setPin] = useState<string | null>(null);
  const [knownUrl, setKnownUrl] = useState<string | null>(null);
  const [urlField, setUrlField] = useState(false);
  const [linkOptionsOpen, setLinkOptionsOpen] = useState(false);
  const [renewOpen, setRenewOpen] = useState(false);
  const [turnOffOpen, setTurnOffOpen] = useState(false);
  const [focusAfter, setFocusAfter] = useState<string | null>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const copyLinkRef = useRef<HTMLButtonElement>(null);
  const createLinkRef = useRef<HTMLButtonElement>(null);
  const turnOffLinkRef = useRef<HTMLButtonElement>(null);
  const renewLinkRef = useRef<HTMLButtonElement>(null);
  const keepItRef = useRef<HTMLButtonElement>(null);
  const cancelRenewRef = useRef<HTMLButtonElement>(null);
  const roleSelects = useRef(new Map<string, HTMLButtonElement>());

  const activeLink: PublicLinkRow | undefined =
    links.kind === "ready" ? links.rows.find((link) => link.revokedLabel === null) : undefined;
  const publicOn = activeLink !== undefined;

  const closeTurnOff = () => {
    setTurnOffOpen(false);
    setFocusAfter("turn-off-link");
  };

  const closeRenew = () => {
    setRenewOpen(false);
    setFocusAfter("renew-link");
  };

  useDismissLayer(
    turnOffOpen || renewOpen,
    () => {
      if (turnOffOpen) closeTurnOff();
      else closeRenew();
    },
    DISMISS_LEVEL.confirmation,
  );

  useEffect(() => {
    if (focusAfter === null) return;
    if (isNamedFocus(focusAfter)) {
      const target =
        focusAfter === "email"
          ? emailRef.current
          : focusAfter === "copy-link"
            ? copyLinkRef.current
            : focusAfter === "create-link"
              ? createLinkRef.current
              : focusAfter === "turn-off-link"
                ? turnOffLinkRef.current
                : focusAfter === "renew-link"
                  ? renewLinkRef.current
                  : focusAfter === "keep-it"
                    ? keepItRef.current
                    : cancelRenewRef.current;
      if (target === null) return;
      target.focus({ preventScroll: true });
      setFocusAfter(null);
      return;
    }
    if (shares.kind !== "ready") return;
    const target = roleSelects.current.get(focusAfter);
    if (target !== undefined) {
      target.focus({ preventScroll: true });
      setFocusAfter(null);
      return;
    }
    if (!shares.rows.some((row) => row.id === focusAfter)) {
      emailRef.current?.focus({ preventScroll: true });
      setFocusAfter(null);
    }
  }, [focusAfter, shares, links, publicOn, linkOptionsOpen, turnOffOpen, renewOpen]);

  const copyAddress = (url: string) => {
    const clipboard = typeof navigator === "undefined" ? undefined : navigator.clipboard;
    if (clipboard === undefined) {
      setUrlField(true);
      return;
    }
    void clipboard.writeText(url).then(
      () => {
        setUrlField(false);
        toast.toast("Link copied");
      },
      () => setUrlField(true),
    );
  };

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

  const turnOn = () => {
    if (busy !== null) return;
    setBusy("link");
    setLinkError(null);
    void createLink(artifactId, pin).then((result) => {
      setBusy(null);
      if (!result.ok) {
        setLinkError(result.error);
        return;
      }
      setKnownUrl(result.value.url);
      setUrlField(false);
      void invalidateLinkList(client, artifactId);
      copyAddress(result.value.url);
      setFocusAfter("copy-link");
    });
  };

  const turnOff = () => {
    if (!activeLink || busy !== null) return;
    setBusy("link");
    setLinkError(null);
    void revokeLink(artifactId, activeLink.id).then((result) => {
      setBusy(null);
      if (!result.ok) {
        setLinkError(result.error);
        return;
      }
      setTurnOffOpen(false);
      setRenewOpen(false);
      setKnownUrl(null);
      setUrlField(false);
      void invalidateLinkList(client, artifactId);
      toast.toast("Link turned off");
      setFocusAfter("create-link");
    });
  };

  const renew = () => {
    if (!activeLink || busy !== null) return;
    setBusy("rotate");
    setLinkError(null);
    void rotateLink(artifactId, activeLink.id).then((result) => {
      setBusy(null);
      if (!result.ok) {
        setLinkError(result.error);
        return;
      }
      setRenewOpen(false);
      setKnownUrl(result.value.url);
      setUrlField(false);
      void invalidateLinkList(client, artifactId);
      copyAddress(result.value.url);
      setFocusAfter("copy-link");
    });
  };

  const toggleComments = (showComments: boolean) => {
    if (!activeLink || busy !== null) return;
    setBusy("link");
    setLinkError(null);
    void setLinkShowComments(artifactId, activeLink.id, showComments).then((result) => {
      setBusy(null);
      if (!result.ok) setLinkError(result.error);
      else void invalidateLinkList(client, artifactId);
    });
  };

  const ownerName = owner?.name?.trim() || "You";

  return (
    <div className="min-w-0">
      <InviteRow
        email={email}
        setEmail={(value) => {
          setEmail(value);
          if (error !== null) setError(null);
        }}
        inputRef={emailRef}
        role={inviteRole}
        setRole={setInviteRole}
        busy={busy}
        error={error}
        invite={invite}
        frame={frame}
        portalContainer={portalContainer}
      />

      {shares.kind === "loading" ? (
        <div className="mt-[14px] grid grid-cols-[minmax(0,1fr)] gap-2" aria-busy="true" aria-label="Loading people">
          {[0, 1].map((index) => (
            <div key={index} className="flex h-7 min-w-0 items-center gap-2" data-share-skeleton="">
              <span className="size-7 flex-none rounded-full bg-surface-3" />
              <span className="h-3.5 min-w-0 flex-1 rounded-md bg-surface-3" />
              <span className="h-[34px] w-[132px] flex-none rounded-[7px] bg-surface-2" />
            </div>
          ))}
        </div>
      ) : null}

      {shares.kind === "error" ? (
        <div className="mt-[14px] grid grid-cols-[minmax(0,1fr)] gap-2">
          <p role="alert" className="m-0 text-[13px] text-danger-text">
            {shares.detail}
          </p>
          <ArtifactWindowButton className={cn("w-fit", sizes.h)} onClick={() => void shareQuery.refetch()}>
            Retry
          </ArtifactWindowButton>
        </div>
      ) : null}

      {shares.kind === "ready" ? (
        <div className="mt-[14px] grid grid-cols-[minmax(0,1fr)] gap-2">
          <div className="flex h-7 min-w-0 items-center gap-2">
            <UserAvatar image={owner?.image} name={owner?.name} aria-label="Your avatar" />
            <span className="min-w-0 flex-1 truncate text-[14px] text-fg">{ownerName}</span>
            <span className="pr-2 text-[13px] text-fg-muted">Owner</span>
          </div>
          {shares.rows.map((grant) => (
            <div key={grant.id} className={cn("flex min-h-[34px] min-w-0 items-center gap-2", sizes.minH)}>
              <Avatar>{grant.email.slice(0, 2).toUpperCase()}</Avatar>
              <span className="min-w-0 flex-1 truncate text-[14px] text-fg" title={`Since ${grant.createdLabel}`}>
                {grant.email}
              </span>
              <Select
                ref={(node) => {
                  if (node === null) roleSelects.current.delete(grant.id);
                  else roleSelects.current.set(grant.id, node);
                }}
                label={`Role for ${grant.email}`}
                className={cn("w-[132px] shrink-0", sizes.h)}
                value={grant.role}
                options={ROLE_OPTIONS}
                busy={busy === grant.id}
                portalContainer={portalContainer}
                action={{ label: "Remove", danger: true, onSelect: () => removeGrant(grant) }}
                onChange={(next) => {
                  if (!isShareRole(next) || next === grant.role) return;
                  changeRole(grant, next);
                }}
              />
            </div>
          ))}
        </div>
      ) : null}

      <div className="mt-3 mb-2 h-px bg-line" />

      <div className={cn("flex h-8 items-center gap-2", sizes.h)}>
        <Icon name="globe" className="size-[18px]" />
        <span className="min-w-0 flex-1 truncate text-[14px] text-fg">
          {publicOn ? "Anyone with the link can view" : "No public link"}
        </span>
        {links.kind === "ready" && !publicOn ? (
          <ToolbarButton
            ref={createLinkRef}
            label="Create public link"
            icon="plus"
            size="sm"
            className={cn("h-8 w-8", sizes.square)}
            tooltipAlign="end"
            disabledReason={busy === "link" ? "One moment" : undefined}
            onClick={turnOn}
          />
        ) : null}
        {publicOn ? (
          <>
            <ToolbarButton
              ref={copyLinkRef}
              label="Copy public link"
              icon="copy"
              size="sm"
              className={cn("h-8 w-8", sizes.square)}
              tooltipAlign="end"
              disabledReason={knownUrl === null ? LINK_COPY_REASON : undefined}
              onClick={() => {
                if (knownUrl !== null) copyAddress(knownUrl);
              }}
            />
            <ToolbarButton
              ref={turnOffLinkRef}
              label="Turn off this link"
              icon="unlink"
              size="sm"
              className={cn("h-8 w-8", sizes.square)}
              tooltipAlign="end"
              pressed={turnOffOpen}
              onClick={() => {
                if (turnOffOpen) {
                  closeTurnOff();
                  return;
                }
                setRenewOpen(false);
                setTurnOffOpen(true);
                setFocusAfter("keep-it");
              }}
            />
          </>
        ) : null}
      </div>

      {urlField && knownUrl !== null ? (
        <input
          readOnly
          aria-label="Public link address"
          value={knownUrl}
          onFocus={(event) => event.currentTarget.select()}
          className={cn(
            "mt-2 h-9 w-full min-w-0 rounded-md border border-line-strong bg-bg px-3 font-mono text-[12.5px] text-fg outline-none select-all",
            sizes.h,
          )}
        />
      ) : null}

      {links.kind === "error" ? (
        <p role="alert" className="mt-2 mb-0 text-[13px] text-danger-text">
          {links.detail}
        </p>
      ) : null}

      {linkError === null ? null : (
        <p role="alert" className="mt-2 mb-0 text-[13px] text-danger-text">
          {linkError}
        </p>
      )}

      {turnOffOpen ? (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-2">
          <p className="m-0 text-[13px] text-fg-muted">It stops working right away for everyone who has it.</p>
          <div className="flex flex-wrap gap-2">
            <ArtifactWindowButton primary className={sizes.h} onClick={turnOff} disabled={busy === "link"}>
              Turn off
            </ArtifactWindowButton>
            <ArtifactWindowButton ref={keepItRef} className={sizes.h} onClick={closeTurnOff} disabled={busy === "link"}>
              Keep it
            </ArtifactWindowButton>
          </div>
        </div>
      ) : null}
      {!turnOffOpen ? (
        <>
          {publicOn && activeLink && commentsOffered ? (
            <label className={cn("flex h-9 cursor-pointer items-center gap-2 text-[14px] text-fg", sizes.h)}>
              <span aria-hidden="true" className="w-[18px] flex-none" />
              <span className="min-w-0 flex-1">Show comments to visitors</span>
              <input
                type="checkbox"
                className="m-0 mr-[9px] size-[18px] flex-none cursor-pointer accent-[var(--fg)]"
                checked={activeLink.showComments}
                disabled={busy === "link"}
                onChange={(event) => toggleComments(event.target.checked)}
              />
            </label>
          ) : null}
        </>
      ) : null}

      {turnOffOpen ? null : (
        <div className={cn("flex h-8 items-center gap-2", sizes.h)}>
          <span aria-hidden="true" className="w-[18px] flex-none" />
          <button
            type="button"
            aria-expanded={linkOptionsOpen}
            className="inline-flex h-full cursor-pointer items-center gap-1 border-0 bg-transparent p-0 text-[13px] text-fg-muted transition-colors duration-120 hover:text-fg"
            onClick={() => setLinkOptionsOpen((current) => !current)}
          >
            Link options
            <Icon name={linkOptionsOpen ? "chev-up" : "chev"} className="size-3" />
          </button>
        </div>
      )}

      {linkOptionsOpen && !turnOffOpen ? (
        <div className="mt-2 grid grid-cols-[minmax(0,1fr)] gap-2">
          {publicOn && activeLink ? (
            <>
              <p className="m-0 text-[13px] text-fg-muted">
                {activeLink.pinnedRevisionNumber === null
                  ? "This link follows the latest publication."
                  : `This link stays on version ${activeLink.pinnedRevisionNumber}; newer publications do not change it.`}
              </p>
              {renewOpen ? (
                <div className="grid grid-cols-[minmax(0,1fr)] gap-2">
                  <p className="m-0 text-[13px] text-fg-muted">
                    The current address stops working for everyone who has it.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <ArtifactWindowButton primary className={sizes.h} onClick={renew} disabled={busy === "rotate"}>
                      Renew
                    </ArtifactWindowButton>
                    <ArtifactWindowButton
                      ref={cancelRenewRef}
                      className={sizes.h}
                      onClick={closeRenew}
                      disabled={busy === "rotate"}
                    >
                      Cancel
                    </ArtifactWindowButton>
                  </div>
                </div>
              ) : (
                <button
                  ref={renewLinkRef}
                  type="button"
                  className={cn(
                    "inline-flex w-fit cursor-pointer items-center border-0 bg-transparent p-0 text-[13px] text-fg-muted underline underline-offset-[3px] transition-colors duration-120 hover:text-fg",
                    sizes.h,
                  )}
                  onClick={() => {
                    setRenewOpen(true);
                    setFocusAfter("cancel-renew");
                  }}
                >
                  Renew link
                </button>
              )}
            </>
          ) : (
            <fieldset className="m-0 grid grid-cols-[minmax(0,1fr)] gap-1.5 border-0 p-0">
              <legend className="sr-only">Link options</legend>
              <label className={cn("flex min-h-9 cursor-pointer items-center gap-2.5 text-[13px] text-fg", sizes.minH)}>
                <input
                  type="radio"
                  name="link-scope"
                  className="size-4 accent-[var(--fg)]"
                  checked={pin === null}
                  onChange={() => setPin(null)}
                />
                Follow the latest publication
              </label>
              <label className={cn("flex min-h-9 cursor-pointer items-center gap-2.5 text-[13px] text-fg", sizes.minH)}>
                <input
                  type="radio"
                  name="link-scope"
                  className="size-4 accent-[var(--fg)]"
                  checked={pin !== null}
                  onChange={() => setPin(revisions[0]?.id ?? null)}
                />
                Stay on one version
              </label>
              {pin !== null ? (
                <Select
                  label="Version the link stays on"
                  className={cn("w-full", sizes.h)}
                  value={pin}
                  options={revisions.map((revision) => ({
                    value: revision.id,
                    label: `Version ${revision.number} · ${dayOf(revision.createdAt)}`,
                  }))}
                  search={revisions.length > 8 ? "Search versions" : undefined}
                  portalContainer={portalContainer}
                  onChange={(next) => setPin(next)}
                />
              ) : null}
            </fieldset>
          )}
        </div>
      ) : null}
    </div>
  );
}

export function ShareWindow({
  open,
  onOpenChange,
  artifactId,
  kind,
  portalContainer,
  returnFocus,
  shouldReturnFocus,
  outsideIgnoreRef,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  artifactId: string;
  kind?: string;
  portalContainer?: HTMLElement | null;
  returnFocus?: React.RefObject<HTMLElement | null>;
  shouldReturnFocus?: () => boolean;
  outsideIgnoreRef?: React.RefObject<HTMLElement | null>;
}) {
  return (
    <ArtifactPopover
      open={open}
      onOpenChange={onOpenChange}
      title="Share"
      width={340}
      align="end"
      portalContainer={portalContainer}
      returnFocus={returnFocus}
      shouldReturnFocus={shouldReturnFocus}
      outsideIgnoreRef={outsideIgnoreRef}
    >
      <ShareContent artifactId={artifactId} kind={kind} portalContainer={portalContainer} />
    </ArtifactPopover>
  );
}

export default function ShareModal({
  artifactId,
  title,
  kind,
  onClose,
  returnFocus,
}: {
  artifactId: string;
  title: string;
  kind?: string;
  onClose: () => void;
  returnFocus?: React.RefObject<HTMLElement | null>;
}) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        aria-describedby={undefined}
        className="max-w-[480px]"
        onCloseAutoFocus={(event) => {
          const target = returnFocus?.current ?? null;
          if (target === null || !target.isConnected) return;
          event.preventDefault();
          target.focus({ preventScroll: true });
        }}
      >
        <DialogHead />
        <DialogTitle className="text-[18px]">Share “{title}”</DialogTitle>
        <DialogSection className="min-h-0 grid-cols-[minmax(0,1fr)] overflow-y-auto border-t-0 pt-4 pb-6">
          <div className="min-w-0">
            <ShareContent artifactId={artifactId} kind={kind} frame="viewport" />
          </div>
        </DialogSection>
      </DialogContent>
    </Dialog>
  );
}
