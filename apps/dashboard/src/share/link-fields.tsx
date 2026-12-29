import { useId, type ReactNode } from "react";

import { DOC_CURRENT_VERSION } from "../doc/doc-pin-options.ts";
import { Input } from "../components/ui/input.tsx";
import { Segmented, SegmentedItem } from "../components/ui/segmented.tsx";
import { MultiSelect, Select } from "../components/ui/select.tsx";
import { Switch } from "../components/ui/switch.tsx";
import type { PublicLinkRow } from "../lib/auth-client.ts";
import { cn } from "../lib/utils.ts";
import {
  dayOf,
  isLegacyLink,
  KEEP_PIN,
  LINK_NAME_MAX,
  SHARE_TEXT,
  withContent,
  type LinkDraft,
} from "./share-model.ts";
import { FieldRow, ShareButton, ShareError, type ShareViewProps } from "./share-parts.tsx";

const keptLabelOf = (link: PublicLinkRow): string => {
  const date = typeof link.pinnedPublishedAt === "string" ? ` · ${dayOf(link.pinnedPublishedAt)}` : "";
  return link.pinnedRevisionNumber === null ? "Version in use" : `Version ${link.pinnedRevisionNumber}${date}`;
};

export function LinkFields({
  share,
  touch,
  portalContainer,
  draft,
  baseline,
  link,
  onChange,
}: ShareViewProps & {
  draft: LinkDraft;
  baseline: LinkDraft | null;
  link: PublicLinkRow | null;
  onChange: (draft: LinkDraft) => void;
}) {
  const nameId = useId();
  const commentsHintId = useId();
  const { can, content } = share;
  const pinned = draft.content.mode !== "live";
  const commentsHint = pinned ? "Not available on a pinned link" : undefined;
  const working = share.busy !== null;
  const control = cn("w-[190px] shrink-0", touch && "h-11");
  const legacy = link !== null && isLegacyLink(link);
  const gone = share.versionGone(draft);
  const kept = link !== null && baseline?.content.mode === "keep";
  const canPin = kept || (content.versionsState === "ready" && content.versions.length > 0);
  const options = [
    ...(kept ? [{ value: KEEP_PIN, label: keptLabelOf(link), meta: "In use" }] : []),
    ...content.versions
      .filter((option) => !kept || option.value !== link.pinnedRevisionId)
      .map(({ value, label }) => ({ value, label })),
  ];
  const selected = draft.content.mode === "version" ? draft.content.versionId : KEEP_PIN;
  const publishes = content.doc && draft.content.mode === "version" && draft.content.versionId === DOC_CURRENT_VERSION;
  const contentHint: ReactNode = pinned
    ? publishes
      ? `${link === null ? "Creating the link" : "Saving"} publishes the current content. The link stays on it until you update it.`
      : "Stays on this version until you update it."
    : can.tabs
      ? "People see every saved change, even before you publish."
      : "People always see the latest version.";

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-1">
      {can.tabs ? (
        <FieldRow
          label="Tabs shown"
          touch={touch}
          hint={
            legacy ? "This older link can only show the Main tab. Create another link to share other tabs." : undefined
          }
        >
          {legacy ? (
            <span className="text-[13px] text-fg-muted">{share.content.tabNameOf("main")}</span>
          ) : (
            <MultiSelect
              label="Tabs shown"
              className={control}
              align="end"
              values={draft.tabs}
              minSelected={1}
              options={content.knownTabs.map((tab) => ({ value: tab.tabId, label: tab.name }))}
              busy={content.tabsState === "loading" || working}
              invalid={draft.tabs.length === 0}
              portalContainer={portalContainer}
              onChange={(tabs) => onChange({ ...draft, tabs })}
            />
          )}
        </FieldRow>
      ) : null}
      {draft.tabs.length === 0 ? <ShareError>{SHARE_TEXT.noTabs}</ShareError> : null}
      <FieldRow label="Content" touch={touch}>
        <Segmented label="Content">
          <SegmentedItem
            pressed={!pinned}
            disabled={working}
            className={touch ? "h-11" : undefined}
            onClick={() => onChange(withContent(draft, { mode: "live" }))}
          >
            Live
          </SegmentedItem>
          <SegmentedItem
            pressed={pinned}
            disabled={working || (!pinned && !canPin)}
            className={cn("disabled:cursor-not-allowed disabled:opacity-50", touch && "h-11")}
            onClick={() => {
              if (!pinned) onChange(share.choosePinned(draft, baseline));
            }}
          >
            Pinned
          </SegmentedItem>
        </Segmented>
      </FieldRow>
      {pinned ? (
        <FieldRow label="Version" touch={touch}>
          <Select
            label="Version"
            className={control}
            align="end"
            value={selected}
            options={options}
            placeholder="Choose a version"
            invalid={gone}
            busy={working}
            search={options.length > 8 ? "Search versions" : undefined}
            portalContainer={portalContainer}
            onChange={(value) =>
              onChange(
                withContent(draft, value === KEEP_PIN ? { mode: "keep" } : { mode: "version", versionId: value }),
              )
            }
          />
        </FieldRow>
      ) : null}
      {gone ? <ShareError>{SHARE_TEXT.versionGone}</ShareError> : null}
      <p className="m-0 pb-1 text-[12.5px] text-fg-muted">{contentHint}</p>
      {!pinned && !canPin ? (
        <p className="m-0 pb-1 text-[12.5px] text-fg-muted">
          {content.versionsState === "loading"
            ? "Looking for versions to pin…"
            : content.versionsState === "error"
              ? "Pinning is not available: the versions could not be loaded."
              : "Pinning is not available until there is a published version."}
          {content.versionsState === "error" ? (
            <ShareButton touch={touch} variant="ghost" onClick={content.retryVersions}>
              Try again
            </ShareButton>
          ) : null}
        </p>
      ) : null}
      {pinned && content.docEmpty && publishes ? (
        <p role="note" className="m-0 pb-1 text-[12.5px] text-danger-text">
          This document is still empty, so the link will show an empty page.
        </p>
      ) : null}
      {can.downloads ? (
        <FieldRow label="Allow downloads" touch={touch}>
          <Switch
            aria-label="Allow downloads"
            className={touch ? "after:absolute after:-inset-x-1.5 after:-inset-y-3" : undefined}
            checked={draft.downloads}
            disabled={working}
            onCheckedChange={(downloads) => onChange({ ...draft, downloads })}
          />
        </FieldRow>
      ) : null}
      {can.comments ? (
        <FieldRow label="Show comments" touch={touch} hint={commentsHint} hintId={commentsHintId}>
          <Switch
            aria-label="Show comments"
            aria-describedby={commentsHint === undefined ? undefined : commentsHintId}
            className={touch ? "after:absolute after:-inset-x-1.5 after:-inset-y-3" : undefined}
            checked={draft.comments}
            disabled={pinned || working}
            onCheckedChange={(comments) => onChange({ ...draft, comments })}
          />
        </FieldRow>
      ) : null}
      <div className={cn("flex min-w-0 items-center gap-3 py-0.5", touch ? "min-h-12" : "min-h-10")}>
        <label htmlFor={nameId} className="min-w-0 flex-1 text-[14px] text-fg">
          Link name
        </label>
        <Input
          id={nameId}
          className={cn("w-[190px] shrink-0 px-2.5", touch ? "h-11 text-[16px]" : "h-9 text-[13px]")}
          placeholder="Optional"
          maxLength={LINK_NAME_MAX}
          value={draft.name}
          readOnly={working}
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
        />
      </div>
    </div>
  );
}
