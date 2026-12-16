import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { ArtifactPanel } from "@/components/chrome/artifact-panel.tsx";
import { Button } from "@/components/ui/button.tsx";
import { IconAction } from "@/components/ui/icon.tsx";
import { ToolbarButton } from "@/components/ui/toolbar.tsx";
import { useSessionUser } from "@/query/session.ts";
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

const openSuggestions = (artifactId: string, tabId: string) =>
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

export function SuggestionToggle({
  artifactId,
  tabId,
  open,
  onOpenChange,
}: {
  artifactId: string;
  tabId: string;
  open: boolean;
  onOpenChange: (next: boolean) => void;
}) {
  const query = openSuggestions(artifactId, tabId);
  const count = query.data?.ok ? query.data.value.suggestions.length : 0;
  if (count === 0) return null;
  return (
    <IconAction
      icon="pencil"
      label={count === 1 ? "1 open suggestion" : `${count} open suggestions`}
      aria-expanded={open}
      aria-controls="document-suggestions"
      onClick={() => onOpenChange(!open)}
    />
  );
}

const groupsOf = (rows: readonly SuggestionEntry[]): Map<string, SuggestionEntry[]> => {
  const groups = new Map<string, SuggestionEntry[]>();
  for (const row of rows) {
    const entries = groups.get(row.suggestionId) ?? [];
    entries.push(row);
    groups.set(row.suggestionId, entries);
  }
  return groups;
};

export default function DocumentSuggestions({
  artifactId,
  tabId,
  readOnly,
  onClose,
}: {
  artifactId: string;
  tabId: string;
  readOnly: boolean;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const suggestions = openSuggestions(artifactId, tabId);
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
  const blocked = readOnly || busy !== null;
  return (
    <ArtifactPanel
      id="document-suggestions"
      title="Suggestions"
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
      <p className="mb-4 text-xs text-fg-muted">
        Accepting applies the suggestion to this tab. Rejecting keeps the document as it is. Withdrawing removes a
        proposal you wrote.
      </p>
      {error ? (
        <div role="alert" className="suggestion-error">
          <p>{error}</p>
        </div>
      ) : null}
      {failed ? <p role="alert">{loadMessage(failed.code)}</p> : null}
      {suggestions.isFetching ? <p role="status">Loading suggestions…</p> : null}
      {!suggestions.isFetching && groups.size === 0 && failed === null ? (
        <p className="text-xs text-fg-muted">No open suggestions on this tab.</p>
      ) : null}
      <ol className="space-y-4">
        {[...groups.entries()].map(([suggestionId, entries]) => {
          const header = entries[0];
          if (header === undefined) return null;
          const source = sources.get(suggestionId);
          const withdrawable = source !== undefined && canWithdrawSuggestion(source, user?.id ?? null);
          return (
            <li key={suggestionId} className="suggestion-card">
              <p className="suggestion-meta">
                {header.authorLabel} · <time dateTime={header.createdAt}>{header.day}</time>
              </p>
              <ul className="suggestion-ops">
                {entries.map((entry) => (
                  <li key={`${entry.suggestionId}-${entry.blockId}`}>
                    <p className="suggestion-op">
                      {entry.opLabel}
                      {entry.line === null ? "" : ` · line ${entry.line}`}
                    </p>
                    {entry.markdown === null ? null : <pre className="suggestion-markdown">{entry.markdown}</pre>}
                  </li>
                ))}
              </ul>
              <div className="suggestion-actions">
                <Button
                  size="sm"
                  variant="primary"
                  disabled={blocked}
                  onClick={() => void decide(suggestionId, header.asOf, "accept")}
                >
                  {busy === suggestionId ? "Working…" : "Accept"}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={blocked}
                  onClick={() => void decide(suggestionId, header.asOf, "reject")}
                >
                  Reject
                </Button>
                {withdrawable ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={blocked}
                    onClick={() => void decide(suggestionId, header.asOf, "withdraw")}
                  >
                    Withdraw
                  </Button>
                ) : null}
              </div>
            </li>
          );
        })}
      </ol>
    </ArtifactPanel>
  );
}
