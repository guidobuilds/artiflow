import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";

import type { ManageResult } from "@/auth-client.ts";
import { NavDock, type NavFocusRequest, type NavFocusTarget, type NavRowItem } from "@/components/chrome/nav-dock.tsx";
import { narrowPanelViewport } from "@/components/chrome/use-artifact-panel.ts";
import { Button, ButtonGroup } from "@/components/ui/button.tsx";
import { Dialog, DialogContent, DialogFoot, DialogHead, DialogSection, DialogTitle } from "@/components/ui/dialog.tsx";
import { queryKeys } from "@/query/keys.ts";
import { editorTabSearch } from "@/route-search.ts";
import { createTab, deleteTab, renameTab, reorderTabs, tabMessage } from "@/tabs-api.ts";
import {
  canDeleteTab,
  canRenameTab,
  DEFAULT_TAB_ID,
  newTabId,
  orderAfterMove,
  tabLabel,
  type DocumentTab,
} from "@/viewer-tabs.ts";

const PINNED_KEY = "artiflow:doc-tabs-pinned";
const RENAME_KEY = "artiflow:doc-tabs-rename";

const readOpen = (): boolean => {
  try {
    return window.localStorage.getItem(PINNED_KEY) === "true";
  } catch {
    return false;
  }
};

const writeOpen = (open: boolean) => {
  try {
    window.localStorage.setItem(PINNED_KEY, String(open));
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

export const tabsStartOpen = (remembered: boolean, narrow: boolean, pendingRename: boolean): boolean =>
  pendingRename || (!narrow && remembered);

export const tabsPersistOpen = (narrow: boolean): boolean => !narrow;

export type TabsFocusTarget = "active-row" | "tabs-button";

export type TabDialogOutcome = "cancelled" | "deleted";

export const focusAfterDeletingTab = (open: boolean): TabsFocusTarget => (open ? "active-row" : "tabs-button");

export const dialogCloseFocus = (outcome: TabDialogOutcome, open: boolean): "return-focus" | TabsFocusTarget =>
  outcome === "cancelled" ? "return-focus" : focusAfterDeletingTab(open);

const navTargetOf = (target: TabsFocusTarget): NavFocusTarget => (target === "active-row" ? "active-row" : "button");

let pendingFocusAfterDelete: TabsFocusTarget | null = null;

export const rememberTabFocusOnMount = (target: TabsFocusTarget): void => {
  pendingFocusAfterDelete = target;
};

export const peekPendingTabFocus = (): TabsFocusTarget | null => pendingFocusAfterDelete;

export const consumePendingTabFocus = (): TabsFocusTarget | null => {
  const target = pendingFocusAfterDelete;
  pendingFocusAfterDelete = null;
  return target;
};

export function DocumentTabSwitcher({
  artifactId,
  tabs,
  activeTabId,
  readOnly,
  canAddTab,
}: {
  artifactId: string;
  tabs: readonly DocumentTab[];
  activeTabId: string;
  readOnly: boolean;
  canAddTab: boolean;
}) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const [deleting, setDeleting] = useState<DocumentTab | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [initial] = useState(() => ({
    pendingRenameId: readRenameRequest(),
    narrow: narrowPanelViewport(),
    remembered: readOpen(),
    focus: peekPendingTabFocus(),
  }));
  const [pendingRenameId, setPendingRenameId] = useState<string | null>(initial.pendingRenameId);
  const [open, setOpen] = useState(() =>
    tabsStartOpen(initial.remembered, initial.narrow, initial.pendingRenameId !== null),
  );
  const alive = useRef(true);
  const deleteReturnFocus = useRef<HTMLElement | null>(null);
  const deleteActive = useRef(false);
  const deleteOutcome = useRef<TabDialogOutcome | null>(null);
  const focusSerial = useRef(initial.focus === null ? 0 : 1);
  const [navFocus, setNavFocus] = useState<NavFocusRequest | null>(() =>
    initial.focus === null ? null : { target: navTargetOf(initial.focus), serial: 1 },
  );

  useEffect(() => {
    alive.current = true;
    consumePendingTabFocus();
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    if (pendingRenameId === null) return;
    forgetRenameRequest();
    if (tabsPersistOpen(initial.narrow)) writeOpen(true);
  }, [pendingRenameId, initial.narrow]);

  const requestNavFocus = (target: TabsFocusTarget) => {
    focusSerial.current += 1;
    setNavFocus({ target: navTargetOf(target), serial: focusSerial.current });
  };

  const changeOpen = (next: boolean) => {
    setOpen(next);
    if (!next) setPendingRenameId(null);
    if (tabsPersistOpen(narrowPanelViewport())) writeOpen(next);
  };

  const handleDialogClosed = () => {
    if (!alive.current) return;
    const outcome = deleteOutcome.current ?? "cancelled";
    deleteOutcome.current = null;
    const target = dialogCloseFocus(outcome, open);
    if (target === "return-focus") {
      const element = deleteReturnFocus.current;
      deleteReturnFocus.current = null;
      if (element !== null && element.isConnected) {
        element.focus({ preventScroll: true });
        return;
      }
      requestNavFocus(focusAfterDeletingTab(open));
      return;
    }
    if (deleteActive.current) return;
    requestNavFocus(target);
  };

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

  const items: NavRowItem[] = tabs.map((tab) => ({ id: tab.tabId, name: tabLabel(tab), icon: "doc" }));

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
    <>
      <NavDock
        buttonLabel="Tabs"
        buttonIcon="doc"
        label="Document tabs"
        items={items}
        activeId={activeTabId}
        open={open}
        onOpenChange={changeOpen}
        focusRequest={navFocus}
        onPendingRenameDone={() => setPendingRenameId(null)}
        onSelect={(tabId) => {
          if (tabId === activeTabId) return;
          openTab(tabId);
        }}
        onAfterSelect={() => {
          if (narrowPanelViewport()) changeOpen(false);
        }}
        onRename={rename}
        onMove={move}
        onDelete={(tabId, returnFocus) => {
          const tab = tabs.find((candidate) => candidate.tabId === tabId);
          if (tab === undefined) return;
          setError(null);
          deleteReturnFocus.current = returnFocus;
          deleteActive.current = tabId === activeTabId;
          deleteOutcome.current = null;
          setDeleting(tab);
        }}
        removeBlocked={(tabId) => {
          const tab = tabs.find((candidate) => candidate.tabId === tabId);
          return tab === undefined ? null : deleteBlocked(tab, tabs.length);
        }}
        readOnly={readOnly}
        createLabel="Add tab"
        onCreate={canAddTab && !readOnly ? () => void create() : undefined}
        pendingRenameId={pendingRenameId}
      >
        {error !== null && deleting === null ? (
          <p
            role="alert"
            className="mx-0 mt-1.5 mb-0 max-w-[34ch] rounded-[8px] border border-line-strong bg-bg-raised px-2 py-1 text-[11.5px] leading-[1.4] text-danger-text"
          >
            {error}
          </p>
        ) : null}
      </NavDock>
      {deleting === null ? null : (
        <TabDeleteDialog
          tab={deleting}
          busy={busy}
          error={error}
          onClose={() => {
            if (busy) return;
            deleteOutcome.current = "cancelled";
            setDeleting(null);
            setError(null);
          }}
          onClosed={handleDialogClosed}
          onConfirm={() =>
            void run(
              () => deleteTab(artifactId, deleting.tabId),
              () => {
                deleteOutcome.current = "deleted";
                if (deleting.tabId === activeTabId) {
                  rememberTabFocusOnMount(
                    focusAfterDeletingTab(tabsStartOpen(readOpen(), narrowPanelViewport(), false)),
                  );
                  openTab(DEFAULT_TAB_ID);
                }
              },
            )
          }
        />
      )}
    </>
  );
}

function TabDeleteDialog({
  tab,
  busy,
  error,
  onClose,
  onClosed,
  onConfirm,
}: {
  tab: DocumentTab;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onClosed: () => void;
  onConfirm: () => void;
}) {
  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        size="sm"
        aria-describedby={undefined}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onClosed();
        }}
      >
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
