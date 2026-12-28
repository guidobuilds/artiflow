import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { isShareRole } from "@artiflow/contracts/shares";
import { rendersDoc, rendersScene } from "@artiflow/domain/kinds";

import { listLinks, type PublicLinkRow } from "../lib/auth-client.ts";
import { DOC_CURRENT_VERSION } from "../doc/doc-pin-options.ts";
import { ArtifactWindowButton } from "../components/chrome/artifact-popover.tsx";
import { Avatar, UserAvatar } from "../components/ui/avatar.tsx";
import { Icon } from "../components/ui/icon.tsx";
import { Select } from "../components/ui/select.tsx";
import { ToolbarButton } from "../components/ui/toolbar.tsx";
import { useToast } from "../components/ui/toast.tsx";
import { queryKeys } from "../query/keys.ts";
import { useSessionUser } from "../query/session.ts";
import { shareRows } from "../query/shares.ts";
import { cn } from "../lib/utils.ts";
import { useDeliveryEdit } from "./delivery-edit.ts";
import { InviteRow } from "./invite-row.tsx";
import { useLinkConfirmations } from "./link-confirmations.ts";
import { isPinned, pinnedLabel, tabsOfLink } from "./link-delivery.ts";
import { useNewDelivery } from "./new-delivery.ts";
import { LINK_COPY_REASON, usePublicLink } from "./public-link.ts";
import { useFocusReturn, useFocusTargets } from "./share-focus.ts";
import { frameSizes, type ShareFrame } from "./share-frame.ts";
import { useSharePeople } from "./share-people.ts";
import { ROLE_OPTIONS } from "./share-roles.ts";
import { dayOf, useShareableContent } from "./shareable-content.ts";

