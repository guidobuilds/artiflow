import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";

import type { ArtifactKind } from "@artiflow/contracts/artifacts";
import type { ArtifactControls } from "@artiflow/domain/artifact-controls";

import { readerStatus, type ArtifactStatus, type ArtifactStatusAction } from "@/lib/artifact-status.ts";
import { artifactShortcuts } from "@/lib/artifact-shortcuts.ts";
import { ArtifactRenameDialog } from "@/components/chrome/artifact-rename-dialog.tsx";
import { ArtifactDeleteWindow } from "@/components/chrome/artifact-delete.tsx";
import { ARTIFACT_BAR_HEADER, ARTIFACT_BAR_LEFT, ARTIFACT_BAR_RIGHT } from "@/components/chrome/artifact-frame.tsx";
import { ArtifactMenu, blockedReasonOf } from "@/components/chrome/artifact-menu.tsx";
import { ArtifactPeople, type ArtifactPerson } from "@/components/chrome/artifact-people.tsx";
import { ArtifactShortcutsWindow } from "@/components/chrome/artifact-shortcuts-window.tsx";
import { ArtifactStatusButton } from "@/components/chrome/artifact-status-button.tsx";
import { DropdownMenu } from "@/components/ui/dropdown-menu.tsx";
import { Icon, type IconName } from "@/components/ui/icon.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip.tsx";
import { ToolbarButton, toolbarButtonClass } from "@/components/ui/toolbar.tsx";
import { useToast } from "@/components/ui/toast.tsx";
import { queryKeys } from "@/query/keys.ts";
import { SHARE_PREVIEW_SELECTOR } from "@/share/share-preview.tsx";
import type { ShareGuard } from "@/share/share-state.ts";
import { ShareWindow } from "@/share/share-window.tsx";
import { exportUrl, type ExportFormat } from "@/lib/viewer-tabs.ts";

import { cn } from "@/lib/utils.ts";

const KIND_ICON: Record<ArtifactKind, IconName> = {
  doc: "markdown",
  canvas: "frame",
  html: "html",
  deck: "slides",
  unknown: "doc",
};

const KIND_PLAY: Record<ArtifactKind, { label: string; icon: IconName }> = {
  doc: { label: "Read full screen", icon: "max" },
  canvas: { label: "Play", icon: "play" },
  html: { label: "Play", icon: "play" },
  deck: { label: "Play", icon: "play" },
  unknown: { label: "Play", icon: "play" },
};

type OpenWindow = "menu" | "status" | "shortcuts" | "delete" | "share" | null;

export type ArtifactTopBarProps = {
  artifactId: string;
  kind: ArtifactKind;
  title: string;
  titleId: string;
  controls: ArtifactControls;
  canDelete: boolean;
  status: ArtifactStatus;
  statusActions?: Partial<Record<ArtifactStatusAction, () => void>>;
  version: {
    number: number | null;
    old: boolean;
    open: boolean;
    onToggle: () => void;
    onReturn: () => void;
  };
  people?: readonly ArtifactPerson[];
  comments?: { open: boolean; count: number; controls: string; onToggle: () => void };
  onPlay?: () => void;
  playing?: boolean;
  onExit?: () => void;
  onOverlayChange?: (open: boolean) => void;
  dismissRequest?: number;
  statusContent?: ReactNode;
  onReload: () => void;
  onRenamed: (title: string) => void;
  exportTab?: string;
  extraMenu?: ReactNode;
  extraActions?: ReactNode;
  shortcutsOpen?: boolean;
  onShortcutsOpenChange?: (open: boolean) => void;
  embed?: boolean;
};

function TopBarWordmark() {
  return (
    <span className="flex shrink-0 items-center px-2 text-[16px] leading-none font-semibold tracking-[-.03em] text-fg">
      artiflow
      <span aria-hidden="true" className="ml-0.5 inline-block size-1.5 rounded-full bg-accent" />
    </span>
  );
}

