import { Icon, IconAction } from "@/components/ui/icon.tsx";
import { Logo } from "@/components/ui/logo.tsx";
import { Menu, MenuHead, MenuItem, MenuSeparator } from "@/components/ui/menu.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip.tsx";

import { interiorWriteNoticeOf } from "../interior-write.ts";
import type { CanvasControls } from "../canvas-access.ts";
import type { SceneSaveState, SceneSaveStatus } from "../scene-autosave.ts";

const labels: Record<SceneSaveStatus, string> = {
  saved: "Saved",
  saving: "Saving",
  unsaved: "Unsaved",
  conflict: "Conflict",
  readonly: "Read-only",
  error: "Unsaved",
  restoring: "Loading",
  stale: "Changed elsewhere",
};

export type CanvasRemoteNotice = {
  readonly kind: "offline" | "decide" | "paused" | "readonly";
  readonly code: string | null;
  readonly interiorPending: boolean;
  readonly retryRemote: () => void;
  readonly keep: () => void;
  readonly load: () => void;
};

export function TopBar({
  controls,
  documentTitle,
  revisionNumber,
  canShare,
  canDelete,
  viewerHref,
  busy,
  state,
  published,
  setPanel,
  reload,
  retry,
  interior,
  remote,
}: {
  controls: CanvasControls;
  documentTitle: string;
  revisionNumber: number | null;
  canShare: boolean;
  canDelete: boolean;
  viewerHref: string;
  busy?: boolean;
  state: SceneSaveState;
  published: boolean;
  setPanel: (panel: "share" | "delete") => void;
  reload?: () => Promise<void>;
  retry?: () => void;
  remote?: CanvasRemoteNotice | null;
  interior?: {
    readonly label: string;
    readonly state: "saved" | "saving" | "error" | "conflict";
    readonly code: string | null;
    readonly notice: string | null;
    readonly paused?: boolean;
    readonly retry: () => void;
  };
}) {
  const reloadScene = reload ?? (() => Promise.resolve());
  const retrySave = retry ?? (() => {});
  const interiorPending = interior !== undefined && interior.state !== "saved";
  const saveState = interiorPending ? (interior.state as SceneSaveStatus) : state.status;
  const saveLabel = interiorPending ? interior.label : labels[state.status];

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
            {canShare ? (
              <MenuItem icon="link" onClick={() => setPanel("share")}>
                Share…
              </MenuItem>
            ) : null}
            <MenuItem icon="ext" onClick={() => window.location.assign(viewerHref)}>
              Open in viewer
            </MenuItem>
            {reload === undefined ? null : (
              <MenuItem
                icon="refresh"
                disabled={busy === true}
                onClick={() => {
                  void reloadScene();
                }}
              >
                Reload from server
              </MenuItem>
            )}
            {canDelete && controls.deleteArtifact ? (
              <>
                <MenuSeparator />
                <MenuItem icon="trash" danger onClick={() => setPanel("delete")}>
                  Delete…
                </MenuItem>
              </>
            ) : null}
          </Menu>
        </h1>
        {!controls.saveStatus ? null : (
          <span role="status" aria-live="polite" className="canvas-save-state" data-state={saveState}>
            <span aria-hidden="true" className="canvas-save-dot" />
            {saveLabel}
          </span>
        )}
        {!published ? null : (
          <span
            className="text-[12px] text-fg-subtle"
            data-publication={
              state.status === "stale"
                ? "stale"
                : state.publish === "failed"
                  ? "failed"
                  : state.seq > state.publishedSeq
                    ? "unpublished"
                    : "published"
            }
            title={
              state.status === "stale"
                ? "Someone else saved this canvas after your last confirmed save. Reload to continue from the newer head; your local edit is kept until you decide."
                : state.publish === "failed"
                  ? "The draft is saved on the server but the publish step failed. Retrying publishes it without saving twice."
                  : state.seq > state.publishedSeq
                    ? "The viewer keeps showing the published version until this draft is published."
                    : "The viewer shows this version."
            }
          >
            {revisionNumber === null
              ? "Not published yet"
              : state.status === "stale"
                ? `Changed elsewhere · your save is v${revisionNumber === null ? "" : ""}confirmed · reload`
                : state.publish === "failed"
                  ? `Draft saved · publish failed · published v${revisionNumber}`
                  : state.seq > state.publishedSeq
                    ? `Unpublished changes · published v${revisionNumber}`
                    : `Published · v${revisionNumber}`}
          </span>
        )}
        {state.publish === "failed" && published ? (
          <button type="button" className="canvas-topbar-share" onClick={retrySave}>
            Retry publish
          </button>
        ) : null}
        {canShare ? (
          <button type="button" className="canvas-topbar-share" onClick={() => setPanel("share")}>
            Share
          </button>
        ) : null}
      </header>
      {interior !== undefined && interior.state === "conflict" ? (
        <div role="alert" className="editor-notice" data-interior-write="conflict">
          <p>
            This artboard changed on the server, so the edit was not saved and nothing was overwritten. Reload from the
            server to keep editing it.
          </p>
          <IconAction
            icon="refresh"
            label="Reload from server"
            onClick={() => {
              void reloadScene();
            }}
          />
        </div>
      ) : null}
      {interior !== undefined && interior.state === "error" ? (
        <div role="alert" className="editor-notice" data-interior-write="error">
          <p>{interior.notice ?? interiorWriteNoticeOf(interior.code)}</p>
          {interior.paused === true ? null : (
            <IconAction icon="refresh" label="Retry artboard edit" onClick={interior.retry} />
          )}
        </div>
      ) : null}
      {remote?.kind === "offline" ? (
        <div role="alert" className="editor-notice" data-remote="offline">
          <p>
            {remote.interiorPending
              ? "No connection. Your canvas edits and your artboard edits stay in this tab, so nothing was lost. Retry when the connection is back."
              : "No connection. Your canvas edits stay in this tab, so nothing was lost. Retry when the connection is back."}
          </p>
          <IconAction icon="refresh" label="Retry connection" onClick={remote.retryRemote} />
        </div>
      ) : null}
      {remote?.kind === "decide" ? (
        <div role="alert" className="editor-notice" data-remote="decide">
          <p>
            This canvas changed on the server. Saving is paused so neither version is overwritten
            {remote.interiorPending ? ", and the artboard edit waits with it" : ""}.
          </p>
          <button type="button" className="canvas-topbar-share" onClick={remote.keep}>
            Keep in this tab
          </button>
          <IconAction icon="refresh" label="Load from server" onClick={remote.load} />
        </div>
      ) : null}
      {remote?.kind === "paused" ? (
        <div role="status" className="editor-notice" data-remote="paused">
          <p>
            {remote.interiorPending
              ? "Your canvas and artboard edits are kept in this tab. Saving stays paused until you load the server version."
              : "Your canvas edits are kept in this tab. Saving stays paused until you load the server version."}
          </p>
          <IconAction icon="refresh" label="Load from server" onClick={remote.load} />
        </div>
      ) : null}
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
              void reloadScene();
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
          {state.code === "reload_required" ? null : (
            <IconAction icon="refresh" label="Retry save" onClick={retrySave} />
          )}
          <IconAction
            icon="refresh"
            label="Reload from server"
            onClick={() => {
              void reloadScene();
            }}
          />
        </div>
      ) : null}
    </>
  );
}
