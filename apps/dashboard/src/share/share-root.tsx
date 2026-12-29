import { isShareRole } from "@artiflow/contracts/shares";

import { Avatar, UserAvatar } from "../components/ui/avatar.tsx";
import { Icon } from "../components/ui/icon.tsx";
import { Select } from "../components/ui/select.tsx";
import { ToolbarButton } from "../components/ui/toolbar.tsx";
import { useSessionUser } from "../query/session.ts";
import { cn } from "../lib/utils.ts";
import { InviteRow } from "./invite-row.tsx";
import { accessSummaryOf, linkDetailOf } from "./share-model.ts";
import {
  SectionTitle,
  ShareButton,
  ShareDivider,
  ShareError,
  ShareNotice,
  type ShareViewProps,
} from "./share-parts.tsx";
import { roleOptionsOf } from "./share-roles.ts";
import { linkFocus, roleFocus } from "./share-state.ts";

function AccessSummary({ share, touch }: ShareViewProps) {
  const { shares } = share.people;
  if (shares.kind === "error" || share.links.kind === "error") {
    const failure = shares.kind === "error" ? shares : share.links.kind === "error" ? share.links : null;
    return (
      <ShareNotice icon="alert" tone="danger" title="We could not check who has access">
        {failure?.code === "unauthorized" ? <p className="m-0">{failure.detail}</p> : null}
        <ShareButton
          touch={touch}
          className="mt-1 w-fit"
          aria-busy={share.retrying ? true : undefined}
          onClick={share.retryAccess}
        >
          {share.retrying ? "Checking…" : "Try again"}
        </ShareButton>
      </ShareNotice>
    );
  }
  if (shares.kind === "loading" || share.links.kind === "loading")
    return <ShareNotice icon="users" busy title="Checking who has access" />;
  const summary = accessSummaryOf(shares.rows.length, share.activeLinks.length);
  return (
    <ShareNotice icon={summary.icon} title={summary.title}>
      <p className="m-0 text-fg-muted">{summary.detail}</p>
    </ShareNotice>
  );
}

function PeopleList({ share, touch, portalContainer }: ShareViewProps) {
  const owner = useSessionUser();
  const { shares, roleError } = share.people;
  if (shares.kind === "loading")
    return (
      <div className="grid grid-cols-[minmax(0,1fr)] gap-2" aria-busy="true" aria-label="Loading people">
        {[0, 1].map((index) => (
          <div key={index} className="flex h-9 min-w-0 items-center gap-2" data-share-skeleton="">
            <span className="size-7 flex-none rounded-full bg-surface-3" />
            <span className="h-3.5 min-w-0 flex-1 rounded-md bg-surface-3" />
            <span className="h-8 w-[132px] flex-none rounded-[7px] bg-surface-2" />
          </div>
        ))}
      </div>
    );
  if (shares.kind === "error") return null;
  const name = owner?.name?.trim() ?? "";
  const row = cn("flex min-w-0 items-center gap-2.5", touch ? "min-h-12" : "min-h-10");
  return (
    <ul aria-label="People with access" className="m-0 grid list-none grid-cols-[minmax(0,1fr)] p-0">
      <li className={row}>
        <UserAvatar image={owner?.image} name={owner?.name} aria-label="Your avatar" />
        <span className="min-w-0 flex-1 truncate text-[14px] text-fg">{name === "" ? "You" : `${name} (you)`}</span>
        <span className="pr-2 text-[13px] text-fg-muted">Owner</span>
      </li>
      {shares.rows.map((grant) => (
        <li key={grant.id}>
          <div className={row}>
            <Avatar>{grant.email.slice(0, 2).toUpperCase()}</Avatar>
            <span className="min-w-0 flex-1 truncate text-[14px] text-fg" title={grant.email}>
              {grant.email}
            </span>
            <span data-share-focus={roleFocus(grant.id)} className="contents">
              <Select
                label={`Role for ${grant.email}`}
                align="end"
                className={cn("w-[136px] shrink-0", touch && "h-11")}
                value={grant.role}
                options={roleOptionsOf(share.kind)}
                busy={share.busy === grant.id}
                portalContainer={portalContainer}
                action={{
                  label: "Remove access",
                  danger: true,
                  onSelect: () => share.show({ name: "confirm", confirm: { kind: "remove", grant } }, "confirm-cancel"),
                }}
                onChange={(next) => {
                  if (isShareRole(next)) void share.people.changeRole(grant, next);
                }}
              />
            </span>
          </div>
          {roleError?.grantId === grant.id ? <ShareError>{roleError.message}</ShareError> : null}
        </li>
      ))}
    </ul>
  );
}

