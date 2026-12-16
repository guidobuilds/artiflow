import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import type { ArtifactControls, ControlState } from "@artiflow/domain/artifact-controls";

import { ArtifactPanel } from "@/components/chrome/artifact-panel.tsx";
import { PanelSkeletonCards } from "@/components/comments/panel-skeleton.tsx";
import { ToolbarButton } from "@/components/ui/toolbar.tsx";
import { useSessionUser } from "@/query/session.ts";
import { versionFullTimeLabel, versionTimeLabel } from "@/revisions/version-groups.ts";
import { queryKeys } from "../../query/keys.ts";
import { canWithdrawSuggestion, suggestionRows, type SuggestionEntry } from "../../viewer-blocks.ts";
import {
  decideMessage,
  decideSuggestion,
  documentView,
  listSuggestions,
  type Suggestion,
  type SuggestionVerdict,
} from "../../suggestions-api.ts";
import { ONE_MOMENT_REASON } from "./document-bar-items.ts";

export const useOpenSuggestions = (artifactId: string, tabId: string) =>
  useQuery({
    queryKey: queryKeys.artifact.suggestions(artifactId, tabId),
    queryFn: () => listSuggestions(artifactId, tabId, "open"),
  });

const documentBlocks = (artifactId: string, tabId: string) =>
  useQuery({
    queryKey: queryKeys.artifact.documentView(artifactId, tabId),
    queryFn: () => documentView(artifactId, tabId),
  });

const loadMessage = (code: string): string =>
  code === "forbidden"
    ? "You can read this document but not review its suggestions."
    : code === "unknown_tab" || code === "not_found"
      ? "This tab is gone, so its suggestions cannot be reviewed."
      : "The suggestions for this document could not be loaded.";

const groupsOf = (rows: readonly SuggestionEntry[]): Map<string, SuggestionEntry[]> => {
  const groups = new Map<string, SuggestionEntry[]>();
  for (const row of rows) {
    const entries = groups.get(row.suggestionId) ?? [];
    entries.push(row);
    groups.set(row.suggestionId, entries);
  }
  return groups;
};

const CARD_BUTTON = "@max-[681px]:h-11 @max-[681px]:min-w-11";

export type SuggestionCardProps = {
  entries: readonly SuggestionEntry[];
  decide: ControlState;
  withdrawable: boolean;
  reason?: string;
  onDecide: (verdict: SuggestionVerdict) => void;
};

export function SuggestionCard({ entries, decide, withdrawable, reason, onDecide }: SuggestionCardProps) {
  const header = entries[0];
  if (header === undefined) return null;
  const canDecide = decide.kind !== "absent";
  const blockedReason = reason ?? (decide.kind === "blocked" ? decide.reason : undefined);
  return (
    <li className="mt-2 rounded-[10px] border border-line-strong bg-surface px-3 py-[11px]">
      <div className="flex h-8 items-center gap-2">
        <b className="min-w-0 truncate text-[14px] font-bold">{header.authorLabel}</b>
        <time
          dateTime={header.createdAt}
          title={versionFullTimeLabel(header.createdAt)}
          className="shrink-0 text-[13px] text-fg-muted"
        >
          {versionTimeLabel(header.createdAt)}
        </time>
        <span className="flex-1" />
        {canDecide ? (
          <span className="flex shrink-0 items-center gap-0.5">
            {withdrawable ? (
              <ToolbarButton
                label="Withdraw suggestion"
                icon="undo"
                size="sm"
                className={CARD_BUTTON}
                disabledReason={blockedReason}
                onClick={() => onDecide("withdraw")}
              />
            ) : null}
            <ToolbarButton
              label="Reject suggestion"
              icon="x"
              size="sm"
              className={CARD_BUTTON}
              disabledReason={blockedReason}
              onClick={() => onDecide("reject")}
            />
            <ToolbarButton
              label="Accept suggestion"
              icon="check"
              size="sm"
              className={CARD_BUTTON}
              disabledReason={blockedReason}
              onClick={() => onDecide("accept")}
            />
          </span>
        ) : null}
      </div>
      <ul className="mt-1.5 grid gap-2 text-[14px]">
        {entries.map((entry) => (
          <li key={`${entry.suggestionId}-${entry.blockId}`}>
            <p className="m-0 text-fg-muted">
              {entry.opLabel}
              {entry.line === null ? "" : ` · line ${entry.line}`}
            </p>
            {entry.markdown === null ? null : (
              <pre className="mt-1.5 max-h-40 overflow-auto whitespace-pre-wrap rounded-[6px] border border-line bg-bg px-2.5 py-2 font-mono text-[13px] text-fg-muted">
                {entry.markdown}
              </pre>
            )}
          </li>
        ))}
      </ul>
    </li>
  );
}

