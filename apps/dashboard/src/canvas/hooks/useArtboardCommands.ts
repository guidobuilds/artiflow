import { useRef, useState } from "react";

import type { ControlState } from "@artiflow/domain/artifact-controls";
import type { ArtifactAccess } from "@artiflow/domain/comment-permissions";
import { frameHtmlOf, type SceneFrame } from "@artiflow/domain/scene";

import { canvasSearch } from "../../lib/route-search.ts";
import {
  CANVAS_LOCKED_REASON,
  CANVAS_NOT_READY_REASON,
  canvasDownloadOf,
  type CanvasAccess,
  type CanvasPreviewStatus,
} from "../canvas-access.ts";
import { ARTBOARD_LOCKED_REASON } from "../canvas-lock.ts";
import type { InteriorExportRequest } from "../interior-properties.ts";
import { frameIsLocked } from "../scene-api.ts";

export const ARTBOARD_OLD_VERSION_REASON = "You’re viewing an old version";

export type ArtboardCommands = {
  frameId: string;
  lock: { control: ControlState; pressed: boolean; run: () => void };
  move: {
    control: ControlState;
    pageId: string;
    pages: readonly { id: string; name: string }[];
    run: (pageId: string) => void;
  };
  copyLink: { control: ControlState; notice: string | null; run: () => Promise<void> };
  download: {
    control: ControlState;
    pending: boolean;
    notice: string | null;
    error: string | null;
    run: (scale: 1 | 2) => void;
  };
} | null;

export type ArtboardPreviewEntry = {
  readonly status: CanvasPreviewStatus;
  readonly key: string | null;
};

export type ArtboardCommandsInput = {
  readonly frame: SceneFrame | null;
  readonly access: ArtifactAccess | CanvasAccess;
  readonly oldVersion: boolean;
  readonly editLocked?: boolean;
  readonly pages: readonly { readonly id: string; readonly name: string }[];
  readonly pageId: string;
  readonly revisionId: string | null;
  readonly previews: Readonly<Record<string, ArtboardPreviewEntry>>;
  readonly previewKey: string | null;
  readonly activeArtboardId: string | null;
  readonly snapshotReady: boolean;
  readonly exportState: {
    readonly pending: boolean;
    readonly notice: string | null;
    readonly error: string | null;
  };
  readonly onToggleLock: (frameId: string) => void;
  readonly onMoveToPage: (pageId: string, frameId: string) => void;
  readonly onExport: (request: InteriorExportRequest) => void | Promise<void>;
};

const EDITOR_ACCESS = new Set<string>(["edit", "owner", "editor"]);

type ClipboardRuntime = {
  readonly window?: { readonly location?: { readonly href?: string } };
  readonly navigator?: { readonly clipboard?: { writeText: (text: string) => Promise<void> } };
};

const blocked = (control: ControlState, reason: string): ControlState =>
  control.kind === "enabled" ? { kind: "blocked", reason } : control;

export function useArtboardCommands({
  frame,
  access,
  oldVersion,
  editLocked = false,
  pages,
  pageId,
  revisionId,
  previews,
  previewKey,
  activeArtboardId,
  snapshotReady,
  exportState,
  onToggleLock,
  onMoveToPage,
  onExport,
}: ArtboardCommandsInput): ArtboardCommands {
  const frameId = frame?.id ?? "";
  const movePageId = pageId === "" ? (frame?.page ?? "") : pageId;
  const copyTarget = `${frameId}\u0000${movePageId}\u0000${revisionId ?? ""}`;
  const copyTargetRef = useRef(copyTarget);
  const copyRun = useRef(0);
  const generationRef = useRef({ target: copyTarget, generation: 0 });
  if (copyTargetRef.current !== copyTarget) {
    copyTargetRef.current = copyTarget;
    copyRun.current += 1;
    generationRef.current = { target: copyTarget, generation: generationRef.current.generation + 1 };
  }
  const copyGeneration = generationRef.current.generation;
  const [linkNotice, setLinkNotice] = useState<{ readonly generation: number; readonly text: string } | null>(null);
  if (frame === null) return null;
  const editor = EDITOR_ACCESS.has(access);
  const base: ControlState = editor ? { kind: "enabled" } : { kind: "absent" };
  let lockControl: ControlState = base;
  let moveControl: ControlState = base;
  if (editor) {
    if (oldVersion) {
      lockControl = blocked(lockControl, ARTBOARD_OLD_VERSION_REASON);
      moveControl = blocked(moveControl, ARTBOARD_OLD_VERSION_REASON);
    } else if (editLocked) {
      lockControl = blocked(lockControl, CANVAS_LOCKED_REASON);
      moveControl = blocked(moveControl, CANVAS_LOCKED_REASON);
    } else if (frameIsLocked(frame)) {
      moveControl = blocked(moveControl, ARTBOARD_LOCKED_REASON);
    }
  }
  const stored = previews[frameId];
  const previewStatus: CanvasPreviewStatus =
    stored === undefined || stored.key !== previewKey ? "loading" : stored.status;
  const downloadControl: ControlState =
    frameHtmlOf(frame) === null
      ? { kind: "absent" }
      : activeArtboardId !== frameId
        ? { kind: "blocked", reason: CANVAS_NOT_READY_REASON }
        : canvasDownloadOf({ kind: "enabled" }, { preview: previewStatus, snapshotReady });
  const shownLinkNotice = linkNotice !== null && linkNotice.generation === copyGeneration ? linkNotice.text : null;
  const lockRun = () => {
    if (lockControl.kind !== "enabled") return;
    onToggleLock(frameId);
  };
  const moveRun = (nextPageId: string) => {
    if (moveControl.kind !== "enabled") return;
    onMoveToPage(nextPageId, frameId);
  };
  const copyRunNow = async () => {
    const target = copyTarget;
    const generation = copyGeneration;
    copyRun.current += 1;
    const run = copyRun.current;
    try {
      const runtime = globalThis as unknown as ClipboardRuntime;
      const currentHref = runtime.window?.location?.href;
      if (currentHref === undefined || runtime.navigator?.clipboard === undefined) throw new Error("no clipboard");
      const url = new URL(currentHref);
      url.search = "";
      url.hash = "";
      const search = canvasSearch({
        frame: frameId,
        page: movePageId === "" ? null : movePageId,
        revision: revisionId,
      });
      for (const [key, value] of Object.entries(search)) {
        if (value !== undefined) url.searchParams.set(key, String(value));
      }
      await runtime.navigator.clipboard.writeText(url.toString());
      if (
        copyRun.current !== run ||
        copyTargetRef.current !== target ||
        generationRef.current.generation !== generation
      )
        return;
      setLinkNotice({ generation, text: "Link copied" });
    } catch {
      if (
        copyRun.current !== run ||
        copyTargetRef.current !== target ||
        generationRef.current.generation !== generation
      )
        return;
      setLinkNotice({ generation, text: "Couldn’t copy the link" });
    }
  };
  const downloadRun = (scale: 1 | 2) => {
    if (downloadControl.kind !== "enabled" || exportState.pending) return;
    void onExport({ target: "artboard", scale });
  };
  return {
    frameId,
    lock: { control: lockControl, pressed: frameIsLocked(frame), run: lockRun },
    move: { control: moveControl, pageId: movePageId, pages, run: moveRun },
    copyLink: { control: { kind: "enabled" }, notice: shownLinkNotice, run: copyRunNow },
    download: {
      control: downloadControl,
      pending: exportState.pending,
      notice: exportState.notice,
      error: exportState.error,
      run: downloadRun,
    },
  };
}
