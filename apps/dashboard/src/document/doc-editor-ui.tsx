import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { useQueryClient } from "@tanstack/react-query";

import type { ArtifactAccess } from "@artiflow/domain/comment-permissions";
import { renameArtifact, renameNotice, renameState } from "../artifact-api.ts";
import { ShareWindow } from "../ShareModal.tsx";
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu.tsx";
import { Icon } from "@/components/ui/icon.tsx";
import { Toolbar, ToolbarButton, ToolbarSeparator } from "@/components/ui/toolbar.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip.tsx";
import { queryKeys } from "@/query/keys.ts";
import { INSERT_ITEMS, STYLE_ITEMS, type InsertItem, type InsertItemId } from "./doc-controls.ts";
import type { BlockActionKind } from "./doc-actions.ts";
import { TABLE_ACTION_ITEMS, type TableActionId } from "./doc-table-actions.ts";
import { EXPORT_OFFERINGS, exportUrl, type ExportFormat } from "@/viewer-tabs.ts";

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

export type DocHeaderProps = {
  artifactId: string;
  title: string;
  revisionNumber: number;
  embed: boolean;
  role: ArtifactAccess;
  canEdit: boolean;
  reading: boolean;
  suggesting: boolean;
  canSuggest: boolean;
  localPermissionLost: boolean;
  connectionLabel: string;
  saveLabel: string;
  statusTone: "ok" | "bad" | "warn";
  announcement?: string;
  onReconnect?: () => void;
  onEditing: () => void;
  onSuggesting: () => void;
  onViewing: () => void;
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
};

