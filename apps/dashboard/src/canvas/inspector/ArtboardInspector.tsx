import { useState } from "react";

import { Segmented, SegmentedItem } from "@/components/ui/segmented.tsx";
import { Select } from "@/components/ui/select.tsx";
import { ToolbarButton } from "@/components/ui/toolbar.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip.tsx";

import { ARTBOARD_EXPORT_SCALES, type ArtboardExportScale } from "../artboard-export.ts";
import type { ArtboardCommands } from "../hooks/useArtboardCommands.ts";

const SECTION_TITLE = "mt-[18px] mb-2 text-[13px] font-semibold";
const VALUE = "flex h-[34px] items-center gap-2 rounded-[8px] bg-surface px-2.5 text-[13px] font-mono text-fg";

export function ArtboardInspector({
  width,
  height,
  onPlay,
  commands,
}: {
  width: number;
  height: number;
  onPlay: (() => void) | null;
  commands: ArtboardCommands;
}) {
  const [scale, setScale] = useState<ArtboardExportScale>(2);
  const lockBlocked = commands.lock.control.kind === "blocked" ? commands.lock.control.reason : undefined;
  const moveBlocked = commands.move.control.kind === "blocked" ? commands.move.control.reason : undefined;
  const downloadBlocked = commands.download.control.kind === "blocked" ? commands.download.control.reason : undefined;
  const copyLinkBlocked = commands.copyLink.control.kind === "blocked" ? commands.copyLink.control.reason : undefined;
  const showArrange = commands.lock.control.kind !== "absent" || commands.move.control.kind !== "absent";
  const showMove = commands.move.control.kind !== "absent";
  const showLock = commands.lock.control.kind !== "absent";
  return (
    <>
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
      {showArrange ? (
        <section aria-label="Arrange">
          <h3 className={SECTION_TITLE}>Arrange</h3>
          {showMove ? (
            <Tooltip disableHoverableContent>
              <TooltipTrigger asChild>
                <div
                  tabIndex={moveBlocked === undefined ? undefined : 0}
                  aria-label={moveBlocked === undefined ? undefined : `Page: ${moveBlocked}`}
                  className="flex h-10 items-center gap-2 rounded-[9px] border border-line-strong px-2.5 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
                >
                  <span className="shrink-0 text-[13px] text-fg-muted">Page</span>
                  <Select
                    id="canvas-artboard-page"
                    label="Page"
                    className="h-8 w-auto min-w-0 flex-1 border-0 bg-transparent px-1.5 disabled:pointer-events-none"
                    value={commands.move.pageId}
                    options={commands.move.pages.map((entry) => ({ value: entry.id, label: entry.name }))}
                    search={commands.move.pages.length > 8 ? "Search pages" : undefined}
                    disabled={moveBlocked !== undefined || commands.move.pages.length < 2}
                    onChange={(next) => commands.move.run(next)}
                  />
                </div>
              </TooltipTrigger>
              <TooltipContent side="bottom">{moveBlocked ?? "Page"}</TooltipContent>
            </Tooltip>
          ) : null}
          {showLock ? (
            <div className={showMove ? "mt-2 flex items-center gap-2" : "flex items-center gap-2"}>
              <ToolbarButton
                label="Lock position"
                icon="lock"
                size="sm"
                className="@max-[681px]:h-11 @max-[681px]:min-w-11 @max-[681px]:px-3"
                pressed={commands.lock.pressed}
                disabledReason={lockBlocked}
                onClick={commands.lock.run}
              />
            </div>
          ) : null}
        </section>
      ) : null}
      {commands.download.control.kind === "absent" ? null : (
        <section aria-label="Export">
          <h3 className={SECTION_TITLE}>Export</h3>
          <div className="flex items-center gap-2">
            <Segmented label="Export scale" className="grid min-w-0 flex-1 grid-cols-2">
              {ARTBOARD_EXPORT_SCALES.map((entry) => (
                <SegmentedItem
                  key={entry}
                  pressed={scale === entry}
                  className="w-full justify-center @max-[681px]:h-11"
                  onClick={() => setScale(entry)}
                >
                  {entry}x
                </SegmentedItem>
              ))}
            </Segmented>
            <ToolbarButton
              label="Download PNG"
              icon="down"
              size="sm"
              className="@max-[681px]:h-11 @max-[681px]:min-w-11 @max-[681px]:px-3"
              disabledReason={commands.download.pending ? "Exporting…" : downloadBlocked}
              onClick={() => void commands.download.run(scale)}
            />
          </div>
          {commands.download.notice === null ? null : (
            <p role="status" className="mt-2 mb-0 text-[12px] text-fg-muted">
              {commands.download.notice}
            </p>
          )}
          {commands.download.error === null ? null : (
            <p role="alert" className="mt-2 mb-0 text-[12px] text-danger-text">
              {commands.download.error}
            </p>
          )}
        </section>
      )}
      <section aria-label="Link and Play">
        <div className="mt-[18px] flex flex-col items-start gap-2">
          {commands.copyLink.control.kind === "absent" ? null : (
            <ToolbarButton
              label="Copy link to this artboard"
              icon="link"
              size="sm"
              className="@max-[681px]:h-11 @max-[681px]:min-w-11 @max-[681px]:px-3"
              disabledReason={copyLinkBlocked}
              onClick={() => void commands.copyLink.run()}
            />
          )}
          {commands.copyLink.notice === null ? null : (
            <p role="status" className="m-0 text-[12px] text-fg-muted">
              {commands.copyLink.notice}
            </p>
          )}
          {onPlay === null ? null : (
            <ToolbarButton
              label="Play"
              icon="play"
              size="sm"
              className="@max-[681px]:h-11 @max-[681px]:min-w-11 @max-[681px]:px-3"
              onClick={onPlay}
            />
          )}
        </div>
      </section>
    </>
  );
}
