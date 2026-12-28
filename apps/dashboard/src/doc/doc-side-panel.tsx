import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";

import type { DocIndexConfig, DocState } from "@artiflow/domain/doc";
import { docOutline, searchDoc, type DocOutlineEntry, type DocSearchMatch } from "@artiflow/domain/doc-navigation";

import { queryKeys } from "@/query/keys.ts";
import { editorTabSearch } from "@/lib/route-search.ts";
import {
  DEFAULT_TAB_ID,
  canDeleteTab,
  newTabId,
  orderAfterMove,
  tabLabel,
  type DocumentTab,
} from "@/lib/viewer-tabs.ts";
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
} from "@/lib/tabs-api.ts";
import { Icon } from "@/components/ui/icon.tsx";
import { useDismissLayer } from "@/components/ui/use-dismiss-layer.ts";
import { DISMISS_LEVEL } from "@/components/ui/dismiss-stack.ts";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip.tsx";
import { floatingSurfaceClass } from "@/components/ui/popover.tsx";

export type DocReplaceOutcome = { replacements: number; skippedLocked: number } | { error: string };

const LABEL_OF = (tab: DocumentTab): string => tabLabel(tab);

export const outlineOpenByDefault = (viewportWidth: number): boolean => viewportWidth >= 1280;

export type DocOutlineTab = {
  tabId: string;
  label: string;
  active: boolean;
  entries: readonly DocOutlineEntry[];
};

export type DocOutlinePanelProps = {
  entries: readonly DocOutlineEntry[];
  tabs: readonly DocOutlineTab[];
  activeNodeId: string | null;
  onSelect: (nodeId: string) => void;
  onSelectInTab: (tabId: string, nodeId: string) => void;
  onCollapse: () => void;
};

function OutlineTitleTooltip({ title, children }: { title: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const truncated = (): boolean => {
    const text = triggerRef.current?.querySelector(".doc-outline-text");
    return text != null && text.scrollWidth > text.clientWidth;
  };
  return (
    <Tooltip disableHoverableContent open={open} onOpenChange={(next) => setOpen(next && truncated())}>
      <TooltipTrigger ref={triggerRef} asChild>
        {children}
      </TooltipTrigger>
      <TooltipContent side="right" align="center" className="text-left break-words">
        {title}
      </TooltipContent>
    </Tooltip>
  );
}

export function DocOutlinePanel({
  entries,
  tabs,
  activeNodeId,
  onSelect,
  onSelectInTab,
  onCollapse,
}: DocOutlinePanelProps) {
  const grouped = tabs.length > 1;
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() => {
    const initial: Record<string, boolean> = {};
    for (const tab of tabs) initial[tab.tabId] = !tab.active;
    return initial;
  });
  useEffect(() => {
    setCollapsed((current) => {
      const next: Record<string, boolean> = { ...current };
      for (const tab of tabs) {
        if (!(tab.tabId in next)) next[tab.tabId] = !tab.active;
      }
      return next;
    });
  }, [tabs]);

  const row = (entry: DocOutlineEntry, tab: DocOutlineTab): ReactNode => {
    const active = tab.active && entry.nodeId === activeNodeId;
    const title = entry.title === "" ? "Untitled section" : entry.title;
    return (
      <li key={entry.nodeId}>
        <OutlineTitleTooltip title={title}>
          <button
            type="button"
            className={`doc-outline-entry${active ? " is-active" : ""}`}
            style={{ paddingLeft: `${22 + Math.min(5, Math.max(0, entry.level - 1)) * 10}px` } as CSSProperties}
            aria-label={`Go to section: ${title}`}
            aria-current={active ? "location" : undefined}
            onClick={() => {
              if (tab.active) onSelect(entry.nodeId);
              else onSelectInTab(tab.tabId, entry.nodeId);
            }}
          >
            <span className="doc-outline-tag" aria-hidden="true">
              H{entry.level}
            </span>
            <span className="doc-outline-text">{title}</span>
          </button>
        </OutlineTitleTooltip>
      </li>
    );
  };

  const empty = grouped ? tabs.every((tab) => tab.entries.length === 0) : entries.length === 0;

  return (
    <nav aria-label="Outline" className="doc-outline z-14">
      <div className="doc-outline-head">
        <span className="doc-outline-label">Outline</span>
        <button type="button" className="doc-outline-collapse" aria-label="Collapse outline" onClick={onCollapse}>
          <Icon name="list" className="size-[15px]" />
        </button>
      </div>
      {empty ? (
        <p className="doc-outline-empty">Add headings and they will appear here.</p>
      ) : grouped ? (
        <div className="doc-outline-groups">
          {tabs.map((tab) => {
            const isCollapsed = collapsed[tab.tabId] === true;
            return (
              <section key={tab.tabId} aria-label={`${tab.label} outline`} className="doc-outline-group">
                <button
                  type="button"
                  className={`doc-outline-group-head${tab.active ? " is-active-tab" : ""}`}
                  aria-expanded={!isCollapsed}
                  aria-label={`${tab.label} headings`}
                  onClick={() => setCollapsed((current) => ({ ...current, [tab.tabId]: !isCollapsed }))}
                >
                  <Icon name={isCollapsed ? "right" : "chev"} className="size-3.5 shrink-0 text-fg-subtle" />
                  <span className="truncate">{tab.label}</span>
                </button>
                {isCollapsed ? null : (
                  <ul className="doc-outline-list">{tab.entries.map((entry) => row(entry, tab))}</ul>
                )}
              </section>
            );
          })}
        </div>
      ) : (
        <ul className="doc-outline-list">
          {entries.map((entry) =>
            row(entry, tabs[0] ?? { tabId: DEFAULT_TAB_ID, label: "Main", active: true, entries }),
          )}
        </ul>
      )}
    </nav>
  );
}

