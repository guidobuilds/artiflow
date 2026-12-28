import { useEffect, useRef } from "react";

import type { SceneFrame } from "@artiflow/domain/scene";

import type { CanvasRoute } from "../../lib/route-search.ts";
import type { canvasAddressOf } from "../canvas-address.ts";
import type { CanvasView } from "./useCanvasView.ts";
import type { useViewport } from "./useViewport.ts";

export function useAddressCentering({
  route,
  comparing,
  address,
  frame,
  viewport,
  viewportBox,
  setActivePage,
  setActiveFrame,
  setArtboardSelected,
}: {
  route: CanvasRoute;
  comparing: boolean;
  address: ReturnType<typeof canvasAddressOf>;
  frame: SceneFrame | null;
  viewport: ReturnType<typeof useViewport>;
  viewportBox: ReturnType<typeof useViewport>["viewport"];
  setActivePage: CanvasView["setActivePage"];
  setActiveFrame: CanvasView["setActiveFrame"];
  setArtboardSelected: CanvasView["setArtboardSelected"];
}): void {
  const centeredFor = useRef<string | null>(null);
  useEffect(() => {
    if (address.pageId !== null) setActivePage(address.pageId);
    if (!comparing && address.frameId !== null) {
      setActiveFrame(address.frameId);
      setArtboardSelected(address.frameId);
    }
  }, [address.frameId, address.pageId, comparing, setActiveFrame, setActivePage, setArtboardSelected]);
  const centerOnFrame = viewport.centerOn;
  useEffect(() => {
    if (route.view !== "canvas" || comparing || address.frameId === null) {
      centeredFor.current = null;
      return;
    }
    if (centeredFor.current === address.frameId) return;
    if (viewportBox.w === 0 || frame?.id !== address.frameId) return;
    centerOnFrame(address.frameId);
    centeredFor.current = address.frameId;
  }, [address.frameId, centerOnFrame, comparing, frame?.id, route.view, viewportBox.w, viewportBox.h]);
}