function PublicLinks({ share, touch }: ShareViewProps) {
  if (share.links.kind === "error") return null;
  const loading = share.links.kind === "loading";
  const create = (
    <ShareButton touch={touch} focusKey="create-link" disabled={loading} onClick={share.openCreate}>
      Create link
    </ShareButton>
  );
  if (loading || share.activeLinks.length === 0)
    return (
      <section aria-label="Public link" className="grid grid-cols-[minmax(0,1fr)] gap-1.5">
        <SectionTitle focusKey="links-title">Public link</SectionTitle>
        <div className="flex min-w-0 items-center gap-2.5">
          <Icon name="globe" className="size-[18px] flex-none" />
          <div className="grid min-w-0 flex-1 gap-0.5" aria-busy={loading ? true : undefined}>
            <span className="text-[14px] text-fg">{loading ? "Checking public links" : "No public link"}</span>
            {loading ? null : <span className="text-[12.5px] text-fg-muted">Let people view without an account</span>}
          </div>
          {create}
        </div>
      </section>
    );
  return (
    <section aria-label="Public links" className="grid grid-cols-[minmax(0,1fr)] gap-1">
      <div className="flex min-w-0 items-center gap-2.5">
        <SectionTitle focusKey="links-title">Public links</SectionTitle>
        {create}
      </div>
      <ul className="m-0 grid list-none grid-cols-[minmax(0,1fr)] p-0">
        {share.activeLinks.map((link) => {
          const name = share.linkName(link);
          const address = share.addressOf(link.id);
          return (
            <li key={link.id} className="flex min-h-[52px] min-w-0 items-center gap-2">
              <Icon name="link" className="size-[18px] flex-none" />
              <div className="grid min-w-0 flex-1 gap-0.5">
                <span className="truncate text-[14px] text-fg" title={name}>
                  {name}
                </span>
                <span className="truncate text-[12.5px] text-fg-muted">{linkDetailOf(link, share.can)}</span>
              </div>
              {address === null ? (
                <span className="flex-none text-[12.5px] text-fg-muted">Address hidden</span>
              ) : (
                <ShareButton
                  touch={touch}
                  focusKey={`copy:${link.id}`}
                  aria-label={`Copy ${name}`}
                  onClick={() => void share.copyLink(link.id, address, `copy:${link.id}`)}
                >
                  Copy
                </ShareButton>
              )}
              <ToolbarButton
                label={`Open ${name}`}
                icon="right"
                size={touch ? "touch" : "md"}
                tooltipAlign="end"
                data-share-focus={linkFocus(link.id)}
                onClick={() => share.openLink(link.id)}
              />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function ShareRoot(props: ShareViewProps) {
  const { share, touch, portalContainer } = props;
  const { people } = share;
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <AccessSummary {...props} />
      <ShareError>{share.error}</ShareError>
      <section aria-label="People" className="grid grid-cols-[minmax(0,1fr)] gap-2">
        <SectionTitle focusKey="people-title">People</SectionTitle>
        <InviteRow
          kind={share.kind}
          email={people.email}
          setEmail={people.setEmail}
          role={people.inviteRole}
          setRole={people.setInviteRole}
          busy={share.busy}
          error={people.inviteError}
          invite={(event) => void people.invite(event)}
          touch={touch}
          portalContainer={portalContainer}
        />
        <PeopleList {...props} />
      </section>
      <ShareDivider />
      <PublicLinks {...props} />
    </div>
  );
}