export type DocFindBarProps = {
  state: DocState;
  protectedNodes: readonly string[];
  canEdit: boolean;
  tabLabel?: string;
  onReplaceAll: (input: { query: string; replacement: string; caseSensitive: boolean }) => DocReplaceOutcome;
  onReplaceMatch?: (match: DocSearchMatch, replacement: string) => DocReplaceOutcome;
  onSearchStateChange: (state: { query: string; caseSensitive: boolean; activeIndex: number }) => void;
  onClose: () => void;
  focusSignal: number;
  returnFocus?: RefObject<HTMLElement | null>;
};

export function DocFindBar({
  state,
  protectedNodes,
  canEdit,
  tabLabel: tabName,
  onReplaceAll,
  onReplaceMatch,
  onSearchStateChange,
  onClose,
  focusSignal,
  returnFocus,
}: DocFindBarProps) {
  const [query, setQuery] = useState("");
  const [replacement, setReplacement] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [activeMatchIndex, setActiveMatchIndex] = useState(0);
  const [replaceMessage, setReplaceMessage] = useState("");
  const [replaceError, setReplaceError] = useState("");
  const searchInputRef = useRef<HTMLInputElement>(null);

  const matches = useMemo(
    () => (query === "" ? [] : searchDoc(state, query, { caseSensitive, lockedNodeIds: protectedNodes })),
    [caseSensitive, protectedNodes, query, state],
  );
  const lockedMatches = useMemo(
    () =>
      query === ""
        ? 0
        : searchDoc(state, query, { caseSensitive, lockedNodeIds: protectedNodes, includeLocked: true }).length -
          matches.length,
    [caseSensitive, matches.length, protectedNodes, query, state],
  );

  useEffect(() => {
    if (focusSignal <= 0) return;
    const input = searchInputRef.current;
    if (input === null) return;
    input.focus({ preventScroll: true });
    input.select();
  }, [focusSignal]);

  useEffect(() => {
    setActiveMatchIndex((current) => (matches.length === 0 ? 0 : Math.min(current, matches.length - 1)));
  }, [matches.length]);

  useEffect(() => {
    onSearchStateChange({ query, caseSensitive, activeIndex: activeMatchIndex });
  }, [query, caseSensitive, activeMatchIndex, onSearchStateChange]);

  const activeMatch = matches[Math.min(activeMatchIndex, Math.max(0, matches.length - 1))];
  const replacementBlocked = !canEdit || query === "" || matches.length === 0;

  const runReplaceOne = (): void => {
    setReplaceError("");
    setReplaceMessage("");
    if (replacementBlocked || activeMatch === undefined) return;
    const outcome = onReplaceMatch?.(activeMatch, replacement) ?? { error: "unavailable" };
    if ("error" in outcome) {
      setReplaceError("The replacement could not be saved. Nothing was changed.");
      return;
    }
    const remaining = matches.length - outcome.replacements;
    setReplaceMessage(
      outcome.replacements === 0
        ? "That match sits in a protected block. Unprotect it to replace."
        : remaining === 0
          ? "No more matches in this tab."
          : `${outcome.replacements} replacement made.`,
    );
  };

  const runReplaceAll = (): void => {
    setReplaceError("");
    setReplaceMessage("");
    if (replacementBlocked) return;
    const outcome = onReplaceAll({ query, replacement, caseSensitive });
    if ("error" in outcome) {
      setReplaceError("The replacement could not be saved. Nothing was changed.");
      return;
    }
    if (outcome.replacements === 0) {
      setReplaceMessage(
        outcome.skippedLocked > 0
          ? "Every match is in a protected block. Unprotect it to replace."
          : "No matches to replace.",
      );
      return;
    }
    setReplaceMessage(
      `${outcome.replacements} replacement${outcome.replacements === 1 ? "" : "s"} made.${
        outcome.skippedLocked > 0 ? ` ${outcome.skippedLocked} skipped in protected blocks.` : ""
      } Undo reverts them together.`,
    );
  };

  const move = (delta: 1 | -1): void => {
    setActiveMatchIndex((current) => (matches.length === 0 ? 0 : (current + delta + matches.length) % matches.length));
  };

  return (
    <div role="dialog" aria-label="Find and replace" className={`doc-find ${floatingSurfaceClass}`}>
      <div className="doc-find-row">
        <Icon name="search" className="size-4 shrink-0 text-fg-subtle" />
        <input
          ref={searchInputRef}
          aria-label="Search text"
          className="doc-find-input"
          placeholder="Find in this tab"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActiveMatchIndex(0);
            setReplaceMessage("");
            setReplaceError("");
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              move(event.shiftKey ? -1 : 1);
            }
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              onClose();
              window.requestAnimationFrame(() => returnFocus?.current?.focus({ preventScroll: true }));
            }
          }}
        />
        <span className="doc-find-count" data-testid="doc-search-position">
          {matches.length === 0
            ? query === ""
              ? ""
              : "No matches"
            : `${Math.min(activeMatchIndex, matches.length - 1) + 1} of ${matches.length}`}
        </span>
        <button
          type="button"
          className={`doc-find-toggle${caseSensitive ? " is-active" : ""}`}
          aria-label="Case sensitive"
          aria-pressed={caseSensitive}
          title="Match case"
          onClick={() => {
            setCaseSensitive((current) => !current);
            setActiveMatchIndex(0);
          }}
        >
          Aa
        </button>
        <button
          type="button"
          aria-label="Previous match"
          className="doc-find-icon"
          disabled={matches.length === 0}
          onClick={() => move(-1)}
        >
          <Icon name="chev-up" className="size-4" />
        </button>
        <button
          type="button"
          aria-label="Next match"
          className="doc-find-icon"
          disabled={matches.length === 0}
          onClick={() => move(1)}
        >
          <Icon name="chev" className="size-4" />
        </button>
        <button type="button" aria-label="Close find" className="doc-find-icon" onClick={onClose}>
          <Icon name="x" className="size-4" />
        </button>
      </div>
      <div className="doc-find-row">
        <input
          aria-label="Replace with"
          className="doc-find-input doc-find-replace"
          placeholder="Replace with"
          value={replacement}
          onChange={(event) => {
            setReplacement(event.target.value);
            setReplaceMessage("");
            setReplaceError("");
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              runReplaceAll();
            }
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              onClose();
            }
          }}
        />
        <button
          type="button"
          className="doc-find-action"
          disabled={replacementBlocked || onReplaceMatch === undefined}
          onClick={runReplaceOne}
        >
          Replace
        </button>
        <button type="button" className="doc-find-action" disabled={replacementBlocked} onClick={runReplaceAll}>
          Replace all
        </button>
      </div>
      {replaceError !== "" ? (
        <p role="alert" className="doc-find-status is-error">
          {replaceError}
        </p>
      ) : replaceMessage !== "" ? (
        <p role="status" className="doc-find-status">
          {replaceMessage}
        </p>
      ) : lockedMatches > 0 && matches.length > 0 ? (
        <p role="status" className="doc-find-status">
          {lockedMatches === 1
            ? "1 match in protected blocks is skipped when replacing."
            : `${lockedMatches} matches in protected blocks are skipped when replacing.`}
        </p>
      ) : query !== "" ? (
        <p role="status" className="doc-find-status">
          {matches.length === 0
            ? `No matches in ${tabName ?? "this tab"}.`
            : lockedMatches > 0
              ? "Every match is in a protected block. Unprotect it to replace."
              : `${matches.length} match${matches.length === 1 ? "" : "es"} in ${tabName ?? "this tab"}.`}
        </p>
      ) : null}
    </div>
  );
}

