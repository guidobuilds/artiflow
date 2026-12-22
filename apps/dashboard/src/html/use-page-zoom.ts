import { useCallback, useRef, useState } from "react";

import {
  PAGE_VIEW_ZOOM_KEY,
  PAGE_ZOOM_DEFAULT,
  browserPageZoomStorage,
  clampPageZoom,
  readPageZoom,
  writePageZoom,
} from "@/lib/document-page.ts";

export function usePageZoom() {
  const zoomStorage = useRef(browserPageZoomStorage());
  const [pageZoom, setPageZoom] = useState(() => readPageZoom(zoomStorage.current, PAGE_VIEW_ZOOM_KEY));
  const changeZoom = useCallback((next: number) => {
    const clamped = clampPageZoom(next);
    setPageZoom(clamped);
    writePageZoom(zoomStorage.current, clamped, PAGE_VIEW_ZOOM_KEY);
  }, []);
  const fitZoom = useCallback(() => changeZoom(PAGE_ZOOM_DEFAULT), [changeZoom]);

  return { pageZoom, changeZoom, fitZoom };
}
