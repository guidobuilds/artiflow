import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent as ReactFocusEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { useQueryClient } from "@tanstack/react-query";

import type { ArtifactAccess } from "@artiflow/domain/comment-permissions";
import { renameArtifact, renameNotice, renameState } from "../lib/artifact-api.ts";
import { ShareWindow } from "../share/ShareModal.tsx";
import { ArtifactDeleteWindow } from "@/components/chrome/artifact-delete.tsx";
import { ArtifactPeople } from "@/components/chrome/artifact-people.tsx";
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu.tsx";
import { Icon } from "@/components/ui/icon.tsx";
import { Toolbar, ToolbarButton, ToolbarSeparator } from "@/components/ui/toolbar.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip.tsx";
import { DISMISS_LEVEL } from "@/components/ui/dismiss-stack.ts";
import { floatingSurfaceClass } from "@/components/ui/popover.tsx";
import { useDismissLayer } from "@/components/ui/use-dismiss-layer.ts";
import { queryKeys } from "@/query/keys.ts";
import { filterSlashItems, INSERT_GROUPS, STYLE_ITEMS, type InsertItem, type InsertItemId } from "./doc-controls.ts";
import type { BlockActionKind } from "./doc-actions.ts";
import { TABLE_ACTION_ITEMS, type TableActionId } from "./doc-table-actions.ts";
import { EXPORT_OFFERINGS, exportUrl, type ExportFormat } from "@/lib/viewer-tabs.ts";

const DOC_EXPORT_ICONS: Record<ExportFormat, "markdown" | "doc" | "html" | "text" | "ext"> = {
  markdown: "markdown",
  docx: "doc",
  html: "html",
  text: "text",
  pdf: "ext",
};

const TOUCH_INPUT_QUERY = "(hover: none), (pointer: coarse)";

export const useTouchInput = (): boolean => {
  const [touch, setTouch] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    const coarse = typeof window.matchMedia === "function" ? window.matchMedia(TOUCH_INPUT_QUERY).matches : false;
    const points =
      typeof navigator !== "undefined" && typeof navigator.maxTouchPoints === "number"
        ? navigator.maxTouchPoints > 0
        : false;
    return coarse || points;
  });
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia(TOUCH_INPUT_QUERY);
    const update = (): void => {
      const points =
        typeof navigator !== "undefined" && typeof navigator.maxTouchPoints === "number"
          ? navigator.maxTouchPoints > 0
          : false;
      setTouch(media.matches || points);
    };
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  return touch;
};

export const useNarrowViewport = (query = "(max-width: 900px)"): boolean => {
  const [narrow, setNarrow] = useState<boolean>(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia(query).matches : false,
  );
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia(query);
    const update = (): void => setNarrow(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [query]);
  return narrow;
};

export type DocModeValue = "editing" | "suggesting" | "viewing";

const MODE_ICON: Record<DocModeValue, "pencil" | "suggest" | "eye"> = {
  editing: "pencil",
  suggesting: "suggest",
  viewing: "eye",
};

const MODE_LABEL: Record<DocModeValue, string> = {
  editing: "Editing",
  suggesting: "Suggesting",
  viewing: "Viewing",
};

const MODE_DESCRIPTION: Record<DocModeValue, string> = {
  editing: "Edit document directly",
  suggesting: "Edits become suggestions",
  viewing: "Read or print final document",
};

export type DocModeSelectorProps = {
  mode: DocModeValue;
  compact?: boolean;
  canEdit: boolean;
  canSuggest: boolean;
  localPermissionLost: boolean;
  onEditing: () => void;
  onSuggesting: () => void;
  onViewing: () => void;
  returnFocus?: RefObject<HTMLElement | null>;
};

