import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { queryKeys } from "@/query/keys.ts";

import {
  createDocNamedVersion,
  listDocHistory,
  restoreDocVersion,
  type DocHistoryActor,
  type DocHistoryEntry,
  type DocHistoryFailure,
} from "./doc-api.ts";

type HistoryStatus = "loading" | "ready" | "error";

const CHANNEL_LABEL: Record<DocHistoryActorSurface, string> = {
  web: "Web",
  mcp: "MCP",
  plugin: "Plugin",
  api: "API",
};

type DocHistoryActorSurface = "web" | "mcp" | "plugin" | "api";

const actorLabelOf = (actor: DocHistoryActor | null): string => {
  if (actor === null) return "Published version";
  const name = actor.authorName ?? actor.authorId;
  return `${name} (${CHANNEL_LABEL[actor.surface]})`;
};

const timeLabelOf = (createdAt: string): string => {
  const parsed = new Date(createdAt);
  return Number.isNaN(parsed.getTime()) ? createdAt : parsed.toLocaleString();
};

const actionLabelOf = (entry: Extract<DocHistoryEntry, { type: "version" }>): string => {
  if (entry.kind === "named") return `Named version: ${entry.name ?? "Untitled"}`;
  if (entry.action === "restore") return "Restored version";
  if (entry.action === "published")
    return entry.revisionNumber === undefined ? "Published version" : `Published version ${entry.revisionNumber}`;
  return "Automatic version";
};

const entryLabelOf = (entry: DocHistoryEntry): string => {
  if (entry.type === "version") {
    if (entry.kind === "named" && entry.name !== null) return entry.name;
    return `${actionLabelOf(entry)} (${timeLabelOf(entry.createdAt)})`;
  }
  return `${entry.action === "protect" ? "Protected" : "Unprotected"} block ${entry.nodeId} (${timeLabelOf(entry.createdAt)})`;
};

const restoreErrorText = (failure: DocHistoryFailure): string => {
  const code = failure.message ?? failure.error;
  if (code === "concurrent_edit")
    return "This document changed while you were restoring. Reload the page and try again.";
  if (code === "block_protected") return "That block is protected from MCP edits. Unprotect it first.";
  if (code === "node_not_found") return "That block or cell is not in this version.";
  if (code === "unknown_tab") return "That tab is not in this version.";
  if (code === "version_not_found") return "That version is no longer available.";
  if (code === "not_found" || failure.status === 404) return "You no longer have access to restore this document.";
  if (code === "forbidden" || code === "artifact_forbidden" || failure.status === 403)
    return "You do not have permission to restore this document.";
  return `Could not restore that version (${code}).`;
};

export type DocHistoryPanelProps = {
  artifactId: string;
  tabId: string;
  canEdit: boolean;
  selectedBlockId: string | null;
  selectedHeadingId: string | null;
  selectedCellId: string | null;
  onNotice: (message: string) => void;
  onClose: () => void;
};

