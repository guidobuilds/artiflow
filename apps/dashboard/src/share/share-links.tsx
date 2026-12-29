import type { ReactNode } from "react";

import { Input } from "../components/ui/input.tsx";
import type { PublicLinkRow } from "../lib/auth-client.ts";
import { cn } from "../lib/utils.ts";
import { LinkFields } from "./link-fields.tsx";
import { linkSummaryRows, PUBLIC_NOTICE, type LinkDraft } from "./share-model.ts";
import {
  ShareButton,
  ShareDivider,
  ShareError,
  ShareNotice,
  SummaryRows,
  type ShareViewProps,
} from "./share-parts.tsx";
import type { ShareConfirm, ShareView } from "./share-state.ts";

export type ShareScreen = { title: string; body: ReactNode; footer?: ReactNode };

type ViewOf<N extends ShareView["name"]> = Extract<ShareView, { name: N }>;

const COPY_AGAIN = "You can copy it again from this browser tab only.";
const COPY_NOW = "Copy it now. You cannot see it again after you close this browser tab.";

function Address({ url, blocked, touch }: { url: string; blocked: boolean; touch: boolean }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-1.5">
      <Input
        readOnly
        aria-label="Link address"
        aria-describedby="share-address-note"
        data-share-focus="address"
        value={url}
        onFocus={(event) => event.currentTarget.select()}
        className={cn("font-mono text-[12.5px]", touch && "h-11")}
      />
      <p id="share-address-note" role={blocked ? "alert" : undefined} className="m-0 text-[12.5px] text-fg-muted">
        {blocked ? COPY_NOW : COPY_AGAIN}
      </p>
    </div>
  );
}

function FooterRow({ error, children }: { error?: string | null; children: ReactNode }) {
  return (
    <div className="grid w-full grid-cols-[minmax(0,1fr)] gap-2">
      <ShareError>{error ?? null}</ShareError>
      <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">{children}</div>
    </div>
  );
}

function PreviewButton({
  share,
  touch,
  draft,
  link,
}: ShareViewProps & { draft: LinkDraft; link: PublicLinkRow | null }) {
  return (
    <ShareButton
      touch={touch}
      variant="ghost"
      focusKey="preview"
      disabled={draft.tabs.length === 0 || share.versionGone(draft)}
      onClick={() => share.openPreview(draft, link)}
    >
      Preview as recipient
    </ShareButton>
  );
}

export function createScreen(props: ShareViewProps & { view: ViewOf<"create"> }): ShareScreen {
  const { share, touch, view } = props;
  const draft = share.createDraft;
  const { tabsState } = share.content;
  const creating = share.busy === "create";
  const rows = linkSummaryRows({
    draft,
    link: null,
    versions: share.content.versions,
    can: share.can,
    tabNameOf: share.content.tabNameOf,
  }).map((row) =>
    row.label === "Tabs shown" && tabsState !== "ready"
      ? { ...row, value: tabsState === "loading" ? "Loading tabs…" : "The tabs could not be loaded" }
      : row,
  );
  return {
    title: "Create public link",
    body: (
      <div className="grid grid-cols-[minmax(0,1fr)] gap-2">
        <p className="m-0 text-[13px] text-fg-muted">{PUBLIC_NOTICE}</p>
        {view.customize ? (
          <LinkFields {...props} draft={draft} baseline={null} link={null} onChange={share.setCreateDraft} />
        ) : (
          <SummaryRows rows={rows} touch={touch} />
        )}
        {tabsState === "error" ? (
          <ShareButton touch={touch} className="w-fit" onClick={share.content.retryTabs}>
            Try again
          </ShareButton>
        ) : null}
        <ShareDivider />
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          {view.customize ? (
            <ShareButton
              touch={touch}
              variant="ghost"
              className="-ml-3"
              disabled={!share.createDirty || creating}
              onClick={share.resetCreateDraft}
            >
              Use defaults
            </ShareButton>
          ) : (
            <ShareButton
              touch={touch}
              variant="ghost"
              className="-ml-3"
              focusKey="customize"
              disabled={tabsState !== "ready" || creating}
              onClick={() => share.show({ name: "create", customize: true })}
            >
              Customize
            </ShareButton>
          )}
          <PreviewButton {...props} draft={draft} link={null} />
        </div>
      </div>
    ),
    footer: (
      <FooterRow error={share.error}>
        <ShareButton
          touch={touch}
          className={touch ? "flex-1" : undefined}
          disabled={creating}
          onClick={share.cancelCreate}
        >
          Cancel
        </ShareButton>
        <ShareButton
          touch={touch}
          variant="primary"
          className={touch ? "flex-1" : undefined}
          aria-busy={creating ? true : undefined}
          disabled={tabsState !== "ready" || draft.tabs.length === 0 || share.versionGone(draft)}
          onClick={() => void share.create()}
        >
          {creating ? "Creating…" : "Create link"}
        </ShareButton>
      </FooterRow>
    ),
  };
}