const nextTabDraft = (tabs: readonly DocumentTab[]): { tabId: string; name: string } => {
  const takenIds = new Set(tabs.map((tab) => tab.tabId));
  const takenNames = new Set(tabs.map((tab) => LABEL_OF(tab).toLowerCase()));
  for (let index = 1; index < 1000; index += 1) {
    const name = index === 1 ? "Untitled tab" : `Untitled tab ${index}`;
    const tabId = newTabId(name);
    if (!takenIds.has(tabId) && !takenNames.has(name.toLowerCase())) return { tabId, name };
  }
  const fallback = `Untitled tab ${tabs.length + 1}`;
  return { tabId: newTabId(fallback), name: fallback };
};

export type DocTabsDockProps = {
  artifactId: string;
  activeTabId: string;
  canEdit: boolean;
};

export function DocTabsDock({ artifactId, activeTabId, canEdit }: DocTabsDockProps) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [rowMenu, setRowMenu] = useState<string | null>(null);
  const [trashOpen, setTrashOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  useDismissLayer(
    open,
    () => {
      setOpen(false);
      setRowMenu(null);
      setTrashOpen(false);
    },
    DISMISS_LEVEL.popover,
  );

  const tabsQuery = useQuery({
    queryKey: queryKeys.artifact.tabs(artifactId),
    queryFn: () => listTabs(artifactId),
  });
  const trashQuery = useQuery({
    queryKey: [...queryKeys.artifact.tabs(artifactId), "trash"],
    queryFn: () => listTabTrash(artifactId),
    enabled: open,
  });
  const tabs = tabsQuery.data?.ok ? tabsQuery.data.value.tabs : [];
  const trash = trashQuery.data?.ok ? trashQuery.data.value.tabs : [];
  const activeLabel = LABEL_OF(
    tabs.find((tab) => tab.tabId === activeTabId) ?? { tabId: activeTabId, name: "", position: 0 },
  );

  const refreshTabs = async (): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: queryKeys.artifact.tabs(artifactId) });
  };
  const refreshTrash = async (): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: [...queryKeys.artifact.tabs(artifactId), "trash"] });
  };
  const openTab = (tabId: string): void => {
    setOpen(false);
    setRowMenu(null);
    void navigate({ to: "/edit/$artifactId", params: { artifactId }, search: editorTabSearch(tabId) });
  };
  const run = async (
    action: () => Promise<{ ok: true } | { ok: false; code: string; error: string }>,
  ): Promise<boolean> => {
    setBusy(true);
    setMessage("");
    const result = await action();
    setBusy(false);
    if (!result.ok) {
      setMessage(tabMessage(result.code, result.error));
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
    setMessage("");
    const result = await duplicateTab(artifactId, tabId);
    setBusy(false);
    setRowMenu(null);
    if (!result.ok) {
      setMessage(tabMessage(result.code, result.error));
      return;
    }
    await refreshTabs();
    openTab(result.value.tabId);
  };
  const remove = async (tabId: string): Promise<void> => {
    setRowMenu(null);
    const ok = await run(() => deleteTab(artifactId, tabId));
    if (!ok) return;
    setMessage("Tab deleted. Recover it from Deleted tabs.");
    await refreshTrash();
    if (tabId === activeTabId) openTab(DEFAULT_TAB_ID);
  };
  const recover = async (trashId: string): Promise<void> => {
    setBusy(true);
    setMessage("");
    const result = await recoverTab(artifactId, trashId);
    setBusy(false);
    if (!result.ok) {
      setMessage(tabMessage(result.code, result.error));
      return;
    }
    await refreshTrash();
    await refreshTabs();
    setMessage(`Tab "${tabLabel(result.value)}" restored.`);
    openTab(result.value.tabId);
  };
  const moveTab = async (tabId: string, direction: "up" | "down"): Promise<void> => {
    const order = tabs.map((tab) => tab.tabId);
    const next = orderAfterMove(order, tabId, direction === "up" ? "left" : "right");
    if (next.every((entry, index) => entry === order[index])) return;
    setRowMenu(null);
    await run(() => reorderTabs(artifactId, next));
  };
  const startRename = (tab: DocumentTab): void => {
    setRowMenu(null);
    setRenamingId(tab.tabId);
    setRenameValue(LABEL_OF(tab));
  };
  const commitRename = async (tab: DocumentTab): Promise<void> => {
    const next = renameValue.trim();
    setRenamingId(null);
    if (next === "" || next === LABEL_OF(tab)) return;
    await run(() => renameTab(artifactId, tab.tabId, next));
  };

  return (
    <div ref={rootRef} className="doc-tabs-dock z-14">
      <button
        type="button"
        className="doc-dock-trigger"
        aria-label="Tabs"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          setOpen((current) => !current);
          setRowMenu(null);
          setTrashOpen(false);
        }}
      >
        <Icon name="layers" className="size-4" />
        <span className="doc-dock-trigger-label">{activeLabel}</span>
        <Icon name="chev" className="size-3.5 text-fg-subtle" />
      </button>
      {open ? (
        <div role="menu" aria-label="Tabs" className={`doc-tabs-menu ${floatingSurfaceClass}`}>
          <p className="doc-menu-eyebrow">Tabs</p>
          {message !== "" ? (
            <p role="status" className="doc-tabs-message">
              {message}
            </p>
          ) : null}
          <ul className="doc-tabs-list">
            {tabs.map((tab) => {
              const label = LABEL_OF(tab);
              const active = tab.tabId === activeTabId;
              return (
                <li key={tab.tabId} className="doc-tab-row">
                  {renamingId === tab.tabId ? (
                    <div className="doc-tab-rename">
                      <input
                        aria-label="Rename tab"
                        className="doc-tab-input"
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
                        className="doc-tab-save"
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
                      className={`doc-tab-option${active ? " is-active" : ""}`}
                      aria-current={active ? "page" : undefined}
                      aria-label={`Open tab: ${label}`}
                      onClick={() => openTab(tab.tabId)}
                    >
                      <Icon name="layers" className="size-4 shrink-0 text-fg-subtle" />
                      <span className="truncate">{label}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="doc-tab-more"
                    aria-label={`Tab actions: ${label}`}
                    aria-haspopup="menu"
                    aria-expanded={rowMenu === tab.tabId}
                    onClick={() => setRowMenu((current) => (current === tab.tabId ? null : tab.tabId))}
                  >
                    <Icon name="more" className="size-4" />
                  </button>
                  {rowMenu === tab.tabId ? (
                    <div
                      role="menu"
                      aria-label={`Tab actions: ${label}`}
                      className={`doc-tab-submenu ${floatingSurfaceClass}`}
                    >
                      <button
                        type="button"
                        role="menuitem"
                        className="doc-tab-action"
                        aria-label={`Rename tab: ${label}`}
                        disabled={!canEdit || busy}
                        onClick={() => startRename(tab)}
                      >
                        <Icon name="text" className="size-4" /> Rename
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="doc-tab-action"
                        aria-label={`Duplicate tab: ${label}`}
                        disabled={!canEdit || busy}
                        onClick={() => void duplicate(tab.tabId)}
                      >
                        <Icon name="copy" className="size-4" /> Duplicate
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="doc-tab-action"
                        aria-label={`Move tab up: ${label}`}
                        disabled={!canEdit || busy || tab.position <= 0}
                        onClick={() => void moveTab(tab.tabId, "up")}
                      >
                        <Icon name="chev-up" className="size-4" /> Move up
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="doc-tab-action"
                        aria-label={`Move tab down: ${label}`}
                        disabled={!canEdit || busy || tab.position >= tabs.length - 1}
                        onClick={() => void moveTab(tab.tabId, "down")}
                      >
                        <Icon name="chev" className="size-4" /> Move down
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="doc-tab-action is-danger"
                        aria-label={`Delete tab: ${label}`}
                        disabled={!canEdit || busy || !canDeleteTab(tab, tabs.length)}
                        onClick={() => void remove(tab.tabId)}
                      >
                        <Icon name="trash" className="size-4" /> Delete
                      </button>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
          <div className="doc-tabs-footer">
            <button
              type="button"
              className="doc-tab-footer-button"
              aria-label="Add tab"
              disabled={!canEdit || busy}
              onClick={() => void addTab()}
            >
              <Icon name="plus" className="size-4" /> Add tab
            </button>
            <button
              type="button"
              className="doc-tab-footer-button"
              aria-label="Deleted tabs"
              aria-expanded={trashOpen}
              onClick={() => setTrashOpen((current) => !current)}
            >
              <Icon name="trash" className="size-4" />
              <span className="flex-1 text-left">Deleted tabs</span>
              <span className="tabular-nums text-fg-subtle">{trash.length}</span>
            </button>
          </div>
          {trashOpen ? (
            <div aria-label="Deleted tabs" className="doc-tabs-trash">
              {trash.length === 0 ? (
                <p className="doc-tabs-empty">No deleted tabs.</p>
              ) : (
                <ul className="doc-tabs-list">
                  {trash.map((entry) => (
                    <li key={entry.id} className="flex items-center justify-between gap-2">
                      <span className="min-w-0 truncate text-[12.5px] text-fg-muted">
                        {entry.name}
                        <span className="ml-1.5 text-[11px] text-fg-subtle">
                          {new Date(entry.deletedAt).toLocaleDateString()}
                        </span>
                      </span>
                      <button
                        type="button"
                        className="doc-tab-save"
                        aria-label={`Recover tab: ${entry.name}`}
                        disabled={!canEdit || busy}
                        onClick={() => void recover(entry.id)}
                      >
                        Recover
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export type DocIndexSettingsProps = {
  config: DocIndexConfig;
  canEdit: boolean;
  hasHeadings: boolean;
  onChange: (config: DocIndexConfig) => void;
  onClose: () => void;
};

export function DocIndexSettings({ config, canEdit, hasHeadings, onChange, onClose }: DocIndexSettingsProps) {
  const [message, setMessage] = useState("");
  const toggleLevel = (level: number): void => {
    if (!canEdit) return;
    const has = config.levels.includes(level);
    if (has && config.levels.length === 1) {
      setMessage("Keep at least one heading level.");
      return;
    }
    setMessage("");
    const levels = has
      ? config.levels.filter((entry) => entry !== level)
      : [...config.levels, level].sort((a, b) => a - b);
    onChange({ levels, scope: config.scope });
  };
  return (
    <aside role="region" aria-label="Table of contents settings" className={`doc-toc-settings ${floatingSurfaceClass}`}>
      <div className="doc-toc-settings-head">
        <p className="doc-menu-eyebrow m-0">Table of contents</p>
        <button type="button" className="doc-find-icon" aria-label="Close table of contents settings" onClick={onClose}>
          <Icon name="x" className="size-3.5" />
        </button>
      </div>
      <p className="doc-toc-note">
        The table of contents is generated and cannot be edited. Change the headings instead.
      </p>
      {hasHeadings ? null : <p className="doc-toc-note">Add headings and they will appear here.</p>}
      <fieldset className="doc-toc-levels" disabled={!canEdit}>
        <legend className="doc-menu-eyebrow">Levels</legend>
        <div className="doc-toc-level-grid">
          {[1, 2, 3, 4, 5, 6].map((level) => (
            <label key={level} className="doc-toc-level">
              <input
                type="checkbox"
                aria-label={`Include level ${level}`}
                checked={config.levels.includes(level)}
                onChange={() => toggleLevel(level)}
              />
              H{level}
            </label>
          ))}
        </div>
      </fieldset>
      <label className="doc-toc-scope">
        <span className="doc-menu-eyebrow">Scope</span>
        <select
          aria-label="Index scope"
          className="doc-tab-input"
          value={config.scope}
          disabled={!canEdit}
          onChange={(event) =>
            onChange({ levels: config.levels, scope: event.target.value === "document" ? "document" : "tab" })
          }
        >
          <option value="document">Whole document</option>
          <option value="tab">This tab</option>
        </select>
      </label>
      {message !== "" ? (
        <p role="status" className="doc-toc-note">
          {message}
        </p>
      ) : null}
    </aside>
  );
}

export type DocReferenceEntry = {
  nodeId: string;
  title: string;
  level: number;
  tabId: string;
  tabLabel: string;
  active: boolean;
};

export type DocReferencePickerProps = {
  entries: readonly DocReferenceEntry[];
  canEdit: boolean;
  onSelect: (entry: DocReferenceEntry) => void;
  onClose: () => void;
};

export function DocReferencePicker({ entries, canEdit, onSelect, onClose }: DocReferencePickerProps) {
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    inputRef.current?.focus({ preventScroll: true });
  }, []);
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (needle === "") return entries;
    return entries.filter((entry) => entry.title.toLowerCase().includes(needle));
  }, [entries, query]);
  const groups = useMemo(() => {
    const byTab = new Map<string, { tabId: string; label: string; entries: DocReferenceEntry[] }>();
    for (const entry of filtered) {
      const existing = byTab.get(entry.tabId);
      if (existing !== undefined) existing.entries.push(entry);
      else byTab.set(entry.tabId, { tabId: entry.tabId, label: entry.tabLabel, entries: [entry] });
    }
    return [...byTab.values()];
  }, [filtered]);
  return (
    <div className="doc-table-dialog-backdrop">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Reference to section"
        className="doc-reference-dialog"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          }
        }}
      >
        <p className="doc-table-dialog-title">Reference to section</p>
        <input
          ref={inputRef}
          aria-label="Search headings"
          className="doc-find-input doc-reference-search"
          placeholder="Search headings"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <div className="doc-reference-list">
          {entries.length === 0 ? (
            <p role="status" className="doc-reference-empty">
              Add a heading first to reference it.
            </p>
          ) : filtered.length === 0 ? (
            <p role="status" className="doc-reference-empty">
              No headings match.
            </p>
          ) : (
            groups.map((group) => (
              <section key={group.tabId} aria-label={`${group.label} headings`} className="doc-reference-group">
                <p className="doc-menu-eyebrow">{group.label}</p>
                <ul className="list-none p-0 m-0 grid gap-0.5">
                  {group.entries.map((entry) => (
                    <li key={entry.nodeId}>
                      <button
                        type="button"
                        className="doc-reference-entry"
                        disabled={!canEdit}
                        style={
                          { paddingLeft: `${10 + Math.min(5, Math.max(0, entry.level - 1)) * 10}px` } as CSSProperties
                        }
                        onClick={() => onSelect(entry)}
                      >
                        <span aria-hidden="true" className="text-[11px] text-fg-subtle">
                          H{entry.level}
                        </span>
                        <span className="truncate">{entry.title === "" ? "Untitled section" : entry.title}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            ))
          )}
        </div>
        <div className="doc-table-dialog-actions">
          <button type="button" className="doc-secondary-button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}

export function docOutlineEntriesOf(state: DocState): DocOutlineEntry[] {
  return docOutline(state);
}
