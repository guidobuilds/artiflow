import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import type { ManageResult } from "@/auth-client.ts";
import { Button, ButtonGroup } from "@/components/ui/button.tsx";
import { Dialog, DialogContent, DialogFoot, DialogHead, DialogSection, DialogTitle } from "@/components/ui/dialog.tsx";
import { Icon } from "@/components/ui/icon.tsx";
import { Field, Input } from "@/components/ui/input.tsx";
import { Menu, MenuItem, MenuSeparator } from "@/components/ui/menu.tsx";
import { queryKeys } from "@/query/keys.ts";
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
  withTab,
  type DocumentTab,
  type ExportFormat,
  type MoveDirection,
} from "@/viewer-tabs.ts";

type TabDialog = { kind: "create" } | { kind: "rename"; tab: DocumentTab } | { kind: "delete"; tab: DocumentTab };

const TAB_NAME_MAX = 64;

export function DocumentTabs({
  artifactId,
  tabs,
  activeTabId,
}: {
  artifactId: string;
  tabs: readonly DocumentTab[];
  activeTabId: string;
}) {
  const client = useQueryClient();
  const [dialog, setDialog] = useState<TabDialog | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = () => client.invalidateQueries({ queryKey: queryKeys.artifact.tabs(artifactId) });

  const run = async (mutate: () => Promise<ManageResult<unknown>>, settle: () => void) => {
    setBusy(true);
    setError(null);
    const result = await mutate();
    setBusy(false);
    if (!result.ok) {
      setError(tabMessage(result.code, result.error));
      return;
    }
    setDialog(null);
    settle();
    await refresh();
  };

  const order = tabs.map((tab) => tab.tabId);

  const move = (tab: DocumentTab, direction: MoveDirection) => {
    const next = orderAfterMove(order, tab.tabId, direction);
    if (next.every((tabId, index) => tabId === order[index])) return;
    void run(
      () => reorderTabs(artifactId, next),
      () => undefined,
    );
  };

  const closeDialog = () => {
    if (busy) return;
    setDialog(null);
    setError(null);
  };

  return (
    <>
      <nav aria-label="Document tabs" className="editor-tablist">
        {tabs.map((tab, index) => (
          <span key={tab.tabId} className="editor-tab-slot">
            <button
              type="button"
              className="editor-tab"
              aria-current={tab.tabId === activeTabId ? "page" : undefined}
              title={tabLabel(tab)}
              onClick={() => {
                if (tab.tabId === activeTabId) return;
                window.location.assign(withTab(window.location.search, tab.tabId));
              }}
            >
              {tabLabel(tab)}
            </button>
            <Menu
              label={`Actions for ${tabLabel(tab)}`}
              align="end"
              trigger={
                <button type="button" className="editor-tab-menu" aria-label={`Actions for ${tabLabel(tab)}`}>
                  <Icon name="more" />
                </button>
              }
            >
              <MenuItem
                icon="pencil"
                disabled={busy || !canRenameTab(tab)}
                onClick={() => {
                  setError(null);
                  setDialog({ kind: "rename", tab });
                }}
              >
                Rename
              </MenuItem>
              <MenuItem icon="left" disabled={busy || index === 0} onClick={() => move(tab, "left")}>
                Move left
              </MenuItem>
              <MenuItem icon="right" disabled={busy || index === tabs.length - 1} onClick={() => move(tab, "right")}>
                Move right
              </MenuItem>
              <MenuSeparator />
              <MenuItem
                icon="trash"
                danger
                disabled={busy || !canDeleteTab(tab, tabs.length)}
                onClick={() => {
                  setError(null);
                  setDialog({ kind: "delete", tab });
                }}
              >
                Delete
              </MenuItem>
            </Menu>
          </span>
        ))}
      </nav>
      <button
        type="button"
        className="editor-tab-menu editor-tab-new"
        aria-label="New tab"
        title="New tab"
        disabled={busy}
        onClick={() => {
          setError(null);
          setDialog({ kind: "create" });
        }}
      >
        <Icon name="plus" />
      </button>
      {error !== null && dialog === null ? (
        <p
          role="alert"
          className="absolute top-full left-2 z-10 mt-1 rounded-md border border-line-strong bg-bg-raised px-2 py-1 text-[12.5px] text-danger-text shadow-floating"
        >
          {error}
        </p>
      ) : null}
      {dialog?.kind === "create" ? (
        <TabNameDialog
          title="New tab"
          description="The tab gets its own document, drafts and export."
          submitLabel="Create tab"
          initialName=""
          previewTabId
          busy={busy}
          error={error}
          onClose={closeDialog}
          onSubmit={(name) =>
            void run(
              () => createTab(artifactId, { tabId: newTabId(name), name }),
              () => undefined,
            )
          }
        />
      ) : null}
      {dialog?.kind === "rename" ? (
        <TabNameDialog
          title="Rename tab"
          description="Only the label changes. The tab keeps its document, revisions and links."
          submitLabel="Save name"
          initialName={tabLabel(dialog.tab)}
          previewTabId={false}
          busy={busy}
          error={error}
          onClose={closeDialog}
          onSubmit={(name) =>
            void run(
              () => renameTab(artifactId, dialog.tab.tabId, name),
              () => undefined,
            )
          }
        />
      ) : null}
      {dialog?.kind === "delete" ? (
        <TabDeleteDialog
          tab={dialog.tab}
          busy={busy}
          error={error}
          onClose={closeDialog}
          onConfirm={() =>
            void run(
              () => deleteTab(artifactId, dialog.tab.tabId),
              () => {
                if (dialog.tab.tabId === activeTabId)
                  window.location.assign(withTab(window.location.search, DEFAULT_TAB_ID));
              },
            )
          }
        />
      ) : null}
    </>
  );
}

function TabNameDialog({
  title,
  description,
  submitLabel,
  initialName,
  previewTabId,
  busy,
  error,
  onClose,
  onSubmit,
}: {
  title: string;
  description: string;
  submitLabel: string;
  initialName: string;
  previewTabId: boolean;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (name: string) => void;
}) {
  const [name, setName] = useState(initialName);
  const trimmed = name.trim();
  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent size="sm" aria-describedby={undefined}>
        <DialogHead />
        <DialogTitle>{title}</DialogTitle>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (trimmed === "" || busy) return;
            onSubmit(trimmed);
          }}
        >
          <DialogSection className="border-t-0">
            <p className="m-0 text-[14px] text-fg-muted">{description}</p>
            <Field
              label="Tab name"
              htmlFor="tab-name"
              error={error ?? undefined}
              hint={previewTabId ? `Tab id: ${newTabId(name)}` : undefined}
            >
              <Input
                id="tab-name"
                value={name}
                maxLength={TAB_NAME_MAX}
                autoFocus
                disabled={busy}
                aria-invalid={error !== null || undefined}
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
          </DialogSection>
          <DialogFoot className="justify-end">
            <ButtonGroup>
              <Button variant="ghost" onClick={onClose} disabled={busy}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" disabled={busy || trimmed === ""}>
                {busy ? "Saving…" : submitLabel}
              </Button>
            </ButtonGroup>
          </DialogFoot>
        </form>
      </DialogContent>
    </Dialog>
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
        <button type="button" className="editor-tab-action" aria-label="Export">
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