export function DocModeSelector({
  mode,
  compact = false,
  canEdit,
  canSuggest,
  localPermissionLost,
  onEditing,
  onSuggesting,
  onViewing,
  returnFocus,
}: DocModeSelectorProps) {
  const editingBlocked = !canEdit || localPermissionLost ? "Read-only access" : undefined;
  return (
    <DropdownMenu
      label={`Mode: ${MODE_LABEL[mode]}`}
      size="lg"
      align="end"
      side="bottom"
      sideOffset={4}
      className="w-[288px]"
      returnFocus={returnFocus}
      trigger={
        <button
          type="button"
          className={compact ? "doc-mode-selector is-compact" : "doc-mode-selector"}
          aria-label={`Mode: ${MODE_LABEL[mode]}`}
          aria-haspopup="menu"
          title={`Mode: ${MODE_LABEL[mode]}`}
        >
          <Icon name={MODE_ICON[mode]} className="size-[15px]" />
          {compact ? null : <span>{MODE_LABEL[mode]}</span>}
          <Icon name="chev" className="size-3.5 text-fg-subtle" />
        </button>
      }
    >
      <DropdownMenuRadioGroup value={mode}>
        {canEdit || localPermissionLost ? (
          <DropdownMenuRadioItem
            value="editing"
            icon="pencil"
            description={MODE_DESCRIPTION.editing}
            disabledReason={editingBlocked}
            onSelect={() => {
              if (canEdit && !localPermissionLost) onEditing();
            }}
          >
            Editing
          </DropdownMenuRadioItem>
        ) : null}
        {canSuggest ? (
          <DropdownMenuRadioItem
            value="suggesting"
            icon="suggest"
            description={MODE_DESCRIPTION.suggesting}
            onSelect={onSuggesting}
          >
            Suggesting
          </DropdownMenuRadioItem>
        ) : null}
        <DropdownMenuRadioItem value="viewing" icon="eye" description={MODE_DESCRIPTION.viewing} onSelect={onViewing}>
          Viewing
        </DropdownMenuRadioItem>
      </DropdownMenuRadioGroup>
    </DropdownMenu>
  );
}

