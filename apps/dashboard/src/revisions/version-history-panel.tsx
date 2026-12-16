import { useEffect, useId, useMemo, useState } from "react";

import type { ArtifactControls } from "@artiflow/domain/artifact-controls";

import { ArtifactPanel } from "@/components/chrome/artifact-panel.tsx";
import { PanelSkeletonCards } from "@/components/comments/panel-skeleton.tsx";
import type { CommentThreadsStatus } from "@/components/comments/comment-types.ts";
import { Button } from "@/components/ui/button.tsx";
import { Icon } from "@/components/ui/icon.tsx";
import { ToolbarButton } from "@/components/ui/toolbar.tsx";
import { cn } from "@/lib/utils.ts";
import { groupVersions, versionFullTimeLabel, versionTimeLabel } from "./version-groups.ts";
import type { Version } from "./revisions-api.ts";

const BUTTON = "@max-[681px]:h-11 @max-[681px]:min-w-11 @max-[681px]:px-3";

export type VersionHistoryPanelProps = {
  versions: readonly Version[];
  status: CommentThreadsStatus;
  currentId: string | null;
  viewingId: string | null;
  controls: ArtifactControls;
  note?: string | null;
  notice?: string | null;
  restoringId: string | null;
  restoreBlockedReason?: string | null;
  comparing?: boolean;
  onView: (id: string) => void;
  onCompare: (id: string) => void;
  onRestore: (version: Version) => void;
  onRetry: () => void;
  onClose: () => void;
};

export function VersionHistoryPanel({
  versions,
  status,
  currentId,
  viewingId,
  controls,
  note = null,
  notice = null,
  restoringId,
  restoreBlockedReason = null,
  comparing = false,
  onView,
  onCompare,
  onRestore,
  onRetry,
  onClose,
}: VersionHistoryPanelProps) {
  const groups = useMemo(() => groupVersions(versions), [versions]);
  const onScreenId = viewingId ?? currentId;
  const baseId = useId();
  const [openGroups, setOpenGroups] = useState<Set<string>>(() => {
    const open = new Set<string>();
    for (const group of groups) {
      const newest = group[0];
      if (newest === undefined) continue;
      if (newest.id !== onScreenId && group.some((version) => version.id === onScreenId)) open.add(newest.id);
    }
    return open;
  });
  useEffect(() => {
    for (const group of groups) {
      const newest = group[0];
      if (newest === undefined || newest.id === onScreenId) continue;
      if (!group.some((version) => version.id === onScreenId)) continue;
      setOpenGroups((current) => (current.has(newest.id) ? current : new Set(current).add(newest.id)));
    }
  }, [groups, onScreenId]);
  const loadingFirst = status === "loading" && versions.length === 0;
  const card = (version: Version) => {
    const onScreen = version.id === onScreenId;
    const isCurrent = version.id === currentId;
    const canView = controls.viewVersion.kind !== "absent" && (version.id !== onScreenId || comparing);
    const canCompare = controls.compareVersions.kind !== "absent" && !(comparing && version.id === onScreenId);
    const canRestore = controls.restoreVersion.kind !== "absent";
    const showButtons = version.id !== currentId;
    const restoreBlocked =
      restoringId !== null
        ? "One moment"
        : restoreBlockedReason !== null
          ? restoreBlockedReason
          : controls.restoreVersion.kind === "blocked"
            ? controls.restoreVersion.reason
            : undefined;
    return (
      <article
        key={version.id}
        aria-current={onScreen ? "true" : undefined}
        className={cn(
          "mt-2 rounded-[10px] border p-[11px_12px]",
          onScreen ? "border-line-strong bg-surface" : "border-line bg-transparent",
        )}
      >
        <div className="flex items-center gap-2">
          <span className="text-[14px] leading-[1.45] font-bold">v{version.number}</span>
          <time
            dateTime={version.createdAt}
            title={versionFullTimeLabel(version.createdAt)}
            className="flex-none text-[13px] leading-[1.45] text-fg-muted whitespace-nowrap"
          >
            {versionTimeLabel(version.createdAt)}
          </time>
          <span className="min-w-0 flex-1" aria-hidden="true" />
          {showButtons ? (
            <div className="flex shrink-0 items-center gap-0.5">
              {canView ? (
                <ToolbarButton
                  label={`View version ${version.number}`}
                  tooltip="View this version"
                  icon="eye"
                  size="sm"
                  tooltipAlign="end"
                  onClick={() => onView(version.id)}
                  className={BUTTON}
                />
              ) : null}
              {canCompare ? (
                <ToolbarButton
                  label={`Compare version ${version.number} with the current one`}
                  tooltip="Compare with the current one"
                  icon="compare"
                  size="sm"
                  tooltipAlign="end"
                  onClick={() => onCompare(version.id)}
                  className={BUTTON}
                />
              ) : null}
              {canRestore ? (
                <ToolbarButton
                  label={`Restore version ${version.number}`}
                  tooltip="Restore this version"
                  icon="undo"
                  size="sm"
                  tooltipAlign="end"
                  disabledReason={restoreBlocked}
                  onClick={() => onRestore(version)}
                  className={BUTTON}
                />
              ) : null}
            </div>
          ) : null}
        </div>
        {isCurrent ? <p className="mt-1 text-[13px] leading-[1.45] text-fg-muted">Current version</p> : null}
      </article>
    );
  };
  return (
    <ArtifactPanel id="version-history" title="Version history" busy={loadingFirst} onClose={onClose}>
      {note === null ? null : <p className="mt-2 text-[13px] leading-[1.45] text-fg-muted">{note}</p>}
      {notice === null ? null : (
        <p role="alert" className="mt-2 text-[13px] leading-[1.45] text-danger-text">
          {notice}
        </p>
      )}
      {status === "error" ? (
        <div role="alert" className="grid justify-items-start gap-2 pt-2 text-[13px] text-fg-muted">
          <p>Could not load version history.</p>
          <Button size="sm" onClick={onRetry}>
            Retry
          </Button>
        </div>
      ) : null}
      {loadingFirst ? <PanelSkeletonCards /> : null}
      {status !== "error" && !loadingFirst ? (
        <div>
          {groups.map((group) => {
            const newest = group[0];
            if (newest === undefined) return null;
            const earlier = group.slice(1);
            const isOpen = openGroups.has(newest.id);
            const listId = `${baseId}-${newest.id}`;
            return (
              <section key={newest.id}>
                {card(newest)}
                {earlier.length > 0 ? (
                  <>
                    <button
                      type="button"
                      aria-expanded={isOpen}
                      aria-controls={listId}
                      onClick={() =>
                        setOpenGroups((current) => {
                          const next = new Set(current);
                          if (next.has(newest.id)) next.delete(newest.id);
                          else next.add(newest.id);
                          return next;
                        })
                      }
                      className="mt-2 flex h-8 cursor-pointer items-center gap-1 border-0 bg-transparent px-0 text-[13px] text-fg-muted hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent @max-[681px]:h-11"
                    >
                      <span>
                        {isOpen ? "Hide" : "Show"} {earlier.length} earlier{" "}
                        {earlier.length === 1 ? "version" : "versions"}
                      </span>
                      <Icon name="chev" className={cn("size-3.5 transition-transform", isOpen && "rotate-180")} />
                    </button>
                    <div id={listId} hidden={!isOpen}>
                      {isOpen ? earlier.map((version) => card(version)) : null}
                    </div>
                  </>
                ) : null}
              </section>
            );
          })}
        </div>
      ) : null}
    </ArtifactPanel>
  );
}