export function createdScreen({ share, touch, view }: ShareViewProps & { view: ViewOf<"created"> }): ShareScreen {
  const { can, content } = share;
  const verb = view.renewed ? "Address renewed" : "Link created";
  const name = view.draft.name.trim();
  const shown = can.tabs ? view.draft.tabs.map(content.tabNameOf).join(", ") : "Public link";
  const rows = linkSummaryRows({
    draft: view.draft,
    link: null,
    versions: content.versions,
    can,
    tabNameOf: content.tabNameOf,
  }).map((row) =>
    row.label === "Content" && view.pinnedNumber !== null
      ? { ...row, value: `Pinned, version ${view.pinnedNumber}` }
      : row,
  );
  return {
    title: view.copied ? `${verb} and copied` : verb,
    body: (
      <div className="grid grid-cols-[minmax(0,1fr)] gap-3">
        <ShareNotice icon="check" title={`“${name === "" ? shown : name}” is on`}>
          <p className="m-0 text-fg-muted">
            {view.renewed
              ? "The old address no longer works. Send this one to the people who should keep access."
              : "Send it to the people who should see this."}
          </p>
        </ShareNotice>
        <Address url={view.url} blocked={!view.copied || share.copyBlocked} touch={touch} />
        <SummaryRows rows={rows} touch={touch} />
      </div>
    ),
    footer: (
      <FooterRow>
        <ShareButton touch={touch} className={touch ? "flex-1" : undefined} onClick={share.goBack}>
          Done
        </ShareButton>
        <ShareButton
          touch={touch}
          variant="primary"
          focusKey="copy"
          className={touch ? "flex-1" : undefined}
          onClick={() => void share.copyLink(view.linkId, view.url, "copy")}
        >
          Copy link
        </ShareButton>
      </FooterRow>
    ),
  };
}

export function linkScreen(props: ShareViewProps & { view: ViewOf<"link"> }): ShareScreen {
  const { share, touch, view } = props;
  const link = share.linkOf(view.linkId);
  const { edit } = share;
  if (link === null || edit === null)
    return {
      title: "Public link",
      body: <p className="m-0 text-[14px] text-fg">This link is no longer on. Go back to see who has access.</p>,
      footer: (
        <FooterRow>
          <ShareButton touch={touch} onClick={share.goBack}>
            Back to Share
          </ShareButton>
        </FooterRow>
      ),
    };
  const address = share.addressOf(link.id);
  const working = share.busy !== null;
  const saving = share.busy === "save";
  const from = { name: "link", linkId: link.id } as const;
  const renew = (
    <ShareButton
      touch={touch}
      variant="ghost"
      focusKey="renew"
      disabled={working}
      onClick={() => {
        if (share.editDirty) share.leave("renew");
        else share.show({ name: "confirm", confirm: { kind: "renew", from, linkId: link.id } }, "confirm-cancel");
      }}
    >
      Renew address
    </ShareButton>
  );
  return {
    title: share.linkName(link),
    body: (
      <div className="grid grid-cols-[minmax(0,1fr)] gap-3">
        {address === null ? (
          <ShareNotice title="The address cannot be shown again here">
            <p className="m-0 text-fg-muted">
              To share with someone new, create another link. Renewing stops the current address for everyone who has
              it.
            </p>
            <div className="mt-1 flex flex-wrap items-center gap-1">
              <ShareButton touch={touch} disabled={working} onClick={() => share.leave("create")}>
                Create another link
              </ShareButton>
              {renew}
            </div>
          </ShareNotice>
        ) : (
          <div className="grid grid-cols-[minmax(0,1fr)] gap-1.5">
            <Address url={address} blocked={share.copyBlocked} touch={touch} />
            <div className="flex flex-wrap items-center gap-1">
              <ShareButton touch={touch} focusKey="copy" onClick={() => void share.copyLink(link.id, address, "copy")}>
                Copy link
              </ShareButton>
              {renew}
            </div>
          </div>
        )}
        <LinkFields {...props} draft={edit.draft} baseline={edit.baseline} link={link} onChange={share.setEditDraft} />
        <p className="m-0 text-[12.5px] text-fg-muted">{PUBLIC_NOTICE}</p>
        <ShareDivider />
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <span className="-ml-3">
            <PreviewButton {...props} draft={edit.draft} link={link} />
          </span>
          <ShareButton
            touch={touch}
            variant="danger-ghost"
            focusKey="turn-off"
            disabled={working}
            onClick={() =>
              share.show({ name: "confirm", confirm: { kind: "turn-off", from, linkId: link.id } }, "confirm-cancel")
            }
          >
            Turn off link
          </ShareButton>
        </div>
      </div>
    ),
    footer: (
      <FooterRow error={share.error}>
        <span className="min-w-0 flex-1 text-[13px] text-fg-muted">
          {saving ? "Saving…" : share.editDirty ? "Unsaved changes" : "No changes"}
        </span>
        <ShareButton
          touch={touch}
          variant={share.editDirty ? "primary" : "secondary"}
          focusKey="save"
          aria-busy={saving ? true : undefined}
          disabled={!share.editDirty || edit.draft.tabs.length === 0 || share.versionGone(edit.draft)}
          onClick={() => void share.save()}
        >
          Save changes
        </ShareButton>
      </FooterRow>
    ),
  };
}