export function DocHistoryPanel({
  artifactId,
  tabId,
  canEdit,
  selectedBlockId,
  selectedHeadingId,
  selectedCellId,
  onNotice,
  onClose,
}: DocHistoryPanelProps) {
  const queryClient = useQueryClient();
  const historyQuery = useQuery({
    queryKey: queryKeys.artifact.docHistory(artifactId),
    queryFn: () => listDocHistory(artifactId),
    staleTime: 0,
  });
  const history = historyQuery.data;
  const entries: DocHistoryEntry[] = history?.ok === true ? history.entries : [];
  const total = history?.ok === true ? history.total : 0;
  const status: HistoryStatus = historyQuery.isPending
    ? "loading"
    : historyQuery.isError || (history !== undefined && !history.ok)
      ? "error"
      : "ready";
  const loadError =
    history !== undefined && !history.ok
      ? restoreErrorText(history)
      : historyQuery.isError
        ? "Could not load version history."
        : "";
  const refresh = (): void => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.artifact.docHistory(artifactId) });
  };
  const [restoreError, setRestoreError] = useState("");
  const panelRef = useRef<HTMLElement>(null);
  useEffect(() => {
    panelRef.current?.focus();
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const [restoreNotice, setRestoreNotice] = useState("");
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [kindFilter, setKindFilter] = useState<"all" | "named" | "automatic" | "protection">("all");
  const [tabFilter, setTabFilter] = useState<string>("all");
  const [channelFilter, setChannelFilter] = useState<"all" | DocHistoryActorSurface>("all");
  const [search, setSearch] = useState("");

  const tabs = useMemo(() => {
    const seen = new Set<string>([tabId]);
    for (const entry of entries) {
      if (entry.type === "version") for (const tab of entry.tabs) seen.add(tab.tabId);
      else seen.add(entry.tabId);
    }
    return [...seen].sort();
  }, [entries, tabId]);

  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return entries.filter((entry) => {
      if (kindFilter === "protection" && entry.type !== "protection") return false;
      if (kindFilter === "named" || kindFilter === "automatic") {
        if (entry.type !== "version") return false;
        if (entry.kind !== kindFilter) return false;
      }
      if (tabFilter !== "all") {
        if (entry.type === "version") {
          if (!entry.tabs.some((tab) => tab.tabId === tabFilter)) return false;
        } else if (entry.tabId !== tabFilter) return false;
      }
      if (channelFilter !== "all") {
        if (entry.actor === null || entry.actor.surface !== channelFilter) return false;
      }
      if (needle !== "") {
        const haystack =
          entry.type === "version"
            ? `${entry.name ?? ""} ${entry.action} ${entry.tabs.map((tab) => tab.tabId).join(" ")} ${actorLabelOf(entry.actor)}`
            : `${entry.action} ${entry.tabId} ${entry.nodeId} ${actorLabelOf(entry.actor)}`;
        if (!haystack.toLowerCase().includes(needle)) return false;
      }
      return true;
    });
  }, [entries, kindFilter, tabFilter, channelFilter, search]);

  const saveVersion = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!canEdit || trimmed.length === 0 || saving) return;
    setSaving(true);
    setRestoreError("");
    setRestoreNotice("");
    const result = await createDocNamedVersion(artifactId, trimmed);
    setSaving(false);
    if (!result.ok) {
      setRestoreError(restoreErrorText(result));
      return;
    }
    setName("");
    setRestoreNotice(`Saved named version “${result.name}”.`);
    onNotice(`Saved named version “${result.name}”.`);
    refresh();
  };

  const restore = async (
    entry: Extract<DocHistoryEntry, { type: "version" }>,
    scope: "document" | "tab" | "section" | "block" | "cell",
    nodeId?: string,
  ): Promise<void> => {
    if (!canEdit || busyKey !== null) return;
    const key = `${entry.versionId}:${scope}`;
    setBusyKey(key);
    setRestoreError("");
    setRestoreNotice("");
    const label = entryLabelOf(entry);
    const result = await restoreDocVersion(artifactId, {
      versionId: entry.versionId,
      scope,
      ...(scope === "document" ? {} : { tabId }),
      ...(nodeId === undefined ? {} : { nodeId }),
    });
    setBusyKey(null);
    if (!result.ok) {
      setRestoreError(restoreErrorText(result));
      return;
    }
    const message = `Restored ${scope}${nodeId === undefined ? "" : ` ${nodeId}`} from ${label} as a new version.`;
    setRestoreNotice(message);
    onNotice(message);
    refresh();
  };

  return (
    <aside
      ref={panelRef}
      tabIndex={-1}
      aria-label="Version history"
      data-doc-history=""
      className="fixed top-0 right-0 z-40 flex h-dvh w-[min(380px,100vw)] flex-col border-l border-line bg-bg shadow-lg"
    >
      <header className="flex items-center gap-2 border-b border-line px-3 py-2">
        <h2 className="m-0 flex-1 text-[14px] font-semibold">Version history</h2>
        <button
          type="button"
          aria-label="Close version history"
          className="rounded border border-line px-2 py-1 text-[12px]"
          onClick={onClose}
        >
          Close
        </button>
      </header>
      <div className="flex flex-col gap-3 overflow-y-auto p-3 text-[13px]">
        {canEdit ? (
          <form
            aria-label="Save named version"
            className="flex flex-col gap-1"
            onSubmit={(event) => void saveVersion(event)}
          >
            <label htmlFor="doc-version-name" className="text-[12px] font-medium text-fg-muted">
              Version name
            </label>
            <div className="flex gap-1">
              <input
                id="doc-version-name"
                aria-label="Version name"
                className="min-w-0 flex-1 rounded border border-line bg-surface px-2 py-1 text-[13px]"
                value={name}
                maxLength={120}
                placeholder="Name this version"
                onChange={(event) => setName(event.target.value)}
              />
              <button
                type="submit"
                className="rounded border border-line px-2 py-1 text-[12px]"
                disabled={saving || name.trim() === ""}
              >
                Save version
              </button>
            </div>
            <p className="m-0 text-[11px] text-fg-subtle">Use at most 120 characters.</p>
          </form>
        ) : (
          <p className="m-0 text-[12px] text-fg-muted">
            View only: naming or restoring versions needs edit permission.
          </p>
        )}
        <div className="grid grid-cols-2 gap-2">
          <label className="flex flex-col gap-1 text-[12px] text-fg-muted">
            History type
            <select
              aria-label="History type"
              className="rounded border border-line bg-surface px-1 py-1 text-[13px]"
              value={kindFilter}
              onChange={(event) => setKindFilter(event.target.value as typeof kindFilter)}
            >
              <option value="all">All</option>
              <option value="named">Named versions</option>
              <option value="automatic">Automatic versions</option>
              <option value="protection">Protection changes</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-[12px] text-fg-muted">
            History tab
            <select
              aria-label="History tab"
              className="rounded border border-line bg-surface px-1 py-1 text-[13px]"
              value={tabFilter}
              onChange={(event) => setTabFilter(event.target.value)}
            >
              <option value="all">All tabs</option>
              {tabs.map((tab) => (
                <option key={tab} value={tab}>
                  {tab}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-[12px] text-fg-muted">
            History channel
            <select
              aria-label="History channel"
              className="rounded border border-line bg-surface px-1 py-1 text-[13px]"
              value={channelFilter}
              onChange={(event) => setChannelFilter(event.target.value as typeof channelFilter)}
            >
              <option value="all">All channels</option>
              <option value="web">Web</option>
              <option value="mcp">MCP</option>
              <option value="plugin">Plugin</option>
              <option value="api">API</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-[12px] text-fg-muted">
            Search history
            <input
              aria-label="Search history"
              className="rounded border border-line bg-surface px-2 py-1 text-[13px]"
              value={search}
              placeholder="Filter history"
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
        </div>
        {restoreError === "" ? null : (
          <p role="alert" className="m-0 text-[12px] text-danger-text">
            {restoreError}
          </p>
        )}
        {restoreNotice === "" ? null : (
          <p role="status" className="m-0 text-[12px] text-fg-muted">
            {restoreNotice}
          </p>
        )}
        {status === "error" ? (
          <div role="alert" className="flex flex-col gap-2">
            <p className="m-0 text-[12px] text-danger-text">{loadError}</p>
            <button type="button" className="w-fit rounded border border-line px-2 py-1 text-[12px]" onClick={refresh}>
              Retry
            </button>
          </div>
        ) : null}
        {status === "loading" && entries.length === 0 ? (
          <p className="m-0 text-[12px] text-fg-muted">Loading history…</p>
        ) : null}
        {status !== "error" && entries.length === 0 ? (
          <p className="m-0 text-[12px] text-fg-muted">No history yet.</p>
        ) : null}
        {status !== "error" && entries.length > 0 && visible.length === 0 ? (
          <p className="m-0 text-[12px] text-fg-muted">No history entries match these filters.</p>
        ) : null}
        <p className="m-0 sr-only" aria-live="polite">
          {`${visible.length} of ${total} history entries shown.`}
        </p>
        {visible.map((entry) => {
          const key = entry.type === "version" ? `v:${entry.versionId}` : `p:${entry.id}`;
          const label = entryLabelOf(entry);
          return (
            <article
              key={key}
              aria-label={`History entry ${label}`}
              data-entry-type={entry.type}
              className="rounded border border-line p-2"
            >
              {entry.type === "version" ? (
                <>
                  <div className="flex items-start gap-2">
                    <strong className="min-w-0 flex-1 text-[13px]">{actionLabelOf(entry)}</strong>
                    <time className="flex-none text-[11px] text-fg-muted" dateTime={entry.createdAt}>
                      {timeLabelOf(entry.createdAt)}
                    </time>
                  </div>
                  <p className="mt-1 mb-0 text-[12px] text-fg-muted">
                    {actorLabelOf(entry.actor)} · {entry.formatVersion === 1 ? "Markdown v1 → converted" : "Doc"}
                  </p>
                  <p className="mt-0.5 mb-0 text-[12px] text-fg-muted">
                    {entry.tabs.map((tab) => `${tab.tabId}@${tab.seq}`).join(", ")}
                  </p>
                  {canEdit ? (
                    <div className="mt-2 flex flex-wrap gap-1">
                      <button
                        type="button"
                        aria-label={`Restore document from ${label}`}
                        className="rounded border border-line px-2 py-1 text-[12px]"
                        disabled={busyKey !== null}
                        onClick={() => void restore(entry, "document")}
                      >
                        Restore document
                      </button>
                      <button
                        type="button"
                        aria-label={`Restore tab from ${label}`}
                        className="rounded border border-line px-2 py-1 text-[12px]"
                        disabled={busyKey !== null}
                        onClick={() => void restore(entry, "tab")}
                      >
                        Restore tab
                      </button>
                      {selectedBlockId === null ? null : (
                        <button
                          type="button"
                          aria-label={`Restore selected block from ${label}`}
                          className="rounded border border-line px-2 py-1 text-[12px]"
                          disabled={busyKey !== null}
                          onClick={() => void restore(entry, "block", selectedBlockId)}
                        >
                          Restore block
                        </button>
                      )}
                      {selectedHeadingId === null ? null : (
                        <button
                          type="button"
                          aria-label={`Restore selected section from ${label}`}
                          className="rounded border border-line px-2 py-1 text-[12px]"
                          disabled={busyKey !== null}
                          onClick={() => void restore(entry, "section", selectedHeadingId)}
                        >
                          Restore section
                        </button>
                      )}
                      {selectedCellId === null ? null : (
                        <button
                          type="button"
                          aria-label={`Restore selected cell from ${label}`}
                          className="rounded border border-line px-2 py-1 text-[12px]"
                          disabled={busyKey !== null}
                          onClick={() => void restore(entry, "cell", selectedCellId)}
                        >
                          Restore cell
                        </button>
                      )}
                    </div>
                  ) : null}
                </>
              ) : (
                <>
                  <div className="flex items-start gap-2">
                    <strong className="min-w-0 flex-1 text-[13px]">
                      {entry.action === "protect" ? "Protected block" : "Unprotected block"}
                    </strong>
                    <time className="flex-none text-[11px] text-fg-muted" dateTime={entry.createdAt}>
                      {timeLabelOf(entry.createdAt)}
                    </time>
                  </div>
                  <p className="mt-1 mb-0 break-all text-[12px] text-fg-muted">{entry.nodeId}</p>
                  <p className="mt-0.5 mb-0 text-[12px] text-fg-muted">
                    {entry.tabId} · {actorLabelOf(entry.actor)}
                  </p>
                </>
              )}
            </article>
          );
        })}
      </div>
    </aside>
  );
}
