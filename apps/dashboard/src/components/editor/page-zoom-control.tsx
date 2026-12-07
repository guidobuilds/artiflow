import { IconAction } from "@/components/ui/icon.tsx";

import { PAGE_ZOOM_DEFAULT, canZoomIn, canZoomOut, nextPageZoom, pageZoomLabel } from "@/document-page.ts";

export function PageZoomControl({ zoom, onChange }: { zoom: number; onChange: (zoom: number) => void }) {
  return (
    <div role="group" aria-label="Page zoom" className="editor-zoom">
      <IconAction
        icon="minus"
        label="Zoom out"
        disabled={!canZoomOut(zoom)}
        onClick={() => onChange(nextPageZoom(zoom, -1))}
      />
      <button
        type="button"
        className="editor-zoom-value"
        title="Reset page zoom"
        aria-label={`Reset page zoom (${pageZoomLabel(zoom)})`}
        onClick={() => onChange(PAGE_ZOOM_DEFAULT)}
      >
        {pageZoomLabel(zoom)}
      </button>
      <IconAction
        icon="plus"
        label="Zoom in"
        disabled={!canZoomIn(zoom)}
        onClick={() => onChange(nextPageZoom(zoom, 1))}
      />
    </div>
  );
}
