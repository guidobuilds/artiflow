import { useRef, useState } from "react";

import type { ControlState } from "@artiflow/domain/artifact-controls";
import type { ScenePage } from "@artiflow/domain/scene";

import { ToolbarButton } from "@/components/ui/toolbar.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip.tsx";

import { InspectorPanel } from "./InspectorPanel.tsx";
import { ARTBOARD_EXPORT_SCALES, type ArtboardExportScale } from "../artboard-export.ts";
import { canvasSearch } from "../../route-search.ts";

const SECTION_TITLE = "mt-[18px] mb-2 text-[13px] font-semibold";
const FIELD = "h-10 w-full rounded-[9px] border border-line-strong bg-bg px-3 text-[13px] text-fg disabled:opacity-50";
const VALUE = "flex h-[34px] items-center gap-2 rounded-[8px] bg-surface px-2.5 text-[13px] font-mono text-fg";

export function ArtboardInspector({
  frameId,
  name,
  width,
  height,
  locked,
  pageId,
  pages,
  arrange,
  download,
  exportPending,
  exportNotice,
  exportError,
  revisionId,
  onFocus,
  onToggleLock,
  onMoveToPage,
  onExport,
  onClose,
}: {
  frameId: string;
  name: string;
  width: number;
  height: number;
  locked: boolean;
  pageId: string;
  pages: readonly Pick<ScenePage, "id" | "name">[];
  arrange: ControlState;
  download: ControlState;
  exportPending: boolean;
  exportNotice: string | null;
  exportError: string | null;
  revisionId: string | null;
  onFocus: () => void;
  onToggleLock: () => void;
  onMoveToPage: (pageId: string) => void;
  onExport: (scale: ArtboardExportScale) => void;
  onClose: () => void;
}) {
  const [scale, setScale] = useState<ArtboardExportScale>(2);
  const copyTarget = `${frameId}\u0000${pageId}\u0000${revisionId ?? ""}`;
  const copyTargetRef = useRef(copyTarget);
  const copyRun = useRef(0);
  const [linkNotice, setLinkNotice] = useState<{ readonly target: string; readonly text: string } | null>(null);
  if (copyTargetRef.current !== copyTarget) {
    copyTargetRef.current = copyTarget;
    copyRun.current += 1;
    if (linkNotice !== null) setLinkNotice(null);
  }
  const shownLinkNotice = linkNotice !== null && linkNotice.target === copyTarget ? linkNotice.text : null;
  const arrangeBlocked = arrange.kind === "blocked" ? arrange.reason : undefined;
  const downloadBlocked = download.kind === "blocked" ? download.reason : undefined;
  const copyLink = async () => {
    const target = copyTarget;
    copyRun.current += 1;
    const run = copyRun.current;
    try {
      const url = new URL(window.location.href);
      url.search = "";
      url.hash = "";
      const search = canvasSearch({ frame: frameId, page: pageId === "" ? null : pageId, revision: revisionId });
      for (const [key, value] of Object.entries(search)) {
        if (value !== undefined) url.searchParams.set(key, String(value));
      }
      await navigator.clipboard.writeText(url.toString());
      if (copyRun.current !== run || copyTargetRef.current !== target) return;
      setLinkNotice({ target, text: "Link copied" });
    } catch {
      if (copyRun.current !== run || copyTargetRef.current !== target) return;
      setLinkNotice({ target, text: "Couldn’t copy the link" });
    }
  };
  return (
    <InspectorPanel label="Artboard inspector" title={name} flush onClose={onClose}>
      <section aria-label="Size">
        <h3 className={SECTION_TITLE}>Size</h3>
        <div className="grid grid-cols-2 gap-2">
          <span className={VALUE}>
            <span className="text-fg-muted">W</span>
            {width}
          </span>
          <span className={VALUE}>
            <span className="text-fg-muted">H</span>
            {height}
          </span>
        </div>
      </section>
      {arrange.kind === "absent" ? null : (
        <section aria-label="Arrange">
          <h3 className={SECTION_TITLE}>Arrange</h3>
          <Tooltip disableHoverableContent>
            <TooltipTrigger asChild>
              <div
                tabIndex={arrangeBlocked === undefined ? undefined : 0}
                aria-label={arrangeBlocked === undefined ? undefined : `Page: ${arrangeBlocked}`}
                className="flex h-10 items-center gap-2 rounded-[9px] border border-line-strong px-2.5 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
              >
                <label className="flex-1 text-[13px] text-fg-muted" htmlFor="canvas-artboard-page">
                  Page
                </label>
                <select
                  id="canvas-artboard-page"
                  aria-label="Page"
                  className="h-8 flex-none cursor-pointer rounded-[7px] bg-transparent px-1.5 text-[13px] text-fg disabled:cursor-not-allowed disabled:opacity-50"
                  value={pageId}
                  disabled={arrangeBlocked !== undefined || pages.length < 2}
                  onChange={(event) => onMoveToPage(event.target.value)}
                >
                  {pages.map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {entry.name}
                    </option>
                  ))}
                </select>
              </div>
            </TooltipTrigger>
            <TooltipContent side="bottom">{arrangeBlocked ?? "Page"}</TooltipContent>
          </Tooltip>
          <div className="mt-2 flex items-center gap-2">
            <ToolbarButton
              label="Lock position"
              icon="lock"
              size="sm"
              className="@max-[681px]:h-11 @max-[681px]:min-w-11 @max-[681px]:px-3"
              pressed={locked}
              disabledReason={arrangeBlocked}
              onClick={onToggleLock}
            />
          </div>
        </section>
      )}
      {download.kind === "absent" ? null : (
        <section aria-label="Export">
          <h3 className={SECTION_TITLE}>Export</h3>
          <div className="flex items-center gap-2">
            <select
              aria-label="Export scale"
              className={`${FIELD} w-[72px]`}
              value={scale}
              onChange={(event) => setScale(Number(event.target.value) as ArtboardExportScale)}
            >
              {ARTBOARD_EXPORT_SCALES.map((entry) => (
                <option key={entry} value={entry}>
                  {entry}x
                </option>
              ))}
            </select>
            <ToolbarButton
              label="Download PNG"
              icon="down"
              size="sm"
              className="@max-[681px]:h-11 @max-[681px]:min-w-11 @max-[681px]:px-3"
              disabledReason={exportPending ? "Exporting…" : downloadBlocked}
              onClick={() => onExport(scale)}
            />
          </div>
          {exportNotice === null ? null : (
            <p role="status" className="mt-2 mb-0 text-[12px] text-fg-muted">
              {exportNotice}
            </p>
          )}
          {exportError === null ? null : (
            <p role="alert" className="mt-2 mb-0 text-[12px] text-danger-text">
              {exportError}
            </p>
          )}
        </section>
      )}
      <section aria-label="Link and focus">
        <div className="mt-[18px] flex flex-col items-start gap-2">
          <ToolbarButton
            label="Copy link to this artboard"
            icon="link"
            size="sm"
            className="@max-[681px]:h-11 @max-[681px]:min-w-11 @max-[681px]:px-3"
            onClick={copyLink}
          />
          {shownLinkNotice === null ? null : (
            <p role="status" className="m-0 text-[12px] text-fg-muted">
              {shownLinkNotice}
            </p>
          )}
          <ToolbarButton
            label="Focus"
            icon="max"
            size="sm"
            className="@max-[681px]:h-11 @max-[681px]:min-w-11 @max-[681px]:px-3"
            onClick={onFocus}
          />
        </div>
      </section>
    </InspectorPanel>
  );
}
