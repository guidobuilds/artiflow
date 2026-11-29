import { useState } from "react";

import type { ScenePage } from "@artiflow/domain/scene";

import { Button } from "@/components/ui/button.tsx";
import { Switch } from "@/components/ui/switch.tsx";

import { InspectorPanel } from "./InspectorPanel.tsx";
import { ARTBOARD_EXPORT_SCALES, type ArtboardExportScale } from "../artboard-export.ts";

const sectionTitle = "text-[11px] font-semibold tracking-[0.06em] text-fg-subtle uppercase";
const fieldClass =
  "h-8 w-full rounded-[7px] border border-line-strong bg-bg px-2 text-[12.5px] text-fg disabled:opacity-50";

export function ArtboardInspector({
  name,
  width,
  height,
  locked,
  pageId,
  pages,
  disabled,
  exportPending,
  exportNotice,
  exportError,
  onToggleLock,
  onMoveToPage,
  onExport,
  onClose,
}: {
  name: string;
  width: number;
  height: number;
  locked: boolean;
  pageId: string;
  pages: readonly Pick<ScenePage, "id" | "name">[];
  disabled: boolean;
  exportPending: boolean;
  exportNotice: string | null;
  exportError: string | null;
  onToggleLock: () => void;
  onMoveToPage: (pageId: string) => void;
  onExport: (scale: ArtboardExportScale) => void;
  onClose: () => void;
}) {
  const [scale, setScale] = useState<ArtboardExportScale>(2);
  return (
    <InspectorPanel label="Artboard inspector" title={name} detail="Artboard" onClose={onClose}>
      <section className="flex flex-col gap-2" aria-label="Size">
        <h3 className={sectionTitle}>Size</h3>
        <div className="grid grid-cols-2 gap-2 font-mono text-[12.5px] text-fg">
          <span className="flex h-8 items-center gap-2 rounded-[7px] bg-surface px-2">
            <span className="text-fg-subtle">W</span>
            {width}
          </span>
          <span className="flex h-8 items-center gap-2 rounded-[7px] bg-surface px-2">
            <span className="text-fg-subtle">H</span>
            {height}
          </span>
        </div>
      </section>
      <section className="flex flex-col gap-2" aria-label="Arrange">
        <h3 className={sectionTitle}>Arrange</h3>
        <label className="flex h-8 items-center justify-between text-[12.5px] text-fg">
          Lock position
          <Switch aria-label="Lock position" checked={locked} disabled={disabled} onCheckedChange={onToggleLock} />
        </label>
        <label className="flex flex-col gap-1 text-[12px] text-fg-muted">
          Page
          <select
            aria-label="Move artboard to page"
            className={fieldClass}
            value={pageId}
            disabled={disabled || pages.length < 2}
            onChange={(event) => onMoveToPage(event.target.value)}
          >
            {pages.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.name}
              </option>
            ))}
          </select>
        </label>
      </section>
      <section className="flex flex-col gap-2" aria-label="Export">
        <h3 className={sectionTitle}>Export</h3>
        <div className="flex items-center gap-2">
          <select
            aria-label="Export scale"
            className={`${fieldClass} w-20`}
            value={scale}
            onChange={(event) => setScale(Number(event.target.value) as ArtboardExportScale)}
          >
            {ARTBOARD_EXPORT_SCALES.map((entry) => (
              <option key={entry} value={entry}>
                {entry}x
              </option>
            ))}
          </select>
          <Button size="sm" variant="secondary" disabled={exportPending} onClick={() => onExport(scale)}>
            {exportPending ? "Exporting…" : "Export PNG"}
          </Button>
        </div>
        {exportNotice === null ? null : (
          <p role="status" className="text-[12px] text-fg-muted">
            {exportNotice}
          </p>
        )}
        {exportError === null ? null : (
          <p role="alert" className="text-[12px] text-danger-text">
            {exportError}
          </p>
        )}
      </section>
    </InspectorPanel>
  );
}
