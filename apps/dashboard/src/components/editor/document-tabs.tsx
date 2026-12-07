import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";

import type { ManageResult } from "@/auth-client.ts";
import { Button, ButtonGroup } from "@/components/ui/button.tsx";
import { Dialog, DialogContent, DialogFoot, DialogHead, DialogSection, DialogTitle } from "@/components/ui/dialog.tsx";
import { Icon } from "@/components/ui/icon.tsx";
import { Menu, MenuItem } from "@/components/ui/menu.tsx";
import { PageSwitcher, type PageSwitcherItem } from "@/components/ui/page-switcher.tsx";
import { queryKeys } from "@/query/keys.ts";
import { editorTabSearch } from "@/route-search.ts";
import { createTab, deleteTab, renameTab, reorderTabs, tabMessage } from "@/tabs-api.ts";
import {
  canDeleteTab,
  canRenameTab,
  DEFAULT_TAB_ID,
  EXPORT_OFFERINGS,
  exportUrl,
  newTabId,
  orderAfterMove,
  tabLabel,
  type DocumentTab,
  type ExportFormat,
} from "@/viewer-tabs.ts";

const PINNED_KEY = "artiflow:doc-tabs-pinned";
const RENAME_KEY = "artiflow:doc-tabs-rename";

const readPinned = (): boolean => {
  try {
    return window.localStorage.getItem(PINNED_KEY) === "true";
  } catch {
    return false;
  }
};

const writePinned = (pinned: boolean) => {
  try {
    window.localStorage.setItem(PINNED_KEY, String(pinned));
  } catch {
    return;
  }
};

const readRenameRequest = (): string | null => {
  try {
    return window.sessionStorage.getItem(RENAME_KEY);
  } catch {
    return null;
  }
};

const rememberRenameRequest = (tabId: string) => {
  try {
    window.sessionStorage.setItem(RENAME_KEY, tabId);
  } catch {
    return;
  }
};

const forgetRenameRequest = () => {
  try {
    window.sessionStorage.removeItem(RENAME_KEY);
  } catch {
    return;
  }
};

const nextTabDraft = (tabs: readonly DocumentTab[]): { tabId: string; name: string } => {
  const takenIds = new Set(tabs.map((tab) => tab.tabId));
  const takenNames = new Set(tabs.map((tab) => tabLabel(tab).toLowerCase()));
  for (let index = 1; index < 1000; index += 1) {
    const name = index === 1 ? "Untitled tab" : `Untitled tab ${index}`;
    const tabId = newTabId(name);
    if (!takenIds.has(tabId) && !takenNames.has(name.toLowerCase())) return { tabId, name };
  }
  const fallback = `Untitled tab ${tabs.length + 1}`;
  return { tabId: newTabId(fallback), name: fallback };
};

const deleteBlocked = (tab: DocumentTab, count: number): string | null => {
  if (canDeleteTab(tab, count)) return null;
  return tab.tabId === DEFAULT_TAB_ID ? "The main tab cannot be deleted." : "A document keeps at least one tab.";
};

