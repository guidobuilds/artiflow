import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";

import type { DocV2IndexConfig, DocV2State } from "@artiflow/domain/doc-v2";
import {
  docV2Outline,
  docV2SectionOrderAfterMove,
  searchDocV2,
  type DocV2OutlineEntry,
} from "@artiflow/domain/doc-v2-navigation";

import { queryKeys } from "@/query/keys.ts";
import { editorTabSearch } from "@/route-search.ts";
import { DEFAULT_TAB_ID, canDeleteTab, newTabId, orderAfterMove, tabLabel, type DocumentTab } from "@/viewer-tabs.ts";
import {
  createTab,
  deleteTab,
  duplicateTab,
  listTabTrash,
  listTabs,
  recoverTab,
  renameTab,
  reorderTabs,
  tabMessage,
} from "@/tabs-api.ts";
import { Icon } from "@/components/ui/icon.tsx";

const PANEL_TAB_LABEL = (tab: DocumentTab): string => tabLabel(tab);

const nextTabDraft = (tabs: readonly DocumentTab[]): { tabId: string; name: string } => {
  const takenIds = new Set(tabs.map((tab) => tab.tabId));
  const takenNames = new Set(tabs.map((tab) => PANEL_TAB_LABEL(tab).toLowerCase()));
  for (let index = 1; index < 1000; index += 1) {
    const name = index === 1 ? "Untitled tab" : `Untitled tab ${index}`;
    const tabId = newTabId(name);
    if (!takenIds.has(tabId) && !takenNames.has(name.toLowerCase())) return { tabId, name };
  }
  const fallback = `Untitled tab ${tabs.length + 1}`;
  return { tabId: newTabId(fallback), name: fallback };
};

export type DocV2ReplaceOutcome = { replacements: number; skippedLocked: number } | { error: string };

export type DocV2SidePanelProps = {
  artifactId: string;
  activeTabId: string;
  state: DocV2State;
  canEdit: boolean;
  protectedNodes: readonly string[];
  onSelectHeading: (nodeId: string) => void;
  onMoveSection: (headingNodeId: string, direction: "up" | "down") => void;
  onInsertReference: (entry: { nodeId: string; title: string }) => void;
  onInsertIndex: (config: DocV2IndexConfig) => void;
  onReplaceAll: (input: { query: string; replacement: string; caseSensitive: boolean }) => DocV2ReplaceOutcome;
  onClose: () => void;
  onSearchStateChange?: (state: { query: string; caseSensitive: boolean; activeIndex: number }) => void;
  searchFocusSignal?: number;
};

const inputClass =
  "h-7 w-full rounded-md border border-line bg-bg px-2 text-[12.5px] text-fg outline-none focus-visible:border-accent";
const smallButtonClass =
  "inline-flex h-6 cursor-pointer items-center justify-center gap-1 rounded-md border border-line bg-bg px-1.5 text-[11px] text-fg-muted hover:bg-hover hover:text-fg disabled:cursor-not-allowed disabled:opacity-40";

