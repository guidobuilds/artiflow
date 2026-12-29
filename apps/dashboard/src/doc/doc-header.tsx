import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";

import type { ArtifactAccess } from "@artiflow/domain/comment-permissions";
import { renameArtifact, renameNotice, renameState } from "../lib/artifact-api.ts";
import { DOC_TOAST_KEYS, type DocNotify } from "./doc-feedback.ts";
import type { ShareGuard } from "../share/share-state.ts";
import { ShareWindow } from "../share/share-window.tsx";
import { ArtifactDeleteWindow } from "@/components/chrome/artifact-delete.tsx";
import { ArtifactPeople } from "@/components/chrome/artifact-people.tsx";
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu.tsx";
import { Icon } from "@/components/ui/icon.tsx";
import { ToolbarButton } from "@/components/ui/toolbar.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip.tsx";
import { queryKeys } from "@/query/keys.ts";
import { EXPORT_OFFERINGS, exportUrl, type ExportFormat } from "@/lib/viewer-tabs.ts";
import { useNarrowViewport } from "./doc-viewport-hooks.ts";

const DOC_EXPORT_ICONS: Record<ExportFormat, "markdown" | "doc" | "html" | "text" | "ext"> = {
  markdown: "markdown",
  docx: "doc",
  html: "html",
  text: "text",
  pdf: "ext",
};

const copyPageLink = async (onNotice: DocNotify): Promise<void> => {
  if (navigator.clipboard?.writeText === undefined) {
    onNotice("The link could not be copied.", { tone: "error", key: DOC_TOAST_KEYS.copy });
    return;
  }
  try {
    await navigator.clipboard.writeText(window.location.href);
    onNotice("Link copied.", { tone: "success", key: DOC_TOAST_KEYS.copy });
  } catch {
    onNotice("The link could not be copied.", { tone: "error", key: DOC_TOAST_KEYS.copy });
  }
};

export type DocHeaderPerson = { id: string; name: string };

export type DocHeaderProps = {
  artifactId: string;
  title: string;
  revisionNumber: number;
  embed: boolean;
  role: ArtifactAccess;
  canEdit: boolean;
  localPermissionLost: boolean;
  connectionLabel: string;
  saveLabel: string;
  statusTone: "ok" | "bad" | "warn";
  announcement?: string;
  suggestionStatus?: string;
  onReconnect?: () => void;
  autoFocusTitle: boolean;
  onNotice: DocNotify;
  onDismiss?: (key: string) => void;
  onTitleRenamed?: (nextTitle: string) => void;
  onTitleEnter?: () => void;
  commentsControl?: ReactNode;
  compactMenu?: ReactNode;
  currentTabId?: string;
  historyOpen?: boolean;
  onToggleHistory?: () => void;
  onPublish?: () => void;
  publishing?: boolean;
  onOpenFind?: () => void;
  onOpenShortcuts?: () => void;
  onReload?: () => void;
  onToggleFullScreen?: () => void;
  canDelete?: boolean;
  people?: readonly DocHeaderPerson[];
};

