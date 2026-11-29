import { IconAction } from "@/components/ui/icon.tsx";

export function ZoomControl({
  zoomLevel,
  fitted,
  viewport,
  zoomAt,
  setFitted,
}: {
  zoomLevel: number;
  fitted: boolean;
  viewport: { w: number; h: number };
  zoomAt: (x: number, y: number, factor: number) => void;
  setFitted: (fitted: boolean) => void;
}) {
  return (
    <div role="group" aria-label="Canvas zoom" className="canvas-zoom">
      <IconAction icon="min" label="Zoom out" onClick={() => zoomAt(viewport.w / 2, viewport.h / 2, 0.8)} />
      <output aria-label="Zoom level">{zoomLevel}%</output>
      <IconAction icon="plus" label="Zoom in" onClick={() => zoomAt(viewport.w / 2, viewport.h / 2, 1.25)} />
      <IconAction icon="max" label="Fit surface" aria-pressed={fitted} onClick={() => setFitted(true)} />
    </div>
  );
}