function ConfirmFooter({
  touch,
  busy,
  cancel,
  onCancel,
  action,
  working,
  danger = false,
  onAction,
}: {
  touch: boolean;
  busy: boolean;
  cancel: string;
  onCancel: () => void;
  action: string;
  working: string;
  danger?: boolean;
  onAction: () => void;
}) {
  return (
    <FooterRow>
      <ShareButton
        touch={touch}
        focusKey="confirm-cancel"
        className={touch ? "flex-1" : undefined}
        aria-disabled={busy ? true : undefined}
        onClick={onCancel}
      >
        {cancel}
      </ShareButton>
      <ShareButton
        touch={touch}
        variant={danger ? "danger" : "primary"}
        className={touch ? "flex-1" : undefined}
        aria-busy={busy ? true : undefined}
        onClick={onAction}
      >
        {busy ? working : action}
      </ShareButton>
    </FooterRow>
  );
}

function Failure({ message }: { message: string }) {
  const end = message.indexOf(". ");
  const title = end === -1 ? message.replace(/\.$/, "") : message.slice(0, end);
  return (
    <ShareNotice icon="alert" tone="danger" title={title}>
      {end === -1 ? null : <p className="m-0">{message.slice(end + 2)}</p>}
    </ShareNotice>
  );
}

const joinNames = (names: string[]): string => new Intl.ListFormat("en", { type: "conjunction" }).format(names);

export function confirmScreen({ share, touch, confirm }: ShareViewProps & { confirm: ShareConfirm }): ShareScreen {
  const text = (children: ReactNode, failure: string | null = share.error) => (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-3">
      <p className="m-0 text-[14px] text-fg">{children}</p>
      {failure === null ? null : <Failure message={failure} />}
    </div>
  );
  const common = { touch, busy: share.busy !== null, onCancel: share.goBack };
  if (confirm.kind === "remove")
    return {
      title: "Remove access?",
      body: text(
        <>
          <span className="[overflow-wrap:anywhere]">{confirm.grant.email}</span> will no longer be able to open this.
          {share.activeLinks.length > 0 ? " A public link that is on keeps working for anyone who has it." : ""}
        </>,
      ),
      footer: (
        <ConfirmFooter
          {...common}
          danger
          cancel="Keep access"
          action="Remove access"
          working="Removing…"
          onAction={() => void share.remove(confirm.grant)}
        />
      ),
    };
  if (confirm.kind === "discard")
    return {
      title: "Discard changes?",
      body: text(
        confirm.from.name === "create"
          ? "The link has not been created. The settings you chose will be lost."
          : "Your changes to this link have not been saved.",
        null,
      ),
      footer: (
        <ConfirmFooter
          {...common}
          danger
          cancel="Keep editing"
          action="Discard"
          working="Discard"
          onAction={() => share.discard(confirm)}
        />
      ),
    };
  const link = share.linkOf(confirm.linkId);
  const name = link === null ? "this link" : `“${share.linkName(link)}”`;
  if (confirm.kind === "turn-off")
    return {
      title: `Turn off ${name}?`,
      body: text("The link stops working right away for everyone who has it. People you invited keep their access."),
      footer: (
        <ConfirmFooter
          {...common}
          danger
          cancel="Keep link"
          action="Turn off link"
          working="Turning off…"
          onAction={() => void share.turnOff(confirm.linkId)}
        />
      ),
    };
  if (confirm.kind === "renew")
    return {
      title: `Renew the address of ${name}?`,
      body: text("The current address stops working right away for everyone who has it. You get a new one to send."),
      footer: (
        <ConfirmFooter
          {...common}
          cancel="Keep address"
          action="Renew address"
          working="Renewing…"
          onAction={() => void share.renew(confirm.linkId)}
        />
      ),
    };
  const added =
    share.edit === null
      ? []
      : share.edit.draft.tabs.filter((tabId) => share.edit?.baseline.tabs.includes(tabId) !== true);
  return {
    title: added.length === 1 ? "Add a tab to this link?" : "Add tabs to this link?",
    body: text(
      `Everyone who already has this link will also see ${joinNames(added.map(share.content.tabNameOf))}. Your other changes are saved too.`,
    ),
    footer: (
      <ConfirmFooter
        {...common}
        cancel="Keep editing"
        action="Add and save"
        working="Saving…"
        onAction={() => void share.save(true)}
      />
    ),
  };
}