export function DocHeader({
  artifactId,
  title,
  revisionNumber,
  embed,
  role,
  canEdit,
  localPermissionLost,
  connectionLabel,
  saveLabel,
  statusTone,
  announcement,
  suggestionStatus,
  onReconnect,
  autoFocusTitle,
  onNotice,
  onDismiss,
  onTitleRenamed,
  onTitleEnter,
  commentsControl,
  compactMenu,
  currentTabId,
  historyOpen = false,
  onToggleHistory,
  onPublish,
  publishing = false,
  onOpenFind,
  onOpenShortcuts,
  onReload,
  onToggleFullScreen,
  canDelete = false,
  people,
}: DocHeaderProps) {
  const queryClient = useQueryClient();
  const narrow = useNarrowViewport();
  const [draft, setDraftTitle] = useState(title);
  const [renaming, setRenaming] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [titleWidth, setTitleWidth] = useState(0);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const titleMeasureRef = useRef<HTMLSpanElement>(null);
  const shareRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLButtonElement>(null);
  const shareGuard = useRef<ShareGuard | null>(null);
  const didAutoFocus = useRef(false);
  const cancelRename = useRef(false);
  const canRename = role === "owner" && canEdit && !embed && !localPermissionLost;
  const canPublish = canEdit && !embed && onPublish !== undefined && (role === "owner" || role === "editor");
  const canShare = canEdit && !embed && role === "owner";

  useEffect(() => {
    setDraftTitle(title);
  }, [title]);

  useEffect(() => {
    if (didAutoFocus.current || !autoFocusTitle || !canRename) return;
    didAutoFocus.current = true;
    const input = titleInputRef.current;
    if (input === null) return;
    input.focus({ preventScroll: true });
    input.select();
  }, [autoFocusTitle, canEdit, embed, draft, canRename]);

  useLayoutEffect(() => {
    const measure = (): void => {
      const node = titleMeasureRef.current;
      if (node === null) return;
      const next = Math.ceil(node.getBoundingClientRect().width);
      setTitleWidth((current) => (Math.abs(current - next) > 0.5 ? next : current));
    };
    measure();
    if (typeof document !== "undefined" && "fonts" in document) {
      void document.fonts.ready.then(measure).catch(() => {});
    }
  }, [draft, canEdit, embed]);

  const focusTitle = (): void => {
    if (!canRename) return;
    const input = titleInputRef.current;
    if (input === null) return;
    input.focus({ preventScroll: true });
    input.select();
  };

  const commitTitle = async (value: string): Promise<void> => {
    if (renaming) return;
    const next = value.trim();
    if (!canRename) {
      setDraftTitle(title);
      return;
    }
    const state = renameState(title, next);
    if (state !== "ready") {
      setDraftTitle(title);
      if (state === "unchanged") onDismiss?.(DOC_TOAST_KEYS.title);
      const notice = renameNotice(state);
      if (notice !== null) onNotice(notice, { tone: "error", key: DOC_TOAST_KEYS.title });
      return;
    }
    setRenaming(true);
    const result = await renameArtifact(artifactId, next);
    setRenaming(false);
    if (!result.ok) {
      setDraftTitle(title);
      onNotice("The name could not be saved. Press Enter to try again.", {
        tone: "error",
        key: DOC_TOAST_KEYS.title,
      });
      return;
    }
    setDraftTitle(result.value.title);
    onTitleRenamed?.(result.value.title);
    void queryClient.invalidateQueries({ queryKey: queryKeys.artifact.detail(artifactId) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.library.all });
  };

  const titleControl =
    canEdit && !embed ? (
      <>
        <span ref={titleMeasureRef} aria-hidden="true" className="doc-title-measure">
          {draft === "" ? "Untitled" : draft}
        </span>
        <input
          ref={titleInputRef}
          aria-label="Document title"
          className="doc-title-input"
          style={{ width: `${Math.max(24, Math.ceil(titleWidth) + 22)}px` } as CSSProperties}
          value={draft}
          readOnly={renaming || !canRename}
          aria-readonly={renaming || !canRename ? true : undefined}
          spellCheck={false}
          onChange={(event) => {
            if (canRename) setDraftTitle(event.target.value);
          }}
          onBlur={(event) => {
            if (cancelRename.current) {
              cancelRename.current = false;
              setDraftTitle(title);
              return;
            }
            void commitTitle(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              event.currentTarget.blur();
              onTitleEnter?.();
            }
            if (event.key === "Escape") {
              event.preventDefault();
              cancelRename.current = true;
              setDraftTitle(title);
              event.currentTarget.blur();
            }
          }}
        />
      </>
    ) : (
      <span className="min-w-0 truncate">{title}</span>
    );

  const exportDoc = async (format: ExportFormat): Promise<void> => {
    const url = exportUrl(artifactId, format, currentTabId ?? undefined);
    if (format !== "pdf") {
      window.location.assign(url);
      return;
    }
    try {
      const response = await fetch(url, { credentials: "include" });
      if (!response.ok) throw new Error("pdf_export_failed");
      const blob = await response.blob();
      const href = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = href;
      anchor.download = `${title.trim() === "" ? "document" : title.trim()}.pdf`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(href);
      onDismiss?.(DOC_TOAST_KEYS.pdf);
    } catch {
      onNotice("The PDF could not be created.", {
        tone: "error",
        key: DOC_TOAST_KEYS.pdf,
        action: {
          label: "Try again",
          onAction: () => {
            void exportDoc("pdf");
          },
        },
      });
    }
  };

  const exportSubmenu = (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger icon="down">Export</DropdownMenuSubTrigger>
      <DropdownMenuSubContent label="Export">
        {EXPORT_OFFERINGS.map((offering) => (
          <DropdownMenuItem
            key={offering.format}
            icon={DOC_EXPORT_ICONS[offering.format]}
            onSelect={() => void exportDoc(offering.format)}
          >
            {offering.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );

  if (embed) {
    return (
      <header className="doc-shell-header relative z-20 flex h-[52px] shrink-0 items-center gap-2 border-b border-line bg-bg px-3">
        <span className="flex items-center gap-1.5 px-2 text-base font-semibold tracking-tight">
          <span>artiflow</span>
        </span>
        <h1 id="doc-title" className="m-0 min-w-0 flex-1 truncate text-sm font-medium">
          {title}
        </h1>
        <span className="flex items-center gap-2 text-sm text-fg-muted">
          <span>You can view</span>
          <span className="tabular-nums">v{revisionNumber}</span>
        </span>
        <a
          aria-label="Open in Artiflow"
          className="doc-secondary-button"
          href={`/artifact/${encodeURIComponent(artifactId)}`}
        >
          Open in Artiflow
        </a>
      </header>
    );
  }

  const visibleConnection = connectionLabel !== "Connected";
  const shareBlocked = localPermissionLost ? "Read-only access" : undefined;
  return (
    <header className="doc-shell-header relative z-20 flex h-[52px] shrink-0 items-center gap-1 border-b border-line bg-bg px-3">
      <Tooltip disableHoverableContent>
        <TooltipTrigger asChild>
          <a href="/library" aria-label="Back to library" className="doc-back-link">
            <Icon name="left" className="size-[18px]" />
          </a>
        </TooltipTrigger>
        <TooltipContent side="bottom" align="start">
          Back to library
        </TooltipContent>
      </Tooltip>
      <div className="doc-title-row flex min-w-0 items-center">
        <h1 id="doc-title" className="m-0 flex min-w-0 items-center text-[15px] font-semibold text-fg">
          {titleControl}
        </h1>
        <DropdownMenu
          label={`Menu: ${title}`}
          trigger={
            <button ref={menuRef} type="button" aria-label={`Menu: ${title}`} className="doc-title-menu">
              <Icon name="more" className="size-[18px]" />
            </button>
          }
          align="start"
          className="w-[244px]"
        >
          {narrow && compactMenu !== undefined ? (
            <>
              {compactMenu}
              <DropdownMenuSeparator />
            </>
          ) : null}
          <DropdownMenuItem
            icon="pencil"
            disabledReason={canRename ? undefined : "Only the owner can rename"}
            onSelect={focusTitle}
          >
            Rename
          </DropdownMenuItem>
          <DropdownMenuItem icon="link" onSelect={() => void copyPageLink(onNotice)}>
            Copy link
          </DropdownMenuItem>
          <DropdownMenuItem
            icon="search"
            shortcut="⌘F"
            disabledReason={onOpenFind === undefined ? "Unavailable" : undefined}
            onSelect={() => onOpenFind?.()}
          >
            Find and replace
          </DropdownMenuItem>
          <DropdownMenuItem
            icon="keyboard"
            shortcut="?"
            disabledReason={onOpenShortcuts === undefined ? "Unavailable" : undefined}
            onSelect={() => onOpenShortcuts?.()}
          >
            Keyboard shortcuts
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          {exportSubmenu}
          <DropdownMenuItem
            icon="max"
            shortcut="F"
            disabledReason={onToggleFullScreen === undefined ? "Unavailable" : undefined}
            onSelect={() => onToggleFullScreen?.()}
          >
            Read full screen
          </DropdownMenuItem>
          <DropdownMenuItem
            icon="refresh"
            disabledReason={onReload === undefined ? "Unavailable" : undefined}
            onSelect={() => onReload?.()}
          >
            Reload
          </DropdownMenuItem>
          {narrow && !embed && onToggleHistory !== undefined ? (
            <DropdownMenuItem icon="history" onSelect={onToggleHistory}>
              History
            </DropdownMenuItem>
          ) : null}
          {narrow && canPublish ? (
            <DropdownMenuItem
              icon="cloud"
              disabledReason={publishing ? "Publishing…" : shareBlocked}
              onSelect={() => onPublish?.()}
            >
              Publish
            </DropdownMenuItem>
          ) : null}
          {narrow && canShare ? (
            <DropdownMenuItem icon="users" onSelect={() => setShareOpen(true)}>
              Share
            </DropdownMenuItem>
          ) : null}
          {canDelete ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem icon="trash" danger onSelect={() => setDeleteOpen(true)}>
                Delete
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenu>
      </div>
      <div className="doc-status-group ml-1" aria-label="Sync status">
        <span
          data-testid="doc-connection"
          data-state={connectionLabel}
          aria-label={connectionLabel}
          className={visibleConnection ? `doc-status doc-status-${statusTone}` : "sr-only"}
        >
          {visibleConnection ? <span aria-hidden="true" className="doc-status-dot" /> : null}
          <span className="doc-status-label">{connectionLabel}</span>
        </span>
        <span
          data-testid="doc-save"
          data-state={saveLabel}
          aria-label={saveLabel}
          className={`doc-status ${
            saveLabel === "Saved"
              ? "doc-status-ok"
              : saveLabel === "Conflict" || saveLabel === "Error"
                ? "doc-status-bad"
                : "doc-status-warn"
          }`}
        >
          <Icon name={connectionLabel === "Offline" ? "offline" : "cloud"} className="size-4 text-fg-subtle" />
          <span className="doc-status-label">{saveLabel}</span>
        </span>
        <span role="status" aria-live="polite" data-testid="doc-announcer" className="sr-only">
          {announcement ?? ""}
        </span>
        {suggestionStatus === undefined || suggestionStatus === "" ? null : (
          <span data-testid="doc-suggestion-status" className="doc-status doc-suggestion-status">
            {suggestionStatus}
          </span>
        )}
      </div>
      {connectionLabel === "Offline" && onReconnect !== undefined ? (
        <button type="button" className="doc-secondary-button" onClick={onReconnect}>
          Reconnect
        </button>
      ) : null}
      <div className="doc-header-actions ml-auto flex min-w-0 shrink-0 items-center gap-1">
        {people === undefined || people.length === 0 ? null : (
          <span className="doc-header-people" data-testid="doc-header-people">
            <ArtifactPeople people={people} />
          </span>
        )}
        {commentsControl ?? null}
        {!narrow && !embed && onToggleHistory !== undefined ? (
          <ToolbarButton label="History" icon="history" size="sm" pressed={historyOpen} onClick={onToggleHistory} />
        ) : null}
        {!narrow && canPublish ? (
          <ToolbarButton
            label="Publish"
            icon="cloud"
            size="sm"
            showLabel
            className="doc-header-pill"
            disabledReason={publishing ? "Publishing…" : shareBlocked}
            onClick={() => onPublish?.()}
          />
        ) : null}
        {!narrow && canShare ? (
          <ToolbarButton
            ref={shareRef}
            label="Share"
            icon="users"
            size="sm"
            tone="exit"
            showLabel
            className="doc-header-pill"
            pressed={shareOpen}
            disabledReason={shareBlocked}
            aria-haspopup="dialog"
            aria-expanded={shareOpen}
            onClick={() => {
              if (shareOpen && shareGuard.current?.hold() === true) return;
              setShareOpen(!shareOpen);
            }}
          />
        ) : null}
      </div>
      {!embed && canShare ? (
        <ShareWindow
          open={shareOpen}
          onClose={() => setShareOpen(false)}
          guard={shareGuard}
          artifactId={artifactId}
          title={title}
          kind="doc"
          currentTabId={currentTabId}
          returnFocus={narrow ? menuRef : shareRef}
          outsideIgnoreRef={shareRef}
        />
      ) : null}
      {canDelete ? (
        <ArtifactDeleteWindow
          open={deleteOpen}
          onClose={() => setDeleteOpen(false)}
          artifactId={artifactId}
          returnFocus={menuRef}
        />
      ) : null}
    </header>
  );
}
