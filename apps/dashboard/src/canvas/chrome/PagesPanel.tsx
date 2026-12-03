import { useState, type ReactNode } from "react";

import type { ScenePage } from "@artiflow/domain/scene";

import { DISMISS_LEVEL } from "@/components/ui/dismiss-stack.ts";
import { DropdownMenu, DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu.tsx";
import { Icon } from "@/components/ui/icon.tsx";
import { ToolbarButton } from "@/components/ui/toolbar.tsx";
import { useDismissLayer } from "@/components/ui/use-dismiss-layer.ts";
import { cn } from "@/lib/utils.ts";

import type { CanvasControls } from "../canvas-access.ts";

function PageRename({ name, onDone }: { name: string; onDone: (next: string | null) => void }) {
  const [value, setValue] = useState(name);
  useDismissLayer(true, () => onDone(null), DISMISS_LEVEL.rename);
  return (
    <input
      aria-label="Page name"
      className="canvas-page-rename"
      value={value}
      autoFocus
      maxLength={80}
      onFocus={(event) => event.currentTarget.select()}
      onChange={(event) => setValue(event.target.value)}
      onBlur={() => onDone(value)}
      onKeyDown={(event) => {
        if (event.key !== "Enter") return;
        event.preventDefault();
        onDone(value);
      }}
    />
  );
}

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
  const [renaming, setRenaming] = useState<string | null>(null);
  const [layersOpen, setLayersOpen] = useState(true);
  const blocked = readOnly ? "This design is read only" : undefined;
  return (
    <nav aria-label="Design pages" className="canvas-pages-panel">
      <div className="canvas-pages-head">
        <h2 className="canvas-pages-title">Pages</h2>
        <span aria-hidden="true" className="canvas-pages-count">
          {pages.length}
        </span>
        {!controls.pageMenu ? null : (
          <ToolbarButton
            label="New page"
            icon="plus"
            className="h-7 min-w-7"
            disabledReason={blocked}
            onClick={onCreate}
          />
        )}
      </div>
      {pages.length === 0 ? (
        <div className="canvas-pages-empty">
          <p>One canvas, no pages yet. Pages keep a large design organized.</p>
          {!controls.pageMenu ? null : (
            <button type="button" className="canvas-page-action" disabled={readOnly} onClick={onCreate}>
              Organize in pages
            </button>
          )}
        </div>
      ) : (
        <ol className="canvas-pages-list">
          {pages.map((entry, index) => {
            const current = entry.id === currentId;
            const reason = removeBlocked(entry.id);
            return (
              <li key={entry.id}>
                <div className="canvas-page-line" data-active={current ? "true" : undefined}>
                  {renaming === entry.id ? (
                    <PageRename
                      name={entry.name}
                      onDone={(next) => {
                        setRenaming(null);
                        const trimmed = next?.trim() ?? "";
                        if (trimmed !== "" && trimmed !== entry.name) onRename(entry.id, trimmed);
                      }}
                    />
                  ) : (
                    <button
                      type="button"
                      className="canvas-page-row"
                      aria-current={current ? "true" : undefined}
                      onClick={() => onShow(entry.id)}
                      onDoubleClick={() => {
                        if (!readOnly) setRenaming(entry.id);
                      }}
                    >
                      <span className="canvas-page-name">{entry.name}</span>
                      <span className="canvas-page-count">{itemCount(entry.id)}</span>
                    </button>
                  )}
                  {!controls.pageMenu ? null : (
                    <DropdownMenu
                      label={`Actions for ${entry.name}`}
                      align="start"
                      side="right"
                      trigger={
                        <ToolbarButton label="Page actions" icon="more" className="canvas-page-more h-7 min-w-7" />
                      }
                    >
                      <DropdownMenuItem icon="pencil" disabled={readOnly} onSelect={() => setRenaming(entry.id)}>
                        Rename
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        icon="chev-up"
                        disabled={readOnly || index === 0}
                        onSelect={() => onMove(entry.id, -1)}
                      >
                        Move up
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        icon="chev"
                        disabled={readOnly || index === pages.length - 1}
                        onSelect={() => onMove(entry.id, 1)}
                      >
                        Move down
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        icon="trash"
                        danger
                        disabled={readOnly || reason !== null}
                        onSelect={() => onRemove(entry.id)}
                      >
                        Delete page
                      </DropdownMenuItem>
                      {reason === null || readOnly ? null : <p className="canvas-page-menu-note">{reason}</p>}
                    </DropdownMenu>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}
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
    </nav>
  );
}