export function DocV2SidePanel({
  artifactId,
  activeTabId,
  state,
  canEdit,
  protectedNodes,
  onSelectHeading,
  onMoveSection,
  onInsertReference,
  onInsertIndex,
  onReplaceAll,
  onClose,
  onSearchStateChange,
  searchFocusSignal = 0,
}: DocV2SidePanelProps) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [panelMessage, setPanelMessage] = useState("");
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [indexLevels, setIndexLevels] = useState<number[]>([1, 2, 3]);
  const [indexScope, setIndexScope] = useState<"tab" | "document">("tab");
  const [query, setQuery] = useState("");
  const [replacement, setReplacement] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [replaceMessage, setReplaceMessage] = useState("");
  const [activeMatchIndex, setActiveMatchIndex] = useState(0);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const tabsQuery = useQuery({
    queryKey: queryKeys.artifact.tabs(artifactId),
    queryFn: () => listTabs(artifactId),
  });
  const trashQuery = useQuery({
    queryKey: [...queryKeys.artifact.tabs(artifactId), "trash"],
    queryFn: () => listTabTrash(artifactId),
    enabled: canEdit,
  });
  const tabs = tabsQuery.data?.ok ? tabsQuery.data.value.tabs : [];
  const trash = trashQuery.data?.ok ? trashQuery.data.value.tabs : [];

  const outline = useMemo(() => docV2Outline(state), [state]);
  const matches = useMemo(
    () =>
      query === ""
        ? []
        : searchDocV2(state, query, {
            caseSensitive,
            lockedNodeIds: protectedNodes,
          }),
    [caseSensitive, protectedNodes, query, state],
  );
  const lockedMatches = useMemo(
    () =>
      query === ""
        ? 0
        : searchDocV2(state, query, {
            caseSensitive,
            lockedNodeIds: protectedNodes,
            includeLocked: true,
          }).length - matches.length,
    [caseSensitive, matches.length, protectedNodes, query, state],
  );

  useEffect(() => {
    if (searchFocusSignal <= 0) return;
    const input = searchInputRef.current;
    if (input === null) return;
    input.focus();
    input.select();
  }, [searchFocusSignal]);

  useEffect(() => {
    setActiveMatchIndex((current) => (matches.length === 0 ? 0 : Math.min(current, matches.length - 1)));
  }, [matches.length]);

  useEffect(() => {
    onSearchStateChange?.({ query, caseSensitive, activeIndex: activeMatchIndex });
  }, [query, caseSensitive, activeMatchIndex, onSearchStateChange]);

  const refreshTabs = async (): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: queryKeys.artifact.tabs(artifactId) });
  };
  const openTab = (tabId: string): void => {
    void navigate({ to: "/edit/$artifactId", params: { artifactId }, search: editorTabSearch(tabId) });
  };
  const run = async (
    action: () => Promise<{ ok: true } | { ok: false; code: string; error: string }>,
  ): Promise<boolean> => {
    setBusy(true);
    setPanelMessage("");
    const result = await action();
    setBusy(false);
    if (!result.ok) {
      setPanelMessage(tabMessage(result.code, result.error));
      return false;
    }
    await refreshTabs();
    return true;
  };

  const addTab = async (): Promise<void> => {
    const draft = nextTabDraft(tabs);
    const ok = await run(() => createTab(artifactId, draft));
    if (ok) openTab(draft.tabId);
  };
  const duplicate = async (tabId: string): Promise<void> => {
    setBusy(true);
    setPanelMessage("");
    const result = await duplicateTab(artifactId, tabId);
    setBusy(false);
    if (!result.ok) {
      setPanelMessage(tabMessage(result.code, result.error));
      return;
    }
    await refreshTabs();
    openTab(result.value.tabId);
  };
  const remove = async (tabId: string): Promise<void> => {
    const ok = await run(() => deleteTab(artifactId, tabId));
    if (!ok) return;
    setPanelMessage("Tab deleted. Recover it from Deleted tabs.");
    await queryClient.invalidateQueries({ queryKey: [...queryKeys.artifact.tabs(artifactId), "trash"] });
    if (tabId === activeTabId) openTab(DEFAULT_TAB_ID);
  };
  const recover = async (trashId: string): Promise<void> => {
    setBusy(true);
    setPanelMessage("");
    const result = await recoverTab(artifactId, trashId);
    setBusy(false);
    if (!result.ok) {
      setPanelMessage(tabMessage(result.code, result.error));
      return;
    }
    await queryClient.invalidateQueries({ queryKey: [...queryKeys.artifact.tabs(artifactId), "trash"] });
    await refreshTabs();
    setPanelMessage(`Tab "${tabLabel(result.value)}" restored.`);
    openTab(result.value.tabId);
  };
  const moveTab = async (tabId: string, direction: "left" | "right"): Promise<void> => {
    const order = tabs.map((tab) => tab.tabId);
    const next = orderAfterMove(order, tabId, direction);
    if (next.every((entry, index) => entry === order[index])) return;
    await run(() => reorderTabs(artifactId, next));
  };
  const startRename = (tab: DocumentTab): void => {
    setRenamingId(tab.tabId);
    setRenameValue(tabLabel(tab));
  };
  const commitRename = async (tab: DocumentTab): Promise<void> => {
    const next = renameValue.trim();
    setRenamingId(null);
    if (next === "" || next === tabLabel(tab)) return;
    await run(() => renameTab(artifactId, tab.tabId, next));
  };

  const toggleLevel = (level: number): void => {
    setIndexLevels((current) =>
      current.includes(level) ? current.filter((entry) => entry !== level) : [...current, level].sort((a, b) => a - b),
    );
  };
  const insertIndex = (): void => {
    if (!canEdit || indexLevels.length === 0) return;
    onInsertIndex({ levels: [...indexLevels].sort((a, b) => a - b), scope: indexScope });
  };
  const runReplace = (): void => {
    if (!canEdit || query === "") return;
    const outcome = onReplaceAll({ query, replacement, caseSensitive });
    if ("error" in outcome) {
      setReplaceMessage(`Replace failed (${outcome.error}).`);
      return;
    }
    setReplaceMessage(
      outcome.replacements === 0
        ? `No unlocked matches replaced${outcome.skippedLocked > 0 ? ` (${outcome.skippedLocked} in protected blocks)` : ""}.`
        : `Replaced ${outcome.replacements} match${outcome.replacements === 1 ? "" : "es"}${
            outcome.skippedLocked > 0 ? `; skipped ${outcome.skippedLocked} in protected blocks` : ""
          }.`,
    );
  };
  const sectionMoveAllowed = (entry: DocV2OutlineEntry, direction: "up" | "down"): boolean =>
    docV2SectionOrderAfterMove(state, entry.nodeId, direction) !== null;

  return (
    <aside
      aria-label="Document side panel"
      className="docv2-side-panel top-0 z-30 flex max-h-full w-[310px] max-w-[46vw] shrink-0 flex-col overflow-y-auto border-l border-line bg-bg-raised text-fg"
    >
      <div className="flex items-center justify-between border-b border-line px-3 py-2">
        <strong className="text-[12px] tracking-[0.06em] text-fg-subtle uppercase">Side panel</strong>
        <button type="button" aria-label="Close side panel" className={smallButtonClass} onClick={onClose}>
          <Icon name="x" className="size-3" />
        </button>
      </div>
      {panelMessage !== "" ? (
        <p role="status" className="m-0 border-b border-line bg-accent-wash px-3 py-1.5 text-[12px] text-accent-text">
          {panelMessage}
        </p>
      ) : null}

      <section aria-label="Tabs" className="grid gap-1.5 border-b border-line px-3 py-3">
        <div className="flex items-center justify-between">
          <h2 className="m-0 text-[12px] tracking-[0.06em] text-fg-subtle uppercase">Tabs</h2>
          <button
            type="button"
            className={smallButtonClass}
            aria-label="Add tab"
            disabled={!canEdit || busy}
            onClick={() => void addTab()}
          >
            <Icon name="plus" className="size-3" /> Add tab
          </button>
        </div>
        <ul className="m-0 grid list-none gap-1 p-0">
          {tabs.map((tab) => {
            const label = tabLabel(tab);
            const active = tab.tabId === activeTabId;
            const index = tabs.findIndex((entry) => entry.tabId === tab.tabId);
            return (
              <li key={tab.tabId} className="grid gap-1">
                {renamingId === tab.tabId ? (
                  <div className="flex items-center gap-1">
                    <input
                      aria-label="Rename tab"
                      className={inputClass}
                      value={renameValue}
                      autoFocus
                      disabled={busy}
                      onChange={(event) => setRenameValue(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") void commitRename(tab);
                        if (event.key === "Escape") setRenamingId(null);
                      }}
                    />
                    <button
                      type="button"
                      className={smallButtonClass}
                      aria-label="Save tab name"
                      disabled={busy}
                      onClick={() => void commitRename(tab)}
                    >
                      Save
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    aria-current={active ? "page" : undefined}
                    className={`flex h-7 w-full cursor-pointer items-center justify-between rounded-md border px-2 text-left text-[12.5px] ${
                      active ? "border-accent bg-accent-wash text-fg" : "border-transparent hover:bg-hover"
                    }`}
                    onClick={() => {
                      if (!active) openTab(tab.tabId);
                    }}
                  >
                    <span className="truncate">{label}</span>
                  </button>
                )}
                <div className="flex flex-wrap items-center gap-1 pl-1">
                  <button
                    type="button"
                    className={smallButtonClass}
                    aria-label={`Rename tab: ${label}`}
                    disabled={!canEdit || busy}
                    onClick={() => startRename(tab)}
                  >
                    Rename
                  </button>
                  <button
                    type="button"
                    className={smallButtonClass}
                    aria-label={`Duplicate tab: ${label}`}
                    disabled={!canEdit || busy}
                    onClick={() => void duplicate(tab.tabId)}
                  >
                    Duplicate
                  </button>
                  <button
                    type="button"
                    className={smallButtonClass}
                    aria-label={`Move tab left: ${label}`}
                    disabled={!canEdit || busy || index <= 0}
                    onClick={() => void moveTab(tab.tabId, "left")}
                  >
                    ←
                  </button>
                  <button
                    type="button"
                    className={smallButtonClass}
                    aria-label={`Move tab right: ${label}`}
                    disabled={!canEdit || busy || index >= tabs.length - 1}
                    onClick={() => void moveTab(tab.tabId, "right")}
                  >
                    →
                  </button>
                  <button
                    type="button"
                    className={smallButtonClass}
                    aria-label={`Delete tab: ${label}`}
                    disabled={!canEdit || busy || !canDeleteTab(tab, tabs.length)}
                    onClick={() => void remove(tab.tabId)}
                  >
                    Delete
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
        {trash.length > 0 ? (
          <div className="mt-1 grid gap-1 border-t border-line pt-2">
            <h3 className="m-0 text-[11px] tracking-[0.05em] text-fg-subtle uppercase">Deleted tabs</h3>
            <ul className="m-0 grid list-none gap-1 p-0">
              {trash.map((entry) => (
                <li key={entry.id} className="flex items-center justify-between gap-1">
                  <span className="truncate text-[12px] text-fg-muted">{entry.name}</span>
                  <button
                    type="button"
                    className={smallButtonClass}
                    aria-label={`Recover tab: ${entry.name}`}
                    disabled={!canEdit || busy}
                    onClick={() => void recover(entry.id)}
                  >
                    Recover
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </section>

      <section aria-label="Outline" className="grid gap-1.5 border-b border-line px-3 py-3">
        <h2 className="m-0 text-[12px] tracking-[0.06em] text-fg-subtle uppercase">Outline</h2>
        {outline.length === 0 ? (
          <p className="m-0 text-[12px] text-fg-subtle">Add a heading to build the outline automatically.</p>
        ) : (
          <ul className="m-0 grid list-none gap-1 p-0">
            {outline.map((entry) => (
              <li
                key={entry.nodeId}
                className="grid gap-1"
                style={{ paddingLeft: `${Math.min(4, Math.max(0, entry.level - 1)) * 10}px` }}
              >
                <button
                  type="button"
                  className="truncate rounded-md px-1 py-0.5 text-left text-[12.5px] text-fg-muted hover:bg-hover hover:text-fg"
                  aria-label={`Go to section: ${entry.title || "Untitled"}`}
                  onClick={() => onSelectHeading(entry.nodeId)}
                >
                  {entry.title || "Untitled section"}
                </button>
                <div className="flex flex-wrap items-center gap-1 pl-1">
                  <button
                    type="button"
                    className={smallButtonClass}
                    aria-label={`Move section up: ${entry.title || "Untitled"}`}
                    disabled={!canEdit || !sectionMoveAllowed(entry, "up")}
                    onClick={() => onMoveSection(entry.nodeId, "up")}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    className={smallButtonClass}
                    aria-label={`Move section down: ${entry.title || "Untitled"}`}
                    disabled={!canEdit || !sectionMoveAllowed(entry, "down")}
                    onClick={() => onMoveSection(entry.nodeId, "down")}
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    className={smallButtonClass}
                    aria-label={`Insert reference: ${entry.title || "Untitled"}`}
                    disabled={!canEdit}
                    onClick={() => onInsertReference({ nodeId: entry.nodeId, title: entry.title })}
                  >
                    Reference
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label="Index" className="grid gap-2 border-b border-line px-3 py-3">
        <h2 className="m-0 text-[12px] tracking-[0.06em] text-fg-subtle uppercase">Index</h2>
        <div className="flex flex-wrap gap-2">
          {[1, 2, 3, 4, 5, 6].map((level) => (
            <label key={level} className="flex items-center gap-1 text-[12px] text-fg-muted">
              <input
                type="checkbox"
                aria-label={`Include level ${level}`}
                checked={indexLevels.includes(level)}
                onChange={() => toggleLevel(level)}
              />
              H{level}
            </label>
          ))}
        </div>
        <label className="flex items-center gap-2 text-[12px] text-fg-muted">
          <span>Scope</span>
          <select
            aria-label="Index scope"
            className={inputClass}
            value={indexScope}
            onChange={(event) => setIndexScope(event.target.value === "document" ? "document" : "tab")}
          >
            <option value="tab">This tab</option>
            <option value="document">Whole document</option>
          </select>
        </label>
        <button
          type="button"
          className={`${smallButtonClass} h-7`}
          aria-label="Insert index"
          disabled={!canEdit || indexLevels.length === 0}
          onClick={insertIndex}
        >
          Insert index
        </button>
      </section>

      <section aria-label="Search and replace" className="grid gap-2 px-3 py-3">
        <h2 className="m-0 text-[12px] tracking-[0.06em] text-fg-subtle uppercase">Search and replace</h2>
        <input
          ref={searchInputRef}
          aria-label="Search text"
          className={inputClass}
          placeholder="Search all blocks"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActiveMatchIndex(0);
            setReplaceMessage("");
          }}
        />
        <input
          aria-label="Replace with"
          className={inputClass}
          placeholder="Replacement"
          value={replacement}
          onChange={(event) => setReplacement(event.target.value)}
        />
        <label className="flex items-center gap-1 text-[12px] text-fg-muted">
          <input
            type="checkbox"
            aria-label="Case sensitive search"
            checked={caseSensitive}
            onChange={() => {
              setCaseSensitive((current) => !current);
              setActiveMatchIndex(0);
            }}
          />
          Case sensitive
        </label>
        <button
          type="button"
          className={`${smallButtonClass} h-7`}
          aria-label="Replace all"
          disabled={!canEdit || query === "" || matches.length === 0}
          onClick={runReplace}
        >
          Replace all
        </button>
        <div role="group" aria-label="Search matches" className="flex items-center gap-1">
          <button
            type="button"
            aria-label="Previous match"
            className={`${smallButtonClass} h-7`}
            disabled={matches.length === 0}
            onClick={() =>
              setActiveMatchIndex((current) =>
                matches.length === 0 ? 0 : (current - 1 + matches.length) % matches.length,
              )
            }
          >
            Previous
          </button>
          <button
            type="button"
            aria-label="Next match"
            className={`${smallButtonClass} h-7`}
            disabled={matches.length === 0}
            onClick={() =>
              setActiveMatchIndex((current) => (matches.length === 0 ? 0 : (current + 1) % matches.length))
            }
          >
            Next
          </button>
          {matches.length > 0 ? (
            <span className="text-[11px] text-fg-muted" data-testid="docv2-search-position">
              {Math.min(activeMatchIndex, matches.length - 1) + 1} of {matches.length}
            </span>
          ) : null}
        </div>
        <p role="status" className="m-0 text-[12px] text-fg-muted">
          {query === ""
            ? "Type to search every block in this tab."
            : `${matches.length} match${matches.length === 1 ? "" : "es"}${
                lockedMatches > 0 ? ` (${lockedMatches} in protected blocks skipped)` : ""
              }.`}
        </p>
        {replaceMessage !== "" ? (
          <p role="status" className="m-0 text-[12px] text-fg-muted">
            {replaceMessage}
          </p>
        ) : null}
      </section>
    </aside>
  );
}