function TopBarOpenInArtiflow({ artifactId }: { artifactId: string }) {
  return (
    <Tooltip disableHoverableContent>
      <TooltipTrigger asChild>
        <a
          href={`/artifact/${encodeURIComponent(artifactId)}`}
          aria-label="Open in Artiflow"
          className={toolbarButtonClass("md")}
        >
          <Icon name="ext" className="size-[18px]" />
        </a>
      </TooltipTrigger>
      <TooltipContent side="bottom" align="end">
        Open in Artiflow
      </TooltipContent>
    </Tooltip>
  );
}

function TopBarBack({ disabledReason }: { disabledReason?: string }) {
  const blocked = disabledReason !== undefined;
  return (
    <Tooltip disableHoverableContent>
      <TooltipTrigger asChild>
        {blocked ? (
          <button type="button" aria-label="Back to library" aria-disabled="true" className={toolbarButtonClass("md")}>
            <Icon name="left" className="size-[18px]" />
          </button>
        ) : (
          <a href="/library" aria-label="Back to library" className={toolbarButtonClass("md")}>
            <Icon name="left" className="size-[18px]" />
          </a>
        )}
      </TooltipTrigger>
      <TooltipContent side="bottom" align="start">
        {blocked ? `Back to library\n${disabledReason}` : "Back to library"}
      </TooltipContent>
    </Tooltip>
  );
}