export function DocHeader({
  artifactId,
  title,
  revisionNumber,
  embed,
  role,
  canEdit,
  reading,
  suggesting,
  canSuggest,
  localPermissionLost,
  connectionLabel,
  saveLabel,
  statusTone,
  announcement,
  onReconnect,
  onEditing,
  onSuggesting,
  onViewing,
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
}: DocHeaderProps) {
  const queryClient = useQueryClient();
  const narrow = useNarrowViewport();
  const [draft, setDraftTitle] = useState(title);
  const [renaming, setRenaming] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const shareRef = useRef<HTMLButtonElement>(null);
  const didAutoFocus = useRef(false);
  const cancelRename = useRef(false);
  const canRename = role === "owner" && canEdit && !embed && !localPermissionLost;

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
  }, [autoFocusTitle, canEdit, embed, draft]);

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
      onNotice(result.error);
      return;
    }
    setDraftTitle(result.value.title);
    onTitleRenamed?.(result.value.title);
    void queryClient.invalidateQueries({ queryKey: queryKeys.artifact.detail(artifactId) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.library.all });
  };

  const titleControl =
    canEdit && !embed ? (
      <input
        ref={titleInputRef}
        aria-label="Document title"
        className="doc-title-input"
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
    ) : (
      <span className="min-w-0 truncate">{title}</span>
    );

  const desktopModeControl = (
    <div
      className="doc-mode-desktop flex items-center rounded-[9px] border border-line bg-surface p-0.5"
      role="group"
      aria-label="Editor mode"
    >
      <button
        type="button"
        aria-label="Editing"
        aria-pressed={!reading && !suggesting && canEdit && !localPermissionLost}
        aria-disabled={!canEdit || localPermissionLost ? true : undefined}
        className={`doc-mode-button ${!reading && !suggesting && canEdit && !localPermissionLost ? "is-active" : ""}`}
        onClick={() => {
          if (canEdit && !localPermissionLost) onEditing();
        }}
      >
        Editing
      </button>
      {canSuggest ? (
        <button
          type="button"
          aria-label="Suggesting"
          aria-pressed={!reading && suggesting}
          className={`doc-mode-button ${!reading && suggesting ? "is-active" : ""}`}
          onClick={onSuggesting}
        >
          Suggesting
        </button>
      ) : null}
      <button
        type="button"
        aria-label="Viewing"
        aria-pressed={reading || (!canEdit && !suggesting) || localPermissionLost}
        className={`doc-mode-button ${reading || (!canEdit && !suggesting) || localPermissionLost ? "is-active" : ""}`}
        onClick={onViewing}
      >
        Viewing
      </button>
    </div>
  );

  const exportSubmenu = (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger icon="down">Export</DropdownMenuSubTrigger>
      <DropdownMenuSubContent label="Export">
        {EXPORT_OFFERINGS.map((offering) => (
          <DropdownMenuItem
            key={offering.format}
            icon={DOC_EXPORT_ICONS[offering.format]}
            onSelect={() => window.location.assign(exportUrl(artifactId, offering.format, currentTabId ?? undefined))}
          >
            {offering.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );

  if (embed) {
    return (
      <header className="doc-shell-header flex h-[52px] shrink-0 items-center gap-2 border-b border-line bg-bg px-3">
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

  return (
    <header className="doc-shell-header flex h-[52px] shrink-0 items-center gap-2 border-b border-line bg-bg px-3">
      {embed ? null : (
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
      )}
      <h1 id="doc-title" className="m-0 flex min-w-0 flex-1 items-center text-[14px] font-medium text-fg">
        {titleControl}
      </h1>
      {!embed && !narrow ? (
        <DropdownMenu
          label={`Menu: ${title}`}
          trigger={<ToolbarButton label={`Menu: ${title}`} icon="more" size="sm" />}
          align="start"
          className="w-[244px]"
        >
          {exportSubmenu}
        </DropdownMenu>
      ) : null}
      {narrow ? null : <span className="doc-role-badge">{role}</span>}
      <div className="doc-header-actions ml-auto flex min-w-0 shrink-0 items-center gap-2">
        <div className="doc-status-group" aria-label="Sync status">
          <span
            data-testid="doc-connection"
            data-state={connectionLabel}
            aria-label={connectionLabel}
            className={`doc-status doc-status-${statusTone}`}
          >
            <span aria-hidden="true" className="doc-status-dot" />
            <span className="doc-status-label">{connectionLabel}</span>
          </span>
          <span
            data-testid="doc-save"
            data-state={saveLabel}
            aria-label={saveLabel}
            className={`doc-status ${saveLabel === "Saved" ? "doc-status-ok" : saveLabel === "Conflict" || saveLabel === "Error" ? "doc-status-bad" : "doc-status-warn"}`}
          >
            <span aria-hidden="true" className="doc-status-dot doc-status-dot-save" />
            <span className="doc-status-label">{saveLabel}</span>
          </span>
          <span role="status" aria-live="polite" data-testid="doc-announcer" className="sr-only">
            {announcement ?? ""}
          </span>
        </div>
        {!narrow && connectionLabel === "Offline" && onReconnect !== undefined ? (
          <button type="button" className="doc-secondary-button" onClick={onReconnect}>
            Reconnect
          </button>
        ) : null}
        {!embed && canEdit && onPublish !== undefined ? (
          <ToolbarButton
            label="Publish"
            icon="cloud"
            size="sm"
            disabledReason={publishing ? "Publishing…" : localPermissionLost ? "Read-only access" : undefined}
            onClick={onPublish}
          />
        ) : null}
        {!narrow && !embed && onToggleHistory !== undefined ? (
          <ToolbarButton label="History" icon="history" size="sm" pressed={historyOpen} onClick={onToggleHistory} />
        ) : null}
        {!narrow && !embed && canEdit ? (
          <ToolbarButton
            ref={shareRef}
            label="Share"
            icon="users"
            size="sm"
            pressed={shareOpen}
            aria-haspopup="dialog"
            aria-expanded={shareOpen}
            onClick={() => setShareOpen((open) => !open)}
          />
        ) : null}
        {commentsControl ?? null}
        {narrow ? (
          <DropdownMenu
            label="Document menu"
            align="end"
            trigger={<ToolbarButton label="Document menu" icon="more" size="sm" />}
          >
            {compactMenu}
            {compactMenu === undefined ? null : <DropdownMenuSeparator />}
            {!embed ? exportSubmenu : null}
            {connectionLabel === "Offline" && onReconnect !== undefined ? (
              <DropdownMenuItem icon="refresh" onSelect={onReconnect}>
                Reconnect
              </DropdownMenuItem>
            ) : null}
            {!embed && onToggleHistory !== undefined ? (
              <DropdownMenuItem icon="history" onSelect={onToggleHistory}>
                History
              </DropdownMenuItem>
            ) : null}
            {!embed && canEdit ? (
              <DropdownMenuItem icon="users" onSelect={() => setShareOpen(true)}>
                Share
              </DropdownMenuItem>
            ) : null}
            {!embed && onToggleHistory !== undefined ? <DropdownMenuSeparator /> : null}
            <DropdownMenuItem
              icon="pencil"
              disabledReason={!canEdit || localPermissionLost ? "Read-only access" : undefined}
              onSelect={onEditing}
            >
              Editing
            </DropdownMenuItem>
            {canSuggest ? (
              <DropdownMenuItem icon="chat" onSelect={onSuggesting}>
                Suggesting
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem icon="eye" onSelect={onViewing}>
              Viewing
            </DropdownMenuItem>
          </DropdownMenu>
        ) : (
          desktopModeControl
        )}
      </div>
      {!embed && canEdit ? (
        <ShareWindow
          open={shareOpen}
          onOpenChange={setShareOpen}
          artifactId={artifactId}
          kind="doc"
          currentTabId={currentTabId}
          returnFocus={shareRef}
        />
      ) : null}
    </header>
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
  return (
    <Toolbar label="Formatting" className="doc-toolbar" onMouseDown={stop}>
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
      <ToolbarButton
        label="Strikethrough"
        icon="strike"
        shortcut="⌘⇧S"
        pressed={activeTools?.strike === true}
        disabledReason={disabledReason}
        onMouseDown={stop}
        onClick={() => onCommand("strike")}
      />
      <ToolbarButton
        label="Highlight"
        icon="highlight"
        pressed={activeTools?.highlight === true}
        disabledReason={disabledReason}
        onMouseDown={stop}
        onClick={() => onCommand("highlight")}
      />
      <ToolbarButton
        label="Subscript"
        icon="subscript"
        pressed={activeTools?.subscript === true}
        disabledReason={disabledReason}
        onMouseDown={stop}
        onClick={() => onCommand("subscript")}
      />
      <ToolbarButton
        label="Superscript"
        icon="superscript"
        pressed={activeTools?.superscript === true}
        disabledReason={disabledReason}
        onMouseDown={stop}
        onClick={() => onCommand("superscript")}
      />
      <ToolbarButton
        label="Inline code"
        icon="code"
        shortcut="⌘E"
        pressed={activeTools?.code === true}
        disabledReason={disabledReason}
        onMouseDown={stop}
        onClick={() => onCommand("code")}
      />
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
      <ToolbarButton
        label="Align left"
        icon="align-left"
        pressed={activeAlignment === "left"}
        disabledReason={alignmentDisabledReason ?? disabledReason}
        onMouseDown={stop}
        onClick={() => onAlign?.("left")}
      />
      <ToolbarButton
        label="Align center"
        icon="align-center"
        pressed={activeAlignment === "center"}
        disabledReason={alignmentDisabledReason ?? disabledReason}
        onMouseDown={stop}
        onClick={() => onAlign?.("center")}
      />
      <ToolbarButton
        label="Align right"
        icon="align-right"
        pressed={activeAlignment === "right"}
        disabledReason={alignmentDisabledReason ?? disabledReason}
        onMouseDown={stop}
        onClick={() => onAlign?.("right")}
      />
      <ToolbarSeparator />
      <ToolbarButton
        label="Bullet list"
        icon="list"
        pressed={activeTools?.bulletList === true}
        disabledReason={disabledReason}
        onMouseDown={stop}
        onClick={() => onConvert("bulletList")}
      />
      <ToolbarButton
        label="Numbered list"
        icon="numbers"
        pressed={activeTools?.orderedList === true}
        disabledReason={disabledReason}
        onMouseDown={stop}
        onClick={() => onConvert("orderedList")}
      />
      <ToolbarButton
        label="Task list"
        icon="check"
        pressed={activeTools?.taskList === true}
        disabledReason={disabledReason}
        onMouseDown={stop}
        onClick={() => onConvert("taskList")}
      />
      <ToolbarButton
        label="Indent list item"
        icon="right"
        disabledReason={disabledReason}
        onMouseDown={stop}
        onClick={() => onIndent(1)}
      />
      <ToolbarButton
        label="Outdent list item"
        icon="left"
        disabledReason={disabledReason}
        onMouseDown={stop}
        onClick={() => onIndent(-1)}
      />
      <ToolbarSeparator />
      {tableCellActive ? (
        <>
          <DropdownMenu
            label="Table actions"
            className="doc-scroll-menu"
            returnFocus={returnFocus}
            keepFocusOnPointerOpen={keepFocusOnPointerOpen}
            trigger={<ToolbarButton label="Table actions" icon="grid" chevron disabledReason={disabledReason} />}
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
            icon="list"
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
        <DropdownMenu
          label="Insert block"
          className="doc-scroll-menu"
          returnFocus={returnFocus}
          keepFocusOnPointerOpen={keepFocusOnPointerOpen}
          trigger={
            <ToolbarButton label="Insert" icon="plus" shortcut="/" chevron showLabel disabledReason={disabledReason} />
          }
        >
          {INSERT_ITEMS.map((item) => (
            <DropdownMenuItem
              key={item.id}
              icon={item.icon}
              onSelect={() => {
                if (disabledReason !== undefined) return;
                onInsert(item.id);
              }}
            >
              {item.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenu>
      </div>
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
      aria-label="Block selection actions"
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
        {allProtected ? "Unprotect from MCP edits" : "Protect from MCP edits"}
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
  const submit = (): void => {
    const nextRows = Number.parseInt(rows, 10);
    const nextColumns = Number.parseInt(columns, 10);
    if (!Number.isFinite(nextRows) || !Number.isFinite(nextColumns) || nextRows < 1 || nextColumns < 1) return;
    onInsert(nextRows, nextColumns);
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
