export const PAGE_ZOOM_KEY = "artiflow:document-page-zoom";
export const PAGE_VIEW_ZOOM_KEY = "artiflow:view-page-zoom";
export const PAGE_ZOOM_MIN = 0.8;
export const PAGE_ZOOM_MAX = 1.6;
export const PAGE_ZOOM_STEP = 0.1;
export const PAGE_ZOOM_DEFAULT = 1;

type Reader = { getItem(key: string): string | null };
type Writer = { setItem(key: string, value: string): void };

export type PageZoomStorage = Reader & Writer;

export function clampPageZoom(value: number): number {
  if (!Number.isFinite(value)) return PAGE_ZOOM_DEFAULT;
  const bounded = Math.min(PAGE_ZOOM_MAX, Math.max(PAGE_ZOOM_MIN, value));
  return Math.round(bounded * 100) / 100;
}

export function nextPageZoom(current: number, direction: -1 | 1): number {
  return clampPageZoom(clampPageZoom(current) + direction * PAGE_ZOOM_STEP);
}

export function pageZoomLabel(zoom: number): string {
  return `${Math.round(clampPageZoom(zoom) * 100)}%`;
}

export function parsePageZoom(stored: string | null): number {
  if (stored === null) return PAGE_ZOOM_DEFAULT;
  const trimmed = stored.trim();
  if (trimmed === "") return PAGE_ZOOM_DEFAULT;
  const value = Number(trimmed);
  return Number.isFinite(value) ? clampPageZoom(value) : PAGE_ZOOM_DEFAULT;
}

export function readPageZoom(storage: Reader | null | undefined, key: string = PAGE_ZOOM_KEY): number {
  try {
    return parsePageZoom(storage?.getItem(key) ?? null);
  } catch {
    return PAGE_ZOOM_DEFAULT;
  }
}

export function writePageZoom(storage: Writer | null | undefined, zoom: number, key: string = PAGE_ZOOM_KEY): boolean {
  try {
    storage?.setItem(key, String(clampPageZoom(zoom)));
    return true;
  } catch {
    return false;
  }
}

export function browserPageZoomStorage(): PageZoomStorage | null {
  try {
    return (globalThis as { localStorage?: PageZoomStorage }).localStorage ?? null;
  } catch {
    return null;
  }
}

export const canZoomOut = (zoom: number): boolean => clampPageZoom(zoom) > PAGE_ZOOM_MIN;

export const canZoomIn = (zoom: number): boolean => clampPageZoom(zoom) < PAGE_ZOOM_MAX;

export const PAGE_ZOOM_COLUMN = 660;
export const PAGE_ZOOM_STAGE_PADDING = 48;
export const PAGE_ZOOM_OUT_BLOCKED = "This is the smallest size";
export const PAGE_ZOOM_IN_BLOCKED = "This is the largest size";

export function zoomStepBlockedReason(zoom: number, direction: -1 | 1): string | null {
  if (direction === -1) return canZoomOut(zoom) ? null : PAGE_ZOOM_OUT_BLOCKED;
  return canZoomIn(zoom) ? null : PAGE_ZOOM_IN_BLOCKED;
}

export function fitPageZoom(stageWidth: number): number {
  const available = stageWidth - PAGE_ZOOM_STAGE_PADDING;
  if (!Number.isFinite(available) || available <= 0) return PAGE_ZOOM_MIN;
  const steps = Math.floor((available / PAGE_ZOOM_COLUMN - PAGE_ZOOM_MIN) / PAGE_ZOOM_STEP + 1e-9);
  return clampPageZoom(PAGE_ZOOM_MIN + Math.max(0, steps) * PAGE_ZOOM_STEP);
}