export function DocumentTabSwitcher({
  artifactId,
  tabs,
  activeTabId,
  readOnly,
  onPopoverHeightChange,
}: {
  artifactId: string;
  tabs: readonly DocumentTab[];
  activeTabId: string;
  readOnly: boolean;
  onPopoverHeightChange?: (height: number) => void;
}) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const [deleting, setDeleting] = useState<DocumentTab | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pinned, setPinned] = useState(readPinned);
  const [pendingRenameId] = useState(readRenameRequest);

  useEffect(() => {
    if (pendingRenameId === null) return;
    forgetRenameRequest();
  }, [pendingRenameId]);

  const refresh = () => client.invalidateQueries({ queryKey: queryKeys.artifact.tabs(artifactId) });

  const openTab = (tabId: string) => {
    void navigate({ to: "/edit/$artifactId", params: { artifactId }, search: editorTabSearch(tabId) });
  };

  const run = async (mutate: () => Promise<ManageResult<unknown>>, settle: () => void) => {
    setBusy(true);
    setError(null);
    const result = await mutate();
    setBusy(false);
    if (!result.ok) {
      setError(tabMessage(result.code, result.error));
      return;
    }
    setDeleting(null);
    settle();
    await refresh();
  };

  const items: PageSwitcherItem[] = tabs.map((tab) => ({ id: tab.tabId, name: tabLabel(tab) }));

  const create = async () => {
    const draft = nextTabDraft(tabs);
    setBusy(true);
    setError(null);
    const result = await createTab(artifactId, draft);
    setBusy(false);
    if (!result.ok) {
      setError(tabMessage(result.code, result.error));
      return;
    }
    rememberRenameRequest(draft.tabId);
    await refresh();
    openTab(draft.tabId);
  };

  const order = tabs.map((tab) => tab.tabId);

  const move = (tabId: string, delta: -1 | 1) => {
    const next = orderAfterMove(order, tabId, delta === -1 ? "left" : "right");
    if (next.every((candidate, index) => candidate === order[index])) return;
    void run(
      () => reorderTabs(artifactId, next),
      () => undefined,
    );
  };

  const rename = (tabId: string, name: string) => {
    if (!canRenameTab({ tabId }) || readOnly) return;
    void run(
      () => renameTab(artifactId, tabId, name),
      () => undefined,
    );
  };

  return (
    <div className="editor-page-switcher">
      <PageSwitcher
        label="Document tabs"
        items={items}
        activeId={activeTabId}
        onSelect={(tabId) => {
          if (tabId === activeTabId) return;
          openTab(tabId);
        }}
        onCreate={() => void create()}
        createLabel="New tab"
        onRename={rename}
        onMove={move}
        onDelete={(tabId) => {
          const tab = tabs.find((candidate) => candidate.tabId === tabId);
          if (tab === undefined) return;
          setError(null);
          setDeleting(tab);
        }}
        removeBlocked={(tabId) => {
          const tab = tabs.find((candidate) => candidate.tabId === tabId);
          return tab === undefined ? null : deleteBlocked(tab, tabs.length);
        }}
        readOnly={readOnly}
        pinned={pinned}
        onPinnedChange={(next) => {
          setPinned(next);
          writePinned(next);
        }}
        pendingRenameId={pendingRenameId}
        onPopoverHeight={onPopoverHeightChange}
      />
      {error !== null && deleting === null ? (
        <p role="alert" className="page-switcher-error">
          {error}
        </p>
      ) : null}
      {deleting === null ? null : (
        <TabDeleteDialog
          tab={deleting}
          busy={busy}
          error={error}
          onClose={() => {
            if (busy) return;
            setDeleting(null);
            setError(null);
          }}
          onConfirm={() =>
            void run(
              () => deleteTab(artifactId, deleting.tabId),
              () => {
                if (deleting.tabId === activeTabId) openTab(DEFAULT_TAB_ID);
              },
            )
          }
        />
      )}
    </div>
  );
}

function TabDeleteDialog({
  tab,
  busy,
  error,
  onClose,
  onConfirm,
}: {
  tab: DocumentTab;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent size="sm" aria-describedby={undefined}>
        <DialogHead />
        <DialogTitle>Delete “{tabLabel(tab)}”?</DialogTitle>
        <DialogSection className="border-t-0">
          <p className="m-0 text-[14px] text-fg-muted">
            The tab, its document and its saved revisions are deleted for good. This cannot be undone.
          </p>
          {error ? (
            <p role="alert" className="text-[13px] text-danger-text">
              {error}
            </p>
          ) : null}
        </DialogSection>
        <DialogFoot className="justify-end">
          <ButtonGroup>
            <Button variant="ghost" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button variant="danger" onClick={onConfirm} disabled={busy}>
              {busy ? "Deleting…" : "Delete tab"}
            </Button>
          </ButtonGroup>
        </DialogFoot>
      </DialogContent>
    </Dialog>
  );
}

const ICONS: Record<ExportFormat, "markdown" | "doc" | "ext"> = { markdown: "markdown", docx: "doc", pdf: "ext" };

export function ExportMenu({ artifactId, tabId }: { artifactId: string; tabId: string }) {
  return (
    <Menu
      label="Export format"
      align="end"
      trigger={
        <button type="button" className="editor-export" aria-label="Export">
          <Icon name="down" />
          <span>Export</span>
        </button>
      }
    >
      {EXPORT_OFFERINGS.map((offering) => (
        <MenuItem
          key={offering.format}
          icon={ICONS[offering.format]}
          onClick={() => window.location.assign(exportUrl(artifactId, offering.format, tabId))}
        >
          {offering.label}
        </MenuItem>
      ))}
    </Menu>
  );
}