export function ShareContent({
  artifactId,
  kind,
  currentTabId,
  frame = "container",
  portalContainer,
}: {
  artifactId: string;
  kind?: string;
  currentTabId?: string;
  frame?: ShareFrame;
  portalContainer?: HTMLElement | null;
}) {
  const sizes = frameSizes(frame);
  const commentsOffered = kind === undefined || !rendersScene(kind);
  const tabsOffered = kind === undefined || rendersDoc(kind);
  const toast = useToast();
  const client = useQueryClient();
  const owner = useSessionUser();
  const [busy, setBusy] = useState<string | null>(null);
  const [linkOptionsOpen, setLinkOptionsOpen] = useState(false);
  const [previewSrc, setPreviewSrc] = useState<string | null>(null);
  const focus = useFocusTargets();
  const {
    setFocusAfter,
    emailRef,
    copyLinkRef,
    createLinkRef,
    turnOffLinkRef,
    renewLinkRef,
    keepItRef,
    cancelRenewRef,
    roleSelects,
  } = focus;
  const {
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
  } = useSharePeople({ artifactId, client, toast, busy, setBusy, emailRef, setFocusAfter });
  const linkQuery = useQuery({ queryKey: queryKeys.artifact.links(artifactId), queryFn: () => listLinks(artifactId) });
  const { revisions, doc, docPinOptions, docEmpty, knownTabs, knownTabIds, tabNameOf, initialTabId } =
    useShareableContent({ artifactId, currentTabId, tabsOffered });
  const links = shareRows(linkQuery.data);
  const {
    linkError,
    setLinkError,
    knownUrl,
    setKnownUrl,
    urlField,
    setUrlField,
    setSelectedLinkId,
    activeLinks,
    activeLink,
    publicOn,
    copyAddress,
    toggleComments,
    patchSelected,
    toggleDownloads,
  } = usePublicLink({ artifactId, links, client, toast, busy, setBusy });
  const {
    editOpen,
    setEditOpen,
    editName,
    setEditName,
    setEditTabs,
    editPin,
    setEditPin,
    widenConfirm,
    setWidenConfirm,
    selectedEditTabs,
    saveEditDelivery,
    pinCurrentSelection,
    pinDocSelection,
  } = useDeliveryEdit({
    artifactId,
    client,
    toast,
    busy,
    setBusy,
    activeLink,
    setLinkError,
    patchSelected,
    tabsOffered,
    revisions,
    knownTabs,
    knownTabIds,
    tabNameOf,
  });
  const {
    pin,
    setPin,
    newDeliveryOpen,
    setNewDeliveryOpen,
    newName,
    setNewName,
    setNewTabs,
    newDownloads,
    setNewDownloads,
    newComments,
    setNewComments,
    defaultNewTabs,
    turnOn,
    previewNewDelivery,
  } = useNewDelivery({
    artifactId,
    client,
    busy,
    setBusy,
    setLinkError,
    setKnownUrl,
    setUrlField,
    setSelectedLinkId,
    copyAddress,
    setFocusAfter,
    setPreviewSrc,
    doc,
    docPinOptions,
    tabsOffered,
    commentsOffered,
    initialTabId,
    knownTabIds,
  });
  const deliveryLabel = (link: PublicLinkRow): string => {
    if (typeof link.name === "string" && link.name.trim() !== "") return link.name.trim();
    const linkTabs = tabsOfLink(link);
    if (linkTabs === null) return "Main only (legacy)";
    return linkTabs.map(tabNameOf).join(", ") || "Main";
  };
  const tabsSummary = (link: PublicLinkRow): string => {
    const linkTabs = tabsOfLink(link);
    return linkTabs === null ? "Main only" : linkTabs.map(tabNameOf).join(", ");
  };
  const { turnOffOpen, setTurnOffOpen, renewOpen, setRenewOpen, closeTurnOff, closeRenew, turnOff, renew } =
    useLinkConfirmations({
      artifactId,
      client,
      toast,
      busy,
      setBusy,
      activeLink,
      setLinkError,
      setKnownUrl,
      setUrlField,
      setSelectedLinkId,
      copyAddress,
      setEditOpen,
      setPreviewSrc,
      setFocusAfter,
    });
  useFocusReturn(focus, { shares, links, publicOn, linkOptionsOpen, turnOffOpen, renewOpen });

  const openNewDelivery = () => {
    setEditOpen(false);
    setWidenConfirm(null);
    setTurnOffOpen(false);
    setPreviewSrc(null);
    setLinkError(null);
    setPin(null);
    setNewTabs(null);
    setNewDownloads(false);
    setNewComments(false);
    setNewDeliveryOpen(true);
  };

  const openEditDelivery = () => {
    if (!activeLink) return;
    setNewDeliveryOpen(false);
    setTurnOffOpen(false);
    setPreviewSrc(null);
    setLinkError(null);
    setWidenConfirm(null);
    setEditName(activeLink.name ?? "");
    const linkTabs = tabsOfLink(activeLink);
    setEditTabs(linkTabs !== null ? [...linkTabs] : ["main"]);
    setEditPin(DOC_CURRENT_VERSION);
    setEditOpen(true);
  };

  const previewActiveDelivery = () => {
    if (!activeLink) return;
    setPreviewSrc(
      `/api/artifacts/${encodeURIComponent(artifactId)}/delivery-preview?linkId=${encodeURIComponent(activeLink.id)}`,
    );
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
            Sharing could not be loaded. {shares.detail}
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
          {publicOn
            ? activeLinks.length > 1
              ? `${activeLinks.length} public deliveries`
              : "Anyone with the link can view"
            : "No public link"}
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
            onClick={openNewDelivery}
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
            <ToolbarButton
              label="Create another delivery"
              icon="plus"
              size="sm"
              className={cn("h-8 w-8", sizes.square)}
              tooltipAlign="end"
              disabledReason={busy === "link" ? "One moment" : undefined}
              onClick={openNewDelivery}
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

      {links.kind === "ready" && !publicOn ? (
        <p className="mt-1 mb-0 text-[12px] text-fg-muted">Only people you invite can open it.</p>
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

      {publicOn && !turnOffOpen && activeLinks.length > 1 ? (
        <div className="mt-2 grid grid-cols-[minmax(0,1fr)] gap-1.5" role="group" aria-label="Public deliveries">
          {activeLinks.map((link) => (
            <button
              key={link.id}
              type="button"
              aria-pressed={activeLink?.id === link.id}
              className={cn(
                "flex min-h-9 min-w-0 cursor-pointer items-center justify-between gap-2 rounded-[7px] border px-2.5 text-left text-[13px] transition-colors",
                activeLink?.id === link.id
                  ? "border-line-strong bg-surface-2 text-fg"
                  : "border-line bg-transparent text-fg-muted hover:text-fg",
              )}
              onClick={() => {
                setSelectedLinkId(link.id);
                setEditOpen(false);
                setWidenConfirm(null);
                setPreviewSrc(null);
                setTurnOffOpen(false);
              }}
            >
              <span className="min-w-0 truncate">{deliveryLabel(link)}</span>
              <span className="flex-none text-[12px] text-fg-muted">{isPinned(link) ? pinnedLabel(link) : "Live"}</span>
            </button>
          ))}
        </div>
      ) : null}

      {turnOffOpen ? (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-2">
          <p className="m-0 text-[13px] text-fg-muted">
            Turn off this link? It stops working right away for everyone who has it.
          </p>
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
          {publicOn && activeLink ? (
            <label className={cn("flex h-9 cursor-pointer items-center gap-2 text-[14px] text-fg", sizes.h)}>
              <span aria-hidden="true" className="w-[18px] flex-none" />
              <span className="min-w-0 flex-1">Allow downloads</span>
              <input
                type="checkbox"
                className="m-0 mr-[9px] size-[18px] flex-none cursor-pointer accent-[var(--fg)]"
                checked={activeLink.downloads}
                disabled={busy === "link"}
                onChange={(event) => toggleDownloads(event.target.checked)}
              />
            </label>
          ) : null}
          {publicOn && activeLink ? (
            <div className="grid grid-cols-[minmax(0,1fr)] gap-1.5">
              <p className="m-0 text-[12.5px] text-fg-muted">
                Tabs: {tabsSummary(activeLink)} ·{" "}
                {isPinned(activeLink)
                  ? activeLink.pinnedRevisionNumber === null
                    ? "Pinned version"
                    : `Pinned to version ${activeLink.pinnedRevisionNumber}`
                  : "Live link"}
              </p>
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  className={cn(
                    "inline-flex cursor-pointer items-center border-0 bg-transparent p-0 text-[13px] text-fg-muted underline underline-offset-[3px] transition-colors duration-120 hover:text-fg",
                    sizes.h,
                  )}
                  onClick={openEditDelivery}
                >
                  Edit delivery
                </button>
                <button
                  type="button"
                  className={cn(
                    "inline-flex cursor-pointer items-center border-0 bg-transparent p-0 text-[13px] text-fg-muted underline underline-offset-[3px] transition-colors duration-120 hover:text-fg",
                    sizes.h,
                  )}
                  onClick={previewActiveDelivery}
                >
                  Preview as recipient
                </button>
              </div>
            </div>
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

      {newDeliveryOpen && !turnOffOpen ? (
        <section
          aria-label="New delivery"
          className="mt-2 grid grid-cols-[minmax(0,1fr)] gap-2 rounded-[8px] border border-line bg-surface-2 p-2.5"
        >
          <p className="m-0 text-[13px] text-fg-muted">
            Choose the tabs and mode, then review the delivery before sharing.
          </p>
          <label className="grid grid-cols-[minmax(0,1fr)] gap-1 text-[12.5px] text-fg-muted">
            Delivery name
            <input
              type="text"
              aria-label="Delivery name"
              placeholder="Optional name, e.g. Client proposal"
              maxLength={80}
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
              className={cn(
                "w-full min-w-0 rounded-md border border-line-strong bg-bg px-2.5 text-[13px] text-fg outline-none",
                sizes.h,
              )}
            />
          </label>
          {tabsOffered ? (
            <fieldset className="m-0 grid grid-cols-[minmax(0,1fr)] gap-1 border-0 p-0">
              <legend className="text-[12.5px] text-fg-muted">Tabs in this delivery</legend>
              {knownTabs.map((tab) => {
                const checked = defaultNewTabs.includes(tab.tabId);
                const label = tab.name.trim() === "" ? (tab.tabId === "main" ? "Main" : tab.tabId) : tab.name;
                return (
                  <label key={tab.tabId} className="flex min-h-8 cursor-pointer items-center gap-2 text-[13px] text-fg">
                    <input
                      type="checkbox"
                      className="m-0 size-4 shrink-0 accent-[var(--fg)]"
                      checked={checked}
                      onChange={(event) => {
                        if (!event.target.checked && defaultNewTabs.length <= 1) return;
                        setNewTabs(
                          event.target.checked
                            ? [...defaultNewTabs, tab.tabId]
                            : defaultNewTabs.filter((entry) => entry !== tab.tabId),
                        );
                      }}
                    />
                    <span>{label}</span>
                  </label>
                );
              })}
              <p className="m-0 text-[12px] text-fg-muted">
                New tabs are not added automatically. The current tab starts selected.
              </p>
            </fieldset>
          ) : null}
          <div className="grid grid-cols-[minmax(0,1fr)] gap-1">
            <span className="text-[12.5px] text-fg-muted">Link mode</span>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Link mode">
              <button
                type="button"
                aria-pressed={pin === null}
                className={cn(
                  "min-h-8 cursor-pointer rounded-[7px] border px-2.5 text-[12.5px]",
                  pin === null ? "border-line-strong bg-bg text-fg" : "border-line bg-transparent text-fg-muted",
                )}
                onClick={() => setPin(null)}
              >
                Live link
              </button>
              <button
                type="button"
                aria-pressed={pin !== null}
                disabled={!doc && revisions.length === 0}
                className={cn(
                  "min-h-8 cursor-pointer rounded-[7px] border px-2.5 text-[12.5px] disabled:cursor-not-allowed disabled:opacity-50",
                  pin !== null ? "border-line-strong bg-bg text-fg" : "border-line bg-transparent text-fg-muted",
                )}
                onClick={() => setPin(doc ? DOC_CURRENT_VERSION : (revisions[0]?.id ?? null))}
              >
                Pinned version
              </button>
            </div>
            <p className="m-0 text-[12px] text-fg-muted">
              {pin === null
                ? "Live links show a notice and follow the latest saved content and title."
                : "Pinned links keep their title, tabs and resources stable until you update them."}
            </p>
            {doc ? (
              <p className="m-0 text-[12px] text-fg-muted">
                {docPinOptions.length <= 1
                  ? "Pinning the current version saves a snapshot of the latest content for this link. No named versions yet: save one from History to pin it here."
                  : "Pinning the current version saves a snapshot of the latest content for this link; named versions keep their saved content."}
              </p>
            ) : null}
            {doc && docEmpty && pin !== null ? (
              <p role="note" className="m-0 text-[12px] text-danger-text">
                This document is still empty: the link will show an empty page until you add content.
              </p>
            ) : null}
          </div>
          {pin !== null ? (
            doc ? (
              <Select
                label="Version the link stays on"
                className={cn("w-full", sizes.h)}
                value={pin}
                options={docPinOptions}
                search={docPinOptions.length > 8 ? "Search versions" : undefined}
                portalContainer={portalContainer}
                onChange={(next) => setPin(next)}
              />
            ) : (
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
            )
          ) : null}
          <label className="flex min-h-8 cursor-pointer items-center gap-2 text-[13px] text-fg">
            <input
              type="checkbox"
              className="m-0 size-4 shrink-0 accent-[var(--fg)]"
              checked={newDownloads}
              onChange={(event) => setNewDownloads(event.target.checked)}
            />
            <span>Allow downloads</span>
          </label>
          {commentsOffered ? (
            <label className="flex min-h-8 cursor-pointer items-center gap-2 text-[13px] text-fg">
              <input
                type="checkbox"
                className="m-0 size-4 shrink-0 accent-[var(--fg)]"
                checked={newComments}
                onChange={(event) => setNewComments(event.target.checked)}
              />
              <span>Show comments to visitors</span>
            </label>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <ArtifactWindowButton className={sizes.h} onClick={previewNewDelivery} disabled={busy === "link"}>
              Preview as recipient
            </ArtifactWindowButton>
            <ArtifactWindowButton
              primary
              className={sizes.h}
              onClick={turnOn}
              disabled={busy === "link" || defaultNewTabs.length === 0 || (pin !== null && pin === "")}
            >
              Create link
            </ArtifactWindowButton>
            <ArtifactWindowButton
              className={sizes.h}
              onClick={() => {
                setNewDeliveryOpen(false);
                setNewTabs(null);
                setPin(null);
              }}
              disabled={busy === "link"}
            >
              Cancel
            </ArtifactWindowButton>
          </div>
        </section>
      ) : null}

      {editOpen && activeLink && !turnOffOpen ? (
        <section
          aria-label="Edit delivery"
          className="mt-2 grid grid-cols-[minmax(0,1fr)] gap-2 rounded-[8px] border border-line bg-surface-2 p-2.5"
        >
          <label className="grid grid-cols-[minmax(0,1fr)] gap-1 text-[12.5px] text-fg-muted">
            Delivery name
            <input
              type="text"
              aria-label="Delivery name in edit"
              placeholder="Optional name"
              maxLength={80}
              value={editName}
              onChange={(event) => setEditName(event.target.value)}
              className={cn(
                "w-full min-w-0 rounded-md border border-line-strong bg-bg px-2.5 text-[13px] text-fg outline-none",
                sizes.h,
              )}
            />
          </label>
          {tabsOffered ? (
            <fieldset className="m-0 grid grid-cols-[minmax(0,1fr)] gap-1 border-0 p-0">
              <legend className="text-[12.5px] text-fg-muted">Tabs in this delivery</legend>
              {knownTabs.map((tab) => {
                const label = tab.name.trim() === "" ? (tab.tabId === "main" ? "Main" : tab.tabId) : tab.name;
                const legacyLock = tabsOfLink(activeLink) === null && tab.tabId !== "main";
                const checked = selectedEditTabs.includes(tab.tabId);
                return (
                  <label
                    key={tab.tabId}
                    className={cn(
                      "flex min-h-8 items-center gap-2 text-[13px]",
                      legacyLock ? "cursor-not-allowed text-fg-disabled" : "cursor-pointer text-fg",
                    )}
                  >
                    <input
                      type="checkbox"
                      className="m-0 size-4 shrink-0 accent-[var(--fg)]"
                      checked={checked}
                      disabled={legacyLock}
                      onChange={(event) => {
                        if (!event.target.checked && selectedEditTabs.length <= 1) return;
                        setEditTabs(
                          event.target.checked
                            ? [...selectedEditTabs, tab.tabId]
                            : selectedEditTabs.filter((entry) => entry !== tab.tabId),
                        );
                      }}
                    />
                    <span>{label}</span>
                  </label>
                );
              })}
              {tabsOfLink(activeLink) === null ? (
                <p className="m-0 text-[12px] text-fg-muted">Legacy links stay on Main only.</p>
              ) : null}
            </fieldset>
          ) : null}
          {doc ? (
            <Select
              label="Version the link stays on"
              className={cn("w-full", sizes.h)}
              value={editPin}
              options={docPinOptions}
              search={docPinOptions.length > 8 ? "Search versions" : undefined}
              portalContainer={portalContainer}
              onChange={(next) => setEditPin(next)}
            />
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            {!isPinned(activeLink) ? (
              <ArtifactWindowButton
                className={sizes.h}
                onClick={
                  doc
                    ? () =>
                        void pinDocSelection(editPin, () => {
                          setEditOpen(false);
                          toast.toast("Delivery pinned");
                        })
                    : pinCurrentSelection
                }
                disabled={busy === "link"}
              >
                Use a pinned version
              </ArtifactWindowButton>
            ) : (
              <>
                <ArtifactWindowButton
                  className={sizes.h}
                  onClick={
                    doc
                      ? () =>
                          void pinDocSelection(editPin, () => {
                            setEditOpen(false);
                            toast.toast("Pinned version updated");
                          })
                      : () =>
                          patchSelected({ repinToCurrent: true }, () => {
                            setEditOpen(false);
                            toast.toast("Pinned version updated");
                          })
                  }
                  disabled={busy === "link"}
                >
                  Update pinned version
                </ArtifactWindowButton>
                <ArtifactWindowButton
                  className={sizes.h}
                  onClick={() =>
                    patchSelected({ pinnedRevisions: null }, () => {
                      setEditOpen(false);
                      toast.toast("Delivery now follows the latest content");
                    })
                  }
                  disabled={busy === "link"}
                >
                  Follow latest content
                </ArtifactWindowButton>
              </>
            )}
          </div>
          {widenConfirm === null ? (
            <div className="flex flex-wrap gap-2">
              <ArtifactWindowButton primary className={sizes.h} onClick={saveEditDelivery} disabled={busy === "link"}>
                Save delivery
              </ArtifactWindowButton>
              <ArtifactWindowButton
                className={sizes.h}
                onClick={() => {
                  setEditOpen(false);
                  setWidenConfirm(null);
                }}
                disabled={busy === "link"}
              >
                Cancel
              </ArtifactWindowButton>
            </div>
          ) : (
            <div className="grid grid-cols-[minmax(0,1fr)] gap-2">
              <p className="m-0 text-[13px] text-fg-muted">
                Add tabs to this link? Adding {widenConfirm.added.map(tabNameOf).join(", ")} grants access to everyone
                who already has the link.
              </p>
              <div className="flex flex-wrap gap-2">
                <ArtifactWindowButton
                  primary
                  className={sizes.h}
                  onClick={() => {
                    const pending = widenConfirm;
                    setWidenConfirm(null);
                    patchSelected(pending.patch, () => {
                      setEditOpen(false);
                      toast.toast("Delivery updated");
                    });
                  }}
                  disabled={busy === "link"}
                >
                  Add tabs and save
                </ArtifactWindowButton>
                <ArtifactWindowButton
                  className={sizes.h}
                  onClick={() => setWidenConfirm(null)}
                  disabled={busy === "link"}
                >
                  Cancel
                </ArtifactWindowButton>
              </div>
            </div>
          )}
        </section>
      ) : null}

      {previewSrc !== null ? (
        <section aria-label="Recipient preview" className="mt-2 grid grid-cols-[minmax(0,1fr)] gap-1.5">
          <div className="flex items-center gap-2">
            <span className="min-w-0 flex-1 text-[12.5px] text-fg-muted">
              Recipient preview: this is what a visitor with this link can read.
            </span>
            <button
              type="button"
              className="flex-none cursor-pointer border-0 bg-transparent p-0 text-[12.5px] text-fg-muted underline underline-offset-[3px] hover:text-fg"
              onClick={() => setPreviewSrc(null)}
            >
              Close preview
            </button>
          </div>
          <iframe
            title="Recipient preview"
            src={previewSrc}
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            className="h-[420px] max-h-[60vh] w-full min-w-0 rounded-[8px] border border-line bg-bg"
          />
        </section>
      ) : null}

      {linkOptionsOpen && !turnOffOpen ? (
        <div className="mt-2 grid grid-cols-[minmax(0,1fr)] gap-2">
          {publicOn && activeLink ? (
            <>
              <p className="m-0 text-[13px] text-fg-muted">
                {!isPinned(activeLink)
                  ? "This link follows the latest publication."
                  : activeLink.pinnedRevisionNumber === null
                    ? "This link stays on its pinned version; newer publications do not change it."
                    : `This link stays on version ${activeLink.pinnedRevisionNumber}; newer publications do not change it.`}
              </p>
              {renewOpen ? (
                <div className="grid grid-cols-[minmax(0,1fr)] gap-2">
                  <p className="m-0 text-[13px] text-fg-muted">
                    Renew this link? The current address stops working for everyone who has it.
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
                  onChange={() => setPin(doc ? DOC_CURRENT_VERSION : (revisions[0]?.id ?? null))}
                />
                Stay on one version
              </label>
              {pin !== null ? (
                doc ? (
                  <Select
                    label="Version the link stays on"
                    className={cn("w-full", sizes.h)}
                    value={pin}
                    options={docPinOptions}
                    search={docPinOptions.length > 8 ? "Search versions" : undefined}
                    portalContainer={portalContainer}
                    onChange={(next) => setPin(next)}
                  />
                ) : (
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
                )
              ) : null}
            </fieldset>
          )}
        </div>
      ) : null}
    </div>
  );
}