export function ArtifactTopBar({
  artifactId,
  kind,
  title,
  titleId,
  controls,
  canDelete,
  status,
  statusActions,
  version,
  people,
  comments,
  onPlay,
  playing = false,
  onExit,
  onOverlayChange,
  dismissRequest,
  statusContent,
  onReload,
  onRenamed,
  exportTab,
  extraMenu,
  extraActions,
  shortcutsOpen: controlledShortcutsOpen,
  onShortcutsOpenChange,
  embed = false,
}: ArtifactTopBarProps) {
  const client = useQueryClient();
  const toast = useToast();
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const titleRef = useRef<HTMLButtonElement>(null);
  const shareRef = useRef<HTMLButtonElement>(null);
  const shareGuard = useRef<ShareGuard | null>(null);
  const playRef = useRef<HTMLButtonElement>(null);
  const wasPlaying = useRef(playing);
  const iframeClosed = useRef(false);
  const [openWindow, setOpenWindow] = useState<OpenWindow>(null);
  const openWindowRef = useRef<OpenWindow>(null);
  openWindowRef.current = openWindow;
  const pointerDismiss = useRef(false);
  const dismissSeen = useRef(dismissRequest ?? 0);
  if ((dismissRequest ?? 0) !== dismissSeen.current) {
    dismissSeen.current = dismissRequest ?? 0;
    pointerDismiss.current = true;
  }
  const [statusByUser, setStatusByUser] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const renameOpenRef = useRef(false);
  renameOpenRef.current = renameOpen;
  const seenStatus = useRef<string | null>(null);

  const shortcutsControlled = controlledShortcutsOpen !== undefined;
  const shortcutsOpen = shortcutsControlled ? controlledShortcutsOpen === true : openWindow === "shortcuts";
  const overlayOpen = openWindow !== null || renameOpen || shortcutsOpen;
  const shortcutsOpenRef = useRef(false);
  shortcutsOpenRef.current = shortcutsOpen;
  const shouldReturnFocus = useCallback(() => {
    if (pointerDismiss.current) {
      pointerDismiss.current = false;
      return false;
    }
    if (iframeClosed.current) return false;
    if (openWindowRef.current !== null) return false;
    if (shortcutsOpenRef.current) return false;
    if (renameOpenRef.current) return false;
    return true;
  }, []);
  const shareHeld = useCallback(
    (): boolean => openWindowRef.current === "share" && shareGuard.current?.hold() === true,
    [],
  );
  const closeWindow = useCallback(
    (target: "status" | "shortcuts" | "delete" | "share") => {
      if (target === "shortcuts") onShortcutsOpenChange?.(false);
      setOpenWindow((current) => (current === target ? null : current));
    },
    [onShortcutsOpenChange],
  );
  const setShortcuts = useCallback(
    (next: boolean) => {
      if (!next) {
        closeWindow("shortcuts");
        return;
      }
      onShortcutsOpenChange?.(true);
      if (!shortcutsControlled) setOpenWindow("shortcuts");
    },
    [closeWindow, onShortcutsOpenChange, shortcutsControlled],
  );
  useEffect(() => {
    if (openWindow === null && !shortcutsOpen) return;
    iframeClosed.current = false;
    pointerDismiss.current = false;
    const onBlur = () => {
      if (document.visibilityState === "hidden") return;
      if (!(document.activeElement instanceof HTMLIFrameElement)) return;
      if (document.activeElement.closest(SHARE_PREVIEW_SELECTOR) !== null) return;
      if (shareHeld()) return;
      iframeClosed.current = true;
      const target = openWindowRef.current;
      if (target === "menu") setOpenWindow((current) => (current === "menu" ? null : current));
      else if (target === "status" || target === "shortcuts" || target === "delete" || target === "share")
        closeWindow(target);
      else if (shortcutsControlled && controlledShortcutsOpen === true) onShortcutsOpenChange?.(false);
    };
    window.addEventListener("blur", onBlur);
    return () => window.removeEventListener("blur", onBlur);
  }, [
    closeWindow,
    controlledShortcutsOpen,
    onShortcutsOpenChange,
    openWindow,
    shareHeld,
    shortcutsControlled,
    shortcutsOpen,
  ]);

  useEffect(() => {
    if (shortcutsControlled) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key !== "?") return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable || target.closest('input, textarea, select, [role="combobox"]') !== null)
      )
        return;
      event.preventDefault();
      if (shareHeld()) return;
      iframeClosed.current = false;
      pointerDismiss.current = false;
      setOpenWindow((current) => (current === "shortcuts" ? null : "shortcuts"));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [shareHeld, shortcutsControlled]);

  const barStatus = embed ? readerStatus() : status;
  const statusKey = `${barStatus.state}\u0000${barStatus.title}\u0000${barStatus.text}`;
  useEffect(() => {
    if (!barStatus.opensItself) {
      seenStatus.current = null;
      return;
    }
    if (seenStatus.current === statusKey) return;
    seenStatus.current = statusKey;
    if (openWindowRef.current === "share" && shareGuard.current?.dirty() === true) return;
    setStatusByUser(false);
    if (shortcutsControlled && controlledShortcutsOpen === true) onShortcutsOpenChange?.(false);
    setOpenWindow("status");
  }, [barStatus.opensItself, controlledShortcutsOpen, onShortcutsOpenChange, shortcutsControlled, statusKey]);

  useEffect(() => {
    if (!shortcutsOpen || openWindow !== "share") return;
    if (shareHeld()) onShortcutsOpenChange?.(false);
    else setOpenWindow(null);
  }, [onShortcutsOpenChange, openWindow, shareHeld, shortcutsOpen]);

  useEffect(() => {
    if (!playing && wasPlaying.current) playRef.current?.focus({ preventScroll: true });
    wasPlaying.current = playing;
  }, [playing]);

  useEffect(() => {
    onOverlayChange?.(overlayOpen);
  }, [onOverlayChange, overlayOpen]);

  useEffect(() => {
    if (dismissRequest === undefined || dismissRequest <= 0) return;
    if (shareHeld()) return;
    if (openWindowRef.current !== null) setOpenWindow(null);
    if (shortcutsOpenRef.current) onShortcutsOpenChange?.(false);
  }, [dismissRequest, onShortcutsOpenChange, shareHeld]);

  const openMenu = () => {
    if (shareHeld()) return;
    iframeClosed.current = false;
    pointerDismiss.current = false;
    if (shortcutsOpen) setShortcuts(false);
    setOpenWindow("menu");
  };
  const openFromMenu = (next: "shortcuts" | "delete") => {
    iframeClosed.current = false;
    pointerDismiss.current = false;
    if (next === "shortcuts") {
      if (shortcutsControlled) setOpenWindow(null);
      setShortcuts(true);
    } else setOpenWindow("delete");
  };

  const exportArtifact = (format: ExportFormat) => {
    window.location.assign(exportUrl(artifactId, format, exportTab));
  };

  const copyLink = async () => {
    try {
      const url = new URL(window.location.href);
      url.search = "";
      url.hash = "";
      await navigator.clipboard.writeText(url.toString());
      toast.toast("Link copied");
    } catch {
      toast.toast("Couldn’t copy the link");
    }
  };

  const statusLabel =
    version.number === null
      ? "Version history"
      : version.old
        ? `Viewing version ${version.number}. Open the history`
        : `Version history. Current: v${version.number}`;

  const titleButton = (
    <ToolbarButton
      label={`Menu: ${title}`}
      tooltip="Menu"
      icon={KIND_ICON[kind]}
      iconClassName="@max-[681px]:hidden"
      trailing={
        <span id={titleId} className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">
          {title}
        </span>
      }
      chevron
      tooltipAlign="start"
      className="min-w-[60px] max-w-[320px] shrink justify-start text-[14px] font-semibold @max-[681px]:max-w-none @max-[681px]:flex-1"
      ref={titleRef}
      data-state={openWindow === "menu" ? "open" : undefined}
      aria-haspopup="menu"
      aria-expanded={openWindow === "menu"}
      disabledReason={blockedReasonOf(controls.menu)}
    />
  );

  const left = (
    <>
      {embed ? (
        <TopBarWordmark />
      ) : controls.back.kind === "absent" ? null : (
        <TopBarBack disabledReason={blockedReasonOf(controls.back)} />
      )}
      {controls.menu.kind === "absent" ? null : (
        <h1 className="m-0 flex min-w-0 items-center @max-[681px]:flex-1">
          <DropdownMenu
            trigger={titleButton}
            label={`Menu: ${title}`}
            open={openWindow === "menu" && !shortcutsOpen}
            onOpenChange={(next) => {
              if (next) {
                openMenu();
                return;
              }
              setOpenWindow((current) => (current === "menu" ? null : current));
            }}
            side="bottom"
            align="start"
            sideOffset={6}
            avoidCollisions={false}
            size="lg"
            portalContainer={root}
            returnFocus={titleRef}
            shouldReturnFocus={shouldReturnFocus}
            className="w-[244px] max-w-[calc(100cqw-16px)] @max-[681px]:[translate:2px_-4px]"
          >
            <ArtifactMenu
              controls={controls}
              kind={kind}
              canDelete={canDelete}
              extraMenu={embed ? undefined : extraMenu}
              onRename={() => {
                setOpenWindow(null);
                setRenameOpen(true);
              }}
              onCopyLink={() => {
                setOpenWindow(null);
                void copyLink();
              }}
              onExport={(format) => {
                setOpenWindow(null);
                exportArtifact(format);
              }}
              onReload={() => {
                setOpenWindow(null);
                onReload();
              }}
              onShortcuts={() => openFromMenu("shortcuts")}
              onDelete={() => openFromMenu("delete")}
            />
          </DropdownMenu>
        </h1>
      )}
      {controls.status.kind === "absent" ? null : (
        <ArtifactStatusButton
          status={barStatus}
          disabledReason={blockedReasonOf(controls.status)}
          open={openWindow === "status" && !shortcutsOpen}
          onOpenChange={(next) => {
            if (next) {
              if (shareHeld()) return;
              iframeClosed.current = false;
              pointerDismiss.current = false;
              setStatusByUser(true);
              if (shortcutsOpen) setShortcuts(false);
              setOpenWindow("status");
              return;
            }
            closeWindow("status");
          }}
          onAction={(action) => {
            if (action === "reload") (statusActions?.reload ?? onReload)();
            else statusActions?.[action]?.();
          }}
          portalContainer={root}
          openedByUser={statusByUser}
          shouldReturnFocus={shouldReturnFocus}
          statusContent={statusContent}
        />
      )}
      {controls.history.kind === "absent" ? null : (
        <ToolbarButton
          label={statusLabel}
          tooltip={statusLabel}
          tooltipAlign="center"
          icon="history"
          text={version.number === null ? undefined : `v${version.number}`}
          pressed={version.open}
          aria-expanded={version.open}
          tone={version.old ? "hot" : "default"}
          onClick={version.onToggle}
        />
      )}
      {controls.returnToCurrent.kind !== "absent" && version.old && version.number !== null ? (
        <ToolbarButton
          label="Back to the current version"
          tooltip="Back to the current version"
          tooltipAlign="start"
          icon="x"
          tone="hot"
          onClick={version.onReturn}
        />
      ) : null}
    </>
  );

  const shortcutsForKind = artifactShortcuts(kind, controls);

  const right = (
    <>
      {controls.people.kind === "absent" || embed ? null : <ArtifactPeople people={people} />}
      {extraActions}
      {comments === undefined || controls.comments.kind === "absent" ? null : (
        <ToolbarButton
          label="Comments"
          tooltip="Comments"
          tooltipAlign="center"
          icon="chat"
          text={comments.count > 0 ? String(comments.count) : undefined}
          pressed={comments.open}
          aria-controls={comments.controls}
          aria-expanded={comments.open}
          disabledReason={blockedReasonOf(controls.comments)}
          onClick={comments.onToggle}
        />
      )}
      {embed ? (
        <TopBarOpenInArtiflow artifactId={artifactId} />
      ) : controls.share.kind === "absent" ? null : (
        <ToolbarButton
          ref={shareRef}
          label="Share"
          icon="users"
          tooltipAlign="end"
          pressed={openWindow === "share" && !shortcutsOpen}
          aria-haspopup="dialog"
          aria-expanded={openWindow === "share" && !shortcutsOpen}
          disabledReason={blockedReasonOf(controls.share)}
          onClick={() => {
            if (shareHeld()) return;
            iframeClosed.current = false;
            pointerDismiss.current = false;
            if (openWindow === "share" && !shortcutsOpen) {
              closeWindow("share");
              return;
            }
            if (shortcutsOpen) setShortcuts(false);
            setOpenWindow("share");
          }}
        />
      )}
      {playing ? (
        <ToolbarButton label="Exit" shortcut="Esc" icon="x" tooltipAlign="end" tone="exit" onClick={onExit} />
      ) : onPlay === undefined || controls.play.kind === "absent" ? null : (
        <ToolbarButton
          ref={playRef}
          label={KIND_PLAY[kind].label}
          icon={KIND_PLAY[kind].icon}
          tooltipAlign="end"
          disabledReason={blockedReasonOf(controls.play)}
          onClick={onPlay}
        />
      )}
    </>
  );

  const rightWithWindow = (
    <>
      {right}
      <ArtifactDeleteWindow
        open={openWindow === "delete" && !shortcutsOpen}
        onClose={() => closeWindow("delete")}
        artifactId={artifactId}
        portalContainer={root}
        returnFocus={titleRef}
        shouldReturnFocus={shouldReturnFocus}
      />
      <ShareWindow
        open={openWindow === "share"}
        onClose={() => closeWindow("share")}
        guard={shareGuard}
        artifactId={artifactId}
        title={title}
        kind={kind}
        portalContainer={root}
        returnFocus={shareRef}
        shouldReturnFocus={shouldReturnFocus}
        outsideIgnoreRef={shareRef}
      />
    </>
  );

  return (
    <div ref={setRoot} data-artifact-bar="" className="@container relative">
      <header className={cn("relative z-20", ARTIFACT_BAR_HEADER)}>
        <div className={ARTIFACT_BAR_LEFT}>{left}</div>
        <div className={ARTIFACT_BAR_RIGHT}>{rightWithWindow}</div>
      </header>
      <span role="status" aria-live="polite" className="sr-only">
        {barStatus.title}
      </span>
      <ArtifactShortcutsWindow
        open={shortcutsOpen}
        onClose={() => closeWindow("shortcuts")}
        shortcuts={shortcutsForKind}
        portalContainer={root}
        returnFocus={titleRef}
        shouldReturnFocus={shouldReturnFocus}
      />
      {renameOpen ? (
        <ArtifactRenameDialog
          id={artifactId}
          title={title}
          onClose={() => {
            setRenameOpen(false);
            titleRef.current?.focus({ preventScroll: true });
          }}
          onSaved={(next) => {
            setRenameOpen(false);
            onRenamed(next);
            titleRef.current?.focus({ preventScroll: true });
            void client.invalidateQueries({ queryKey: queryKeys.artifact.detail(artifactId) });
          }}
        />
      ) : null}
    </div>
  );
}
