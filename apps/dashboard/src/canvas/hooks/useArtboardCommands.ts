import { useRef, useState } from "react";

import type { ControlState } from "@artiflow/domain/artifact-controls";
import { frameHtmlOf } from "@artiflow/domain/scene";

import { canvasSearch } from "../../lib/route-search.ts";
import { CANVAS_NOT_READY_REASON } from "../canvas-access.ts";
import type { InteriorExportRequest } from "../interior-properties.ts";
import type { PropertiesTarget } from "../properties-target.ts";
import { frameIsLocked } from "../scene-api.ts";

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
    run: (scale: 1 | 2) => void | Promise<void>;
  };
};

export type ArtboardCommandsInput = {
  readonly target: PropertiesTarget;
  readonly pages: readonly { readonly id: string; readonly name: string }[];
  readonly pageId: string;
  readonly revisionId: string | null;
  readonly arrange: ControlState;
  readonly download: ControlState;
  readonly copyLink: ControlState;
  readonly interiorFrameId: string | null;
  readonly exportState: {
    readonly pending: boolean;
    readonly notice: string | null;
    readonly error: string | null;
  };
  readonly onToggleLock: (frameId: string) => void;
  readonly onMoveToPage: (pageId: string, frameId: string) => void;
  readonly onExport: (request: InteriorExportRequest) => void | Promise<void>;
};

export function useArtboardCommands({
  target,
  pages,
  pageId,
  revisionId,
  arrange,
  download,
  copyLink,
  interiorFrameId,
  exportState,
  onToggleLock,
  onMoveToPage,
  onExport,
}: ArtboardCommandsInput): ArtboardCommands | null {
  const frame = target.kind === "artboard" ? target.frame : null;
  const frameId = frame?.id ?? "";
  const movePageId = frame?.page ?? pageId;
  const copyTarget = `${frameId}\u0000${movePageId}\u0000${revisionId ?? ""}`;
  const copyTargetRef = useRef(copyTarget);
  const copyRun = useRef(0);
  const [linkNotice, setLinkNotice] = useState<{ readonly target: string; readonly text: string } | null>(null);
  if (copyTargetRef.current !== copyTarget) {
    copyTargetRef.current = copyTarget;
    copyRun.current += 1;
    if (linkNotice !== null) setLinkNotice(null);
  }
  const shownLinkNotice = linkNotice !== null && linkNotice.target === copyTarget ? linkNotice.text : null;
  const runCopyLink = async (): Promise<void> => {
    if (frame === null) return;
    const targetKey = copyTarget;
    copyRun.current += 1;
    const run = copyRun.current;
    try {
      const win = (
        globalThis as {
          window?: {
            location?: { href?: string };
            navigator?: { clipboard?: { writeText?: (text: string) => Promise<void> } };
          };
        }
      ).window;
      const url = new URL(win?.location?.href ?? "http://localhost/");
      url.search = "";
      url.hash = "";
      const search = canvasSearch({
        frame: frame.id,
        page: movePageId === "" ? null : movePageId,
        revision: revisionId,
      });
      for (const [key, value] of Object.entries(search)) {
        if (value !== undefined) url.searchParams.set(key, String(value));
      }
      const writeText = win?.navigator?.clipboard?.writeText;
      if (writeText === undefined) throw new Error("clipboard unavailable");
      await writeText(url.toString());
      if (copyRun.current !== run || copyTargetRef.current !== targetKey) return;
      setLinkNotice({ target: targetKey, text: "Link copied" });
    } catch {
      if (copyRun.current !== run || copyTargetRef.current !== targetKey) return;
      setLinkNotice({ target: targetKey, text: "Couldn’t copy the link" });
    }
  };
  if (frame === null) return null;
  const inline = frameHtmlOf(frame) !== null;
  const downloadControl: ControlState = !inline
    ? { kind: "absent" }
    : interiorFrameId === frame.id
      ? download
      : { kind: "blocked", reason: CANVAS_NOT_READY_REASON };
  return {
    frameId: frame.id,
    lock: { control: arrange, pressed: frameIsLocked(frame), run: () => onToggleLock(frame.id) },
    move: {
      control: arrange,
      pageId: movePageId,
      pages,
      run: (nextPageId) => onMoveToPage(nextPageId, frame.id),
    },
    copyLink: { control: copyLink, notice: shownLinkNotice, run: runCopyLink },
    download: {
      control: downloadControl,
      pending: exportState.pending,
      notice: exportState.notice,
      error: exportState.error,
      run: (scale) => onExport({ target: "artboard", scale }),
    },
  };
}