export default function DocumentSuggestions({
  artifactId,
  tabId,
  controls,
  editRefused,
  onClose,
}: {
  artifactId: string;
  tabId: string;
  controls: ArtifactControls;
  editRefused: boolean;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const suggestions = useOpenSuggestions(artifactId, tabId);
  const view = documentBlocks(artifactId, tabId);
  const user = useSessionUser();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const refresh = () => {
    setError("");
    void client.invalidateQueries({ queryKey: queryKeys.artifact.suggestions(artifactId, tabId) });
    void client.invalidateQueries({ queryKey: queryKeys.artifact.documentView(artifactId, tabId) });
  };
  const decide = async (suggestionId: string, asOf: string, verdict: SuggestionVerdict) => {
    setError("");
    setBusy(suggestionId);
    const result = await decideSuggestion(
      artifactId,
      suggestionId,
      verdict,
      tabId,
      verdict === "accept" ? asOf : undefined,
    );
    if (result.ok) {
      window.location.reload();
      return;
    }
    setBusy(null);
    setError(decideMessage(result.code) ?? result.error);
  };
  const rows = suggestionRows(
    suggestions.data?.ok ? suggestions.data.value.suggestions : [],
    view.data?.ok ? view.data.value : null,
  );
  const sources = new Map<string, Suggestion>(
    suggestions.data?.ok ? suggestions.data.value.suggestions.map((suggestion) => [suggestion.id, suggestion]) : [],
  );
  const groups = groupsOf(rows);
  const failed = suggestions.data?.ok === false ? suggestions.data : null;
  const busyReason = busy !== null ? ONE_MOMENT_REASON : editRefused ? ONE_MOMENT_REASON : undefined;
  return (
    <ArtifactPanel
      id="document-suggestions"
      title="Suggestions"
      busy={suggestions.isFetching}
      onClose={onClose}
      actions={
        <ToolbarButton
          label="Refresh suggestions"
          icon="refresh"
          tooltipAlign="end"
          onClick={refresh}
          className="@max-[681px]:h-11 @max-[681px]:min-w-11 @max-[681px]:px-3"
        />
      }
    >
      {error ? (
        <div
          role="alert"
          className="mb-3 border border-[color-mix(in_srgb,var(--danger)_45%,var(--line))] px-3 py-2.5 text-[12px] text-danger-text"
        >
          <p>{error}</p>
        </div>
      ) : null}
      {failed ? <p role="alert">{loadMessage(failed.code)}</p> : null}
      {suggestions.isFetching ? <PanelSkeletonCards /> : null}
      {!suggestions.isFetching && groups.size === 0 && failed === null ? (
        <p className="text-xs text-fg-muted">No open suggestions on this tab.</p>
      ) : null}
      <ol className="m-0 list-none p-0">
        {[...groups.entries()].map(([suggestionId, entries]) => {
          const header = entries[0];
          if (header === undefined) return null;
          const source = sources.get(suggestionId);
          const withdrawable = source !== undefined && canWithdrawSuggestion(source, user?.id ?? null);
          return (
            <SuggestionCard
              key={suggestionId}
              entries={entries}
              decide={controls.decideSuggestion}
              withdrawable={withdrawable}
              reason={busyReason}
              onDecide={(verdict) => void decide(suggestionId, header.asOf, verdict)}
            />
          );
        })}
      </ol>
    </ArtifactPanel>
  );
}
