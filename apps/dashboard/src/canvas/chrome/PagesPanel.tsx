import { useState, type ReactNode } from "react";

import type { ScenePage } from "@artiflow/domain/scene";

import { Icon } from "@/components/ui/icon.tsx";
import { PageSwitcher } from "@/components/ui/page-switcher.tsx";
import { cn } from "@/lib/utils.ts";

import type { CanvasControls } from "../canvas-access.ts";

export function PagesPanel({
  controls,
  pages,
  currentId,
  readOnly,
  itemCount,
  removeBlocked,
  onShow,
  onCreate,
  onRename,
  onMove,
  onRemove,
  layers,
}: {
  controls: CanvasControls;
  pages: readonly Pick<ScenePage, "id" | "name">[];
  currentId: string | null;
  readOnly: boolean;
  itemCount: (id: string) => number;
  removeBlocked: (id: string) => string | null;
  onShow: (id: string) => void;
  onCreate: () => void;
  onRename: (id: string, name: string) => void;
  onMove: (id: string, delta: number) => void;
  onRemove: (id: string) => void;
  layers: ReactNode | null;
}) {
  const [pinned, setPinned] = useState(true);
  const [layersOpen, setLayersOpen] = useState(true);
  const pageMenu = controls.pageMenu;
  return (
    <PageSwitcher
      label="Design pages"
      className="canvas-pages-panel"
      items={pages.map((entry) => ({ id: entry.id, name: entry.name, meta: String(itemCount(entry.id)) }))}
      activeId={currentId}
      onSelect={onShow}
      onCreate={pageMenu ? onCreate : undefined}
      createLabel="New page"
      onRename={pageMenu ? onRename : undefined}
      onMove={pageMenu ? (id, delta) => onMove(id, delta) : undefined}
      onDelete={pageMenu ? onRemove : undefined}
      removeBlocked={removeBlocked}
      readOnly={readOnly}
      pinned={pinned}
      onPinnedChange={setPinned}
    >
      {layers === null ? null : (
        <section className="canvas-layers-section" aria-label="Layers">
          <button
            type="button"
            className="canvas-layers-toggle"
            aria-expanded={layersOpen}
            aria-controls="canvas-layers-body"
            onClick={() => setLayersOpen((open) => !open)}
          >
            <Icon name="chev" className={cn("size-3.5 transition-transform", !layersOpen && "-rotate-90")} />
            <span>Layers</span>
          </button>
          {layersOpen ? (
            <div id="canvas-layers-body" className="canvas-layers-body">
              {layers}
            </div>
          ) : null}
        </section>
      )}
    </PageSwitcher>
  );
}