const copyPageLink = async (onNotice: (message: string) => void): Promise<void> => {
  if (navigator.clipboard?.writeText === undefined) {
    onNotice("The link could not be copied.");
    return;
  }
  try {
    await navigator.clipboard.writeText(window.location.href);
    onNotice("Link copied.");
  } catch {
    onNotice("The link could not be copied.");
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
  onReconnect?: () => void;
  autoFocusTitle: boolean;
  onNotice: (message: string) => void;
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
  onReconnect,
  autoFocusTitle,
  onNotice,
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
  const didAutoFocus = useRef(false);
  const cancelRename = useRef(false);
  const canRename = role === "owner" && canEdit && !embed && !localPermissionLost;
  const canPublish = canEdit && !embed && onPublish !== undefined && (role === "owner" || role === "editor");
  const canShare = canEdit && !embed && (role === "owner" || role === "editor");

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
    if (!canRename) {
      onNotice("Only the owner can rename this document.");
      return;
    }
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
      const notice = renameNotice(state);
      if (notice !== null) onNotice(notice);
      return;
    }
    setRenaming(true);
    const result = await renameArtifact(artifactId, next);
    setRenaming(false);
    if (!result.ok) {
      setDraftTitle(title);
      onNotice("The name could not be saved. Press Enter to try again.");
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
    } catch {
      onNotice("The PDF could not be created. Retry");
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
            onClick={() => setShareOpen((open) => !open)}
          />
        ) : null}
      </div>
      {!embed && canShare ? (
        <ShareWindow
          open={shareOpen}
          onOpenChange={setShareOpen}
          artifactId={artifactId}
          kind="doc"
          currentTabId={currentTabId}
          returnFocus={shareRef}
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

export type DocInsertMenuProps = {
  disabledReason?: string;
  onInsert: (kind: InsertItemId) => void;
  onInsertImage?: () => void;
  returnFocus?: RefObject<HTMLElement | null>;
  keepFocusOnPointerOpen?: boolean;
};

export function DocInsertMenu({ disabledReason, onInsert, onInsertImage, returnFocus }: DocInsertMenuProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [position, setPosition] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  useDismissLayer(open, () => setOpen(false), DISMISS_LEVEL.popover);
  useEffect(() => {
    if (!open) {
      setQuery("");
      return;
    }
    const trigger = triggerRef.current;
    if (trigger === null) return;
    const rect = trigger.getBoundingClientRect();
    const width = Math.min(470, window.innerWidth - 16);
    const left = Math.max(8, Math.min(rect.left - 180, window.innerWidth - width - 8));
    const top = Math.min(rect.bottom + 6, window.innerHeight - 380);
    setPosition({ top: Math.max(8, top), left });
    window.requestAnimationFrame(() => searchRef.current?.focus({ preventScroll: true }));
  }, [open]);
  const groups = useMemo(
    () =>
      INSERT_GROUPS.map((group) => ({
        ...group,
        items: query.trim() === "" ? group.items : filterSlashItems(query, group.items),
      })).filter((group) => group.items.length > 0),
    [query],
  );
  const pick = (kind: InsertItemId): void => {
    if (disabledReason !== undefined) return;
    setOpen(false);
    if (kind === "image") onInsertImage?.();
    else onInsert(kind);
  };
  if (disabledReason !== undefined) {
    return (
      <Tooltip disableHoverableContent>
        <TooltipTrigger asChild>
          <button
            type="button"
            className="doc-insert-trigger"
            aria-label="Insert"
            aria-disabled="true"
            aria-haspopup="menu"
          >
            <Icon name="plus" className="size-4" />
            <span>Insert</span>
            <Icon name="chev" className="size-3.5" />
          </button>
        </TooltipTrigger>
        <TooltipContent side="top">{[disabledReason, "Insert"].join("\n")}</TooltipContent>
      </Tooltip>
    );
  }
  return (
    <div className="doc-insert-root">
      <button
        ref={triggerRef}
        type="button"
        className="doc-insert-trigger"
        aria-label="Insert"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        <Icon name="plus" className="size-4" />
        <span>Insert</span>
        <Icon name="chev" className="size-3.5 text-fg-subtle" />
      </button>
      {open ? (
        <div
          ref={menuRef}
          role="menu"
          aria-label="Insert block"
          className={`${floatingSurfaceClass} doc-insert-menu fixed z-30 w-[min(470px,calc(100vw-16px))] p-1.5`}
          style={{ top: position.top, left: position.left } as CSSProperties}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            setOpen(false);
            window.requestAnimationFrame(() => {
              if (returnFocus?.current != null) returnFocus.current.focus({ preventScroll: true });
              else triggerRef.current?.focus({ preventScroll: true });
            });
          }}
        >
          <input
            ref={searchRef}
            aria-label="Find a block"
            className="doc-insert-search"
            placeholder="Find a block"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              const first = groups[0]?.items[0];
              if (first !== undefined) pick(first.id);
            }}
          />
          <div className="doc-insert-groups">
            {groups.length === 0 ? (
              <p role="status" className="m-0 px-1 py-2 text-[12.5px] text-fg-subtle">
                No blocks match
              </p>
            ) : (
              groups.map((group) => (
                <section key={group.id} aria-label={group.label} className="grid content-start gap-0.5">
                  <h3 className="doc-insert-group-label">{group.label}</h3>
                  {group.items.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      role="menuitem"
                      title={item.hint}
                      className="doc-insert-item"
                      onClick={() => pick(item.id)}
                    >
                      <Icon name={item.icon} className="size-4 shrink-0 text-fg-muted" />
                      <span className="min-w-0 flex-1 truncate text-left">{item.label}</span>
                    </button>
                  ))}
                </section>
              ))
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}

export type DocActiveTools = {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  highlight: boolean;
  subscript: boolean;
  superscript: boolean;
  code: boolean;
  link: boolean;
  bulletList: boolean;
  orderedList: boolean;
  taskList: boolean;
  codeBlock: boolean;
};

export type DocToolbarProps = {
  activeTools: DocActiveTools | null;
  activeBlockLabel: string;
  disabledReason?: string;
  canUndo: boolean;
  canRedo: boolean;
  linkOpen: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onConvert: (kind: BlockActionKind) => void;
  onCommand: (
    command: "bold" | "italic" | "underline" | "strike" | "highlight" | "subscript" | "superscript" | "code",
  ) => void;
  onLink: () => void;
  onIndent: (direction: -1 | 1) => void;
  onInsert: (kind: InsertItemId) => void;
  activeAlignment?: "left" | "center" | "right" | null;
  alignmentDisabledReason?: string;
  onAlign?: (alignment: "left" | "center" | "right") => void;
  onInsertImage?: () => void;
  tableCellActive?: boolean;
  tableActionDisabled?: (id: TableActionId) => string | undefined;
  onTableAction?: (id: TableActionId) => void;
  tablePanelOpen?: boolean;
  onToggleTableData?: () => void;
  returnFocus?: RefObject<HTMLElement | null>;
  keepFocusOnPointerOpen?: boolean;
};

export function DocToolbar({
  activeTools,
  activeBlockLabel,
  disabledReason,
  canUndo,
  canRedo,
  linkOpen,
  onUndo,
  onRedo,
  onConvert,
  onCommand,
  onLink,
  onIndent,
  onInsert,
  returnFocus,
  keepFocusOnPointerOpen = false,
  activeAlignment = null,
  alignmentDisabledReason,
  onAlign,
  onInsertImage,
  tableCellActive = false,
  tableActionDisabled,
  onTableAction,
  tablePanelOpen = false,
  onToggleTableData,
}: DocToolbarProps) {
  const stop = (event: ReactMouseEvent): void => event.preventDefault();
  const alignIcon =
    activeAlignment === "center" ? "align-center" : activeAlignment === "right" ? "align-right" : "align-left";
  const scrollRef = useRef<HTMLDivElement>(null);
  const [toolbarNav, setToolbarNav] = useState({ left: false, right: false });
  const updateToolbarNav = (): void => {
    const el = scrollRef.current;
    if (el === null) return;
    const left = el.scrollLeft > 1;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setToolbarNav((current) => (current.left === left && current.right === right ? current : { left, right }));
  };
  useEffect(() => {
    updateToolbarNav();
  });
  useEffect(() => {
    const el = scrollRef.current;
    if (el === null) return;
    const onChange = (): void => updateToolbarNav();
    const observer = new ResizeObserver(onChange);
    observer.observe(el);
    const mutations = new MutationObserver(onChange);
    mutations.observe(el, { childList: true, subtree: true, characterData: true, attributes: true });
    el.addEventListener("scroll", onChange, { passive: true });
    window.addEventListener("resize", onChange);
    return () => {
      observer.disconnect();
      mutations.disconnect();
      el.removeEventListener("scroll", onChange);
      window.removeEventListener("resize", onChange);
    };
  }, []);
  const scrollToolbar = (direction: -1 | 1): void => {
    const el = scrollRef.current;
    if (el === null) return;
    const amount = Math.max(120, Math.round(el.clientWidth * 0.6));
    const reduced =
      typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollBy({ left: direction * amount, behavior: reduced ? "auto" : "smooth" });
  };
  const keepToolbarControlVisible = (event: ReactFocusEvent<HTMLDivElement>): void => {
    const target = event.target instanceof HTMLElement ? event.target : null;
    const el = scrollRef.current;
    if (target === null || el === null) return;
    const control = target.getBoundingClientRect();
    const viewport = el.getBoundingClientRect();
    if (control.left < viewport.left) el.scrollLeft -= viewport.left - control.left + 12;
    else if (control.right > viewport.right) el.scrollLeft += control.right - viewport.right + 12;
  };
  return (
    <Toolbar label="Formatting" className="doc-toolbar doc-toolbar-pill" onMouseDown={stop}>
      {toolbarNav.left ? (
        <button
          type="button"
          className="doc-toolbar-nav"
          aria-label="Show earlier formatting"
          onMouseDown={stop}
          onClick={() => scrollToolbar(-1)}
        >
          <Icon name="prev" className="size-4" />
        </button>
      ) : null}
      <div ref={scrollRef} className="doc-toolbar-scroll" onFocus={keepToolbarControlVisible}>
        <ToolbarButton
          label="Undo"
          icon="undo"
          shortcut="⌘Z"
          disabledReason={canUndo ? undefined : (disabledReason ?? "Nothing to undo")}
          onMouseDown={stop}
          onClick={onUndo}
        />
        <ToolbarButton
          label="Redo"
          icon="redo"
          shortcut="⇧⌘Z"
          disabledReason={canRedo ? undefined : (disabledReason ?? "Nothing to redo")}
          onMouseDown={stop}
          onClick={onRedo}
        />
        <ToolbarSeparator />
        <DropdownMenu
          label="Text style"
          className="doc-scroll-menu"
          returnFocus={returnFocus}
          keepFocusOnPointerOpen={keepFocusOnPointerOpen}
          trigger={<ToolbarButton label="Text style" text={activeBlockLabel} chevron disabledReason={disabledReason} />}
        >
          {STYLE_ITEMS.map((item) => (
            <DropdownMenuItem
              key={item.id}
              icon={item.icon}
              onSelect={() => {
                if (disabledReason === undefined) onConvert(item.id);
              }}
            >
              {item.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenu>
        <ToolbarSeparator />
        <ToolbarButton
          label="Bold"
          icon="bold"
          shortcut="⌘B"
          pressed={activeTools?.bold === true}
          disabledReason={disabledReason}
          onMouseDown={stop}
          onClick={() => onCommand("bold")}
        />
        <ToolbarButton
          label="Italic"
          icon="italic"
          shortcut="⌘I"
          pressed={activeTools?.italic === true}
          disabledReason={disabledReason}
          onMouseDown={stop}
          onClick={() => onCommand("italic")}
        />
        <ToolbarButton
          label="Underline"
          icon="underline"
          shortcut="⌘U"
          pressed={activeTools?.underline === true}
          disabledReason={disabledReason}
          onMouseDown={stop}
          onClick={() => onCommand("underline")}
        />
        <DropdownMenu
          label="More text formatting"
          className="doc-scroll-menu"
          returnFocus={returnFocus}
          keepFocusOnPointerOpen={keepFocusOnPointerOpen}
          trigger={<ToolbarButton label="More text formatting" icon="more" chevron disabledReason={disabledReason} />}
        >
          <DropdownMenuItem
            icon="strike"
            shortcut="⌘⇧S"
            disabledReason={disabledReason}
            onSelect={() => onCommand("strike")}
          >
            Strikethrough
          </DropdownMenuItem>
          <DropdownMenuItem
            icon="highlight"
            shortcut="⌘⇧H"
            disabledReason={disabledReason}
            onSelect={() => onCommand("highlight")}
          >
            Highlight
          </DropdownMenuItem>
          <DropdownMenuItem
            icon="subscript"
            shortcut="⌘⌥S"
            disabledReason={disabledReason}
            onSelect={() => onCommand("subscript")}
          >
            Subscript
          </DropdownMenuItem>
          <DropdownMenuItem
            icon="superscript"
            shortcut="⌘⌥X"
            disabledReason={disabledReason}
            onSelect={() => onCommand("superscript")}
          >
            Superscript
          </DropdownMenuItem>
          <DropdownMenuItem
            icon="code"
            shortcut="⌘E"
            disabledReason={disabledReason}
            onSelect={() => onCommand("code")}
          >
            Inline code
          </DropdownMenuItem>
        </DropdownMenu>
        <ToolbarButton
          label="Link"
          icon="link"
          shortcut="⌘K"
          pressed={linkOpen || activeTools?.link === true}
          disabledReason={disabledReason}
          onMouseDown={stop}
          onClick={onLink}
        />
        <ToolbarSeparator />
        <DropdownMenu
          label="Alignment"
          className="doc-scroll-menu"
          returnFocus={returnFocus}
          keepFocusOnPointerOpen={keepFocusOnPointerOpen}
          trigger={
            <ToolbarButton
              label="Alignment"
              icon={alignIcon}
              chevron
              disabledReason={alignmentDisabledReason ?? disabledReason}
            />
          }
        >
          {(
            [
              { id: "left", label: "Align left", icon: "align-left" },
              { id: "center", label: "Align center", icon: "align-center" },
              { id: "right", label: "Align right", icon: "align-right" },
            ] as const
          ).map((item) => (
            <DropdownMenuItem
              key={item.id}
              icon={item.icon}
              disabledReason={alignmentDisabledReason ?? disabledReason}
              onSelect={() => onAlign?.(item.id)}
            >
              {item.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenu>
        <DropdownMenu
          label="Lists and indentation"
          className="doc-scroll-menu"
          returnFocus={returnFocus}
          keepFocusOnPointerOpen={keepFocusOnPointerOpen}
          trigger={
            <ToolbarButton
              label="Lists and indentation"
              icon={activeTools?.taskList ? "check" : activeTools?.orderedList ? "numbers" : "list"}
              chevron
              disabledReason={disabledReason}
            />
          }
        >
          <DropdownMenuItem icon="list" disabledReason={disabledReason} onSelect={() => onConvert("bulletList")}>
            Bullet list
          </DropdownMenuItem>
          <DropdownMenuItem icon="numbers" disabledReason={disabledReason} onSelect={() => onConvert("orderedList")}>
            Numbered list
          </DropdownMenuItem>
          <DropdownMenuItem icon="check" disabledReason={disabledReason} onSelect={() => onConvert("taskList")}>
            Task list
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem icon="right" disabledReason={disabledReason} onSelect={() => onIndent(1)}>
            Indent
          </DropdownMenuItem>
          <DropdownMenuItem icon="left" disabledReason={disabledReason} onSelect={() => onIndent(-1)}>
            Outdent
          </DropdownMenuItem>
        </DropdownMenu>
        {tableCellActive ? (
          <>
            <DropdownMenu
              label="Table"
              className="doc-scroll-menu"
              returnFocus={returnFocus}
              keepFocusOnPointerOpen={keepFocusOnPointerOpen}
              trigger={<ToolbarButton label="Table" icon="grid" chevron disabledReason={disabledReason} />}
            >
              {TABLE_ACTION_ITEMS.map((item) => (
                <DropdownMenuItem
                  key={item.id}
                  disabledReason={disabledReason ?? tableActionDisabled?.(item.id)}
                  onSelect={() => {
                    if (disabledReason !== undefined) return;
                    onTableAction?.(item.id);
                  }}
                >
                  {item.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenu>
            <ToolbarButton
              label="Table data"
              icon="sliders"
              pressed={tablePanelOpen}
              disabledReason={disabledReason}
              onMouseDown={stop}
              onClick={onToggleTableData}
            />
          </>
        ) : null}
        <div className="doc-toolbar-insert">
          <ToolbarButton
            label="Image"
            icon="image"
            disabledReason={disabledReason}
            onMouseDown={stop}
            onClick={() => onInsertImage?.()}
          />
          <DocInsertMenu
            disabledReason={disabledReason}
            onInsert={onInsert}
            onInsertImage={onInsertImage}
            returnFocus={returnFocus}
          />
        </div>
      </div>
      {toolbarNav.right ? (
        <button
          type="button"
          className="doc-toolbar-nav"
          aria-label="Show more formatting"
          onMouseDown={stop}
          onClick={() => scrollToolbar(1)}
        >
          <Icon name="right" className="size-4" />
        </button>
      ) : null}
    </Toolbar>
  );
}

export type DocSelectionBarProps = {
  selectedCount: number;
  canEdit: boolean;
  allProtected: boolean;
  onMove: (direction: -1 | 1) => void;
  onDuplicate: () => void;
  onBold: () => void;
  onClearFormat: () => void;
  onConvert: (kind: BlockActionKind) => void;
  onToggleProtection: () => void;
  onCopy: () => void;
  onDelete: () => void;
  onClear: () => void;
  returnFocus?: RefObject<HTMLElement | null>;
};

export function DocSelectionBar({
  selectedCount,
  canEdit,
  allProtected,
  onMove,
  onDuplicate,
  onBold,
  onClearFormat,
  onConvert,
  onToggleProtection,
  onCopy,
  onDelete,
  onClear,
  returnFocus,
}: DocSelectionBarProps) {
  return (
    <div
      role="region"
      aria-label="Selected blocks"
      className="doc-selection-bar flex flex-wrap items-center gap-2 border-b border-line-strong bg-surface px-3 py-2"
    >
      <span className="text-[12px] font-medium text-fg-muted">
        {selectedCount} {selectedCount === 1 ? "block selected" : "blocks selected"}
      </span>
      <button type="button" className="doc-secondary-button" onClick={() => onMove(-1)}>
        Move up
      </button>
      <button type="button" className="doc-secondary-button" onClick={() => onMove(1)}>
        Move down
      </button>
      <button type="button" className="doc-secondary-button" onClick={onDuplicate}>
        Duplicate
      </button>
      <button type="button" className="doc-secondary-button" onClick={onBold}>
        Bold blocks
      </button>
      <button type="button" className="doc-secondary-button" onClick={onClearFormat}>
        Clear formatting
      </button>
      <DropdownMenu
        label="Convert blocks"
        className="doc-scroll-menu"
        returnFocus={returnFocus}
        trigger={
          <button type="button" className="doc-secondary-button">
            Convert blocks
          </button>
        }
      >
        {STYLE_ITEMS.map((item) => (
          <DropdownMenuItem key={item.id} icon={item.icon} onSelect={() => onConvert(item.id)}>
            {item.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenu>
      <button type="button" className="doc-secondary-button" disabled={!canEdit} onClick={onToggleProtection}>
        {allProtected ? "Unprotect" : "Protect from MCP edits"}
      </button>
      <button type="button" className="doc-secondary-button" onClick={onCopy}>
        Copy text
      </button>
      <button type="button" className="doc-secondary-button" onClick={onDelete} aria-label="Delete selected blocks">
        Delete blocks
      </button>
      <button type="button" className="doc-secondary-button" onClick={onClear}>
        Clear selection
      </button>
    </div>
  );
}

export type DocSlashMenuProps = {
  items: readonly InsertItem[];
  activeIndex: number;
  top: number;
  left: number;
  onSelect: (id: InsertItemId) => void;
  onHover: (index: number) => void;
};

export function DocSlashMenu({ items, activeIndex, top, left, onSelect, onHover }: DocSlashMenuProps) {
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  useEffect(() => {
    itemRefs.current[activeIndex]?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, items]);
  return (
    <div
      data-doc-slash-menu=""
      role="menu"
      aria-label="Insert block"
      className="doc-slash-menu"
      style={{ top, left } as CSSProperties}
    >
      <p className="doc-slash-title">Insert</p>
      {items.length === 0 ? (
        <p className="doc-slash-empty" role="status">
          No blocks match
        </p>
      ) : (
        items.map((item, index) => (
          <button
            key={item.id}
            ref={(node) => {
              itemRefs.current[index] = node;
            }}
            type="button"
            role="menuitem"
            aria-selected={index === activeIndex}
            className={`doc-slash-item ${index === activeIndex ? "is-active" : ""}`}
            onMouseEnter={() => onHover(index)}
            onClick={() => onSelect(item.id)}
          >
            <Icon name={item.icon} className="size-4" />
            <span>{item.label}</span>
          </button>
        ))
      )}
    </div>
  );
}

export type DocMentionMenuProps = {
  people: readonly { id: string; name: string }[];
  activeIndex: number;
  top: number;
  left: number;
  query: string;
  onSelect: (person: { id: string; name: string }) => void;
  onHover: (index: number) => void;
};

export function DocMentionMenu({ people, activeIndex, top, left, query, onSelect, onHover }: DocMentionMenuProps) {
  return (
    <div
      data-doc-mention-menu=""
      role="menu"
      aria-label="Mention people"
      className="doc-slash-menu"
      style={{ top, left } as CSSProperties}
    >
      <p className="doc-slash-title">Mention {query === "" ? "someone" : `“${query}”`}</p>
      {people.length === 0 ? (
        <p className="doc-slash-empty" role="status">
          No people match
        </p>
      ) : (
        people.map((person, index) => (
          <button
            key={person.id}
            type="button"
            role="menuitem"
            aria-selected={index === activeIndex}
            className={`doc-slash-item ${index === activeIndex ? "is-active" : ""}`}
            onMouseEnter={() => onHover(index)}
            onClick={() => onSelect(person)}
          >
            <Icon name="at" className="size-4" />
            <span>{person.name}</span>
          </button>
        ))
      )}
    </div>
  );
}

export type DocInsertTableDialogProps = {
  onInsert: (rows: number, columns: number) => void;
  onCancel: () => void;
};

export function DocInsertTableDialog({ onInsert, onCancel }: DocInsertTableDialogProps) {
  const [rows, setRowsValue] = useState("2");
  const [columns, setColumnsValue] = useState("2");
  const [hovered, setHovered] = useState<{ rows: number; columns: number } | null>(null);
  const parsedRows = Number.parseInt(rows, 10);
  const parsedColumns = Number.parseInt(columns, 10);
  const previewRows = hovered?.rows ?? (Number.isFinite(parsedRows) && parsedRows > 0 ? parsedRows : 0);
  const previewColumns = hovered?.columns ?? (Number.isFinite(parsedColumns) && parsedColumns > 0 ? parsedColumns : 0);
  const submit = (): void => {
    const nextRows = Number.parseInt(rows, 10);
    const nextColumns = Number.parseInt(columns, 10);
    if (!Number.isFinite(nextRows) || !Number.isFinite(nextColumns) || nextRows < 1 || nextColumns < 1) return;
    onInsert(nextRows, nextColumns);
  };
  const pick = (nextRows: number, nextColumns: number): void => {
    setRowsValue(String(nextRows));
    setColumnsValue(String(nextColumns));
    setHovered(null);
  };
  return (
    <div className="doc-table-dialog-backdrop">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Insert table"
        className="doc-table-dialog"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onCancel();
          }
        }}
      >
        <p className="doc-table-dialog-title">Insert table</p>
        <div role="group" aria-label="Table size grid" className="doc-table-grid" onMouseLeave={() => setHovered(null)}>
          {Array.from({ length: 6 }, (_, rowIndex) => rowIndex + 1).map((rowNumber) => (
            <div key={rowNumber} className="doc-table-grid-row" role="presentation">
              {Array.from({ length: 8 }, (_, columnIndex) => columnIndex + 1).map((columnNumber) => {
                const active =
                  previewRows >= rowNumber && previewColumns >= columnNumber && previewRows > 0 && previewColumns > 0;
                return (
                  <button
                    key={columnNumber}
                    type="button"
                    className={`doc-table-grid-cell${active ? " is-active" : ""}`}
                    aria-label={`${rowNumber} rows, ${columnNumber} columns`}
                    onMouseEnter={() => setHovered({ rows: rowNumber, columns: columnNumber })}
                    onFocus={() => setHovered({ rows: rowNumber, columns: columnNumber })}
                    onClick={() => pick(rowNumber, columnNumber)}
                  />
                );
              })}
            </div>
          ))}
        </div>
        <p className="doc-table-grid-status" role="status">
          {previewRows > 0 && previewColumns > 0
            ? `${previewRows} row${previewRows === 1 ? "" : "s"}, ${previewColumns} column${previewColumns === 1 ? "" : "s"}`
            : "Pick rows and columns"}
        </p>
        <label className="doc-table-dialog-field" htmlFor="doc-table-rows">
          <span>Rows</span>
          <input
            id="doc-table-rows"
            aria-label="Rows"
            type="number"
            min={1}
            max={200}
            value={rows}
            autoFocus
            onChange={(event) => setRowsValue(event.target.value)}
          />
        </label>
        <label className="doc-table-dialog-field" htmlFor="doc-table-columns">
          <span>Columns</span>
          <input
            id="doc-table-columns"
            aria-label="Columns"
            type="number"
            min={1}
            max={50}
            value={columns}
            onChange={(event) => setColumnsValue(event.target.value)}
          />
        </label>
        <div className="doc-table-dialog-actions">
          <button type="button" className="doc-secondary-button" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="doc-primary-button" onClick={submit}>
            Insert table
          </button>
        </div>
      </div>
    </div>
  );
}

export type DocInsertImageDialogProps = {
  onInsert: (file: File, alt: string) => Promise<string | null>;
  onCancel: () => void;
};

export function DocInsertImageDialog({ onInsert, onCancel }: DocInsertImageDialogProps) {
  const [file, setFile] = useState<File | null>(null);
  const [alt, setAlt] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (): Promise<void> => {
    if (file === null || busy) return;
    setBusy(true);
    setError(null);
    const failure = await onInsert(file, alt.trim());
    if (failure !== null) {
      setError(failure);
      setBusy(false);
    }
  };
  return (
    <div className="doc-table-dialog-backdrop">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Insert image"
        className="doc-table-dialog doc-image-dialog"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onCancel();
          }
        }}
      >
        <p className="doc-table-dialog-title">Insert image</p>
        <label className="doc-table-dialog-field" htmlFor="doc-image-file">
          <span>Image file</span>
          <input
            id="doc-image-file"
            aria-label="Image file"
            type="file"
            accept="image/png,image/jpeg,image/gif,image/webp"
            autoFocus
            onChange={(event) => {
              setFile(event.target.files?.[0] ?? null);
              setError(null);
            }}
          />
        </label>
        <label className="doc-table-dialog-field" htmlFor="doc-image-alt">
          <span>Alt text</span>
          <input
            id="doc-image-alt"
            aria-label="Alt text"
            type="text"
            value={alt}
            onChange={(event) => setAlt(event.target.value)}
          />
        </label>
        {error === null ? null : (
          <p role="alert" className="text-[12px] text-danger-text">
            {error}
          </p>
        )}
        <div className="doc-table-dialog-actions">
          <button type="button" className="doc-secondary-button" onClick={onCancel}>
            Cancel
          </button>
          <button
            type="button"
            className="doc-primary-button"
            disabled={file === null || busy}
            onClick={() => void submit()}
          >
            {busy ? "Uploading…" : "Insert image"}
          </button>
        </div>
      </div>
    </div>
  );
}

export type DocTableMenuProps = {
  x: number;
  y: number;
  disabledReasons?: Partial<Record<TableActionId, string>>;
  onAction: (id: TableActionId) => void;
  onClose: () => void;
};

export function DocTableMenu({ x, y, disabledReasons, onAction, onClose }: DocTableMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  useEffect(() => {
    itemRefs.current[0]?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    const onPointerDown = (event: PointerEvent): void => {
      if (!(event.target instanceof Node)) return;
      if (menuRef.current?.contains(event.target) === true) return;
      onClose();
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => window.removeEventListener("pointerdown", onPointerDown, true);
  }, [onClose]);
  const focusItem = (index: number): void => {
    const items = itemRefs.current.filter((item): item is HTMLButtonElement => item !== null);
    if (items.length === 0) return;
    const next = ((index % items.length) + items.length) % items.length;
    items[next]?.focus({ preventScroll: true });
  };
  const renderedX = typeof window === "undefined" ? x : Math.max(8, Math.min(x, window.innerWidth - 232));
  const renderedY = typeof window === "undefined" ? y : Math.max(8, Math.min(y, window.innerHeight - 420));
  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label="Table actions"
      className="doc-table-menu"
      style={{ top: renderedY, left: renderedX } as CSSProperties}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose();
          return;
        }
        const current = itemRefs.current.findIndex((item) => item === document.activeElement);
        if (event.key === "ArrowDown") {
          event.preventDefault();
          focusItem(current + 1);
        } else if (event.key === "ArrowUp") {
          event.preventDefault();
          focusItem(current - 1);
        } else if (event.key === "Home") {
          event.preventDefault();
          focusItem(0);
        } else if (event.key === "End") {
          event.preventDefault();
          focusItem(TABLE_ACTION_ITEMS.length - 1);
        }
      }}
    >
      {TABLE_ACTION_ITEMS.map((item, index) => {
        const disabledReason = disabledReasons?.[item.id];
        return (
          <button
            key={item.id}
            ref={(node) => {
              itemRefs.current[index] = node;
            }}
            type="button"
            role="menuitem"
            aria-disabled={disabledReason === undefined ? undefined : true}
            className={`doc-table-menu-item ${disabledReason === undefined ? "" : "is-disabled"}`}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              if (disabledReason !== undefined) return;
              onAction(item.id);
              onClose();
            }}
          >
            <span>{item.label}</span>
          </button>
        );
      })}
    </div>
  );
}

export { DropdownMenu, DropdownMenuItem, DropdownMenuSeparator };
