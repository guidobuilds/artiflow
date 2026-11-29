import { Icon, IconAction } from "@/components/ui/icon.tsx";
import { Logo } from "@/components/ui/logo.tsx";
import { Menu, MenuHead, MenuItem, MenuSeparator } from "@/components/ui/menu.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip.tsx";

import type { SceneSaveState, SceneSaveStatus } from "../scene-autosave.ts";

const labels: Record<SceneSaveStatus, string> = {
  saved: "Saved",
  saving: "Saving",
  unsaved: "Unsaved",
  conflict: "Conflict",
  readonly: "Read-only",
  error: "Unsaved",
  restoring: "Loading",
};

export function TopBar({
  documentTitle,
  revisionNumber,
  owned,
  viewerHref,
  busy,
  state,
  published,
  setPanel,
  reload,
  retry,
}: {
  documentTitle: string;
  revisionNumber: number | null;
  owned: boolean;
  viewerHref: string;
  busy: boolean;
  state: SceneSaveState;
  published: boolean;
  setPanel: (panel: "share" | "delete") => void;
  reload: () => Promise<void>;
  retry: () => void;
}) {
  return (
    <>
      <header className="canvas-topbar">
        <Tooltip disableHoverableContent>
          <TooltipTrigger asChild>
            <a className="canvas-topbar-home" href="/library" aria-label="Back to library">
              <Logo withWordmark={false} aria-hidden="true" />
            </a>
          </TooltipTrigger>
          <TooltipContent>Back to library</TooltipContent>
        </Tooltip>
        <h1 className="canvas-topbar-title">
          <Menu
            label="Document"
            width={260}
            trigger={
              <button type="button" className="canvas-topbar-doc">
                <span id="editor-title">{documentTitle}</span>
                <Icon name="chev" className="size-3.5" />
              </button>
            }
          >
            <MenuHead>{revisionNumber === null ? "Unpublished" : `Version ${revisionNumber}`}</MenuHead>
            {owned ? (
              <MenuItem icon="link" onClick={() => setPanel("share")}>
                Share…
              </MenuItem>
            ) : null}
            <MenuItem icon="ext" onClick={() => window.location.assign(viewerHref)}>
              Open in viewer
            </MenuItem>
            <MenuItem
              icon="refresh"
              disabled={busy}
              onClick={() => {
                void reload();
              }}
            >
              Reload from server
            </MenuItem>
            {owned ? (
              <>
                <MenuSeparator />
                <MenuItem icon="trash" danger onClick={() => setPanel("delete")}>
                  Delete…
                </MenuItem>
              </>
            ) : null}
          </Menu>
        </h1>
        <span role="status" aria-live="polite" className="canvas-save-state" data-state={state.status}>
          <span aria-hidden="true" className="canvas-save-dot" />
          {labels[state.status]}
        </span>
        {!published ? null : (
          <span
            className="text-[12px] text-fg-subtle"
            data-publication={state.seq > state.publishedSeq ? "unpublished" : "published"}
            title={
              state.seq > state.publishedSeq
                ? "The viewer keeps showing the published version until this draft is published."
                : "The viewer shows this version."
            }
          >
            {revisionNumber === null
              ? "Not published yet"
              : state.seq > state.publishedSeq
                ? `Unpublished changes · published v${revisionNumber}`
                : `Published · v${revisionNumber}`}
          </span>
        )}
        {owned ? (
          <button type="button" className="canvas-topbar-share" onClick={() => setPanel("share")}>
            Share
          </button>
        ) : null}
      </header>
      {state.status === "conflict" ? (
        <div role="alert" className="editor-notice">
          <p>
            Someone saved a newer version. Your local edits are kept here. Copy them before reloading; neither version
            will be overwritten.
          </p>
          <IconAction
            icon="refresh"
            label="Reload from server (discard local edits)"
            onClick={() => {
              void reload();
            }}
          />
        </div>
      ) : null}
      {state.status === "readonly" ? (
        <div role="status" className="editor-notice">
          <p>Read-only: you do not have editing permission. Autosave is stopped.</p>
        </div>
      ) : null}
      {state.status === "error" ? (
        <div role="alert" className="editor-notice">
          <p>
            {state.code === "too_large"
              ? "This canvas is too large to save (maximum 16 MiB). Remove nodes, then retry."
              : state.code === "reload_required"
                ? "The current version could not be loaded. Reload before editing again."
                : "The save was not confirmed. Your local work remains here. Retry, or reload to check the server version."}
          </p>
          {state.code === "reload_required" ? null : <IconAction icon="refresh" label="Retry save" onClick={retry} />}
          <IconAction
            icon="refresh"
            label="Reload from server"
            onClick={() => {
              void reload();
            }}
          />
        </div>
      ) : null}
    </>
  );
}
