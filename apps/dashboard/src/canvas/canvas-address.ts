type AddressScene = {
  frames: readonly { id: string; page?: string }[];
  pages?: readonly { id: string }[];
};

export function canvasAddressOf(
  scene: AddressScene,
  link: { frame: string | null; page: string | null },
): { pageId: string | null; frameId: string | null } {
  const pages = scene.pages ?? [];
  const frame = link.frame === null ? undefined : scene.frames.find((entry) => entry.id === link.frame);
  const pageKnown = link.page !== null && pages.some((page) => page.id === link.page);
  const pageId = frame !== undefined ? (frame.page ?? pages[0]?.id ?? null) : pageKnown ? link.page : null;
  return { pageId, frameId: frame?.id ?? null };
}

export function frameCenterPan(input: {
  viewport: { w: number; h: number };
  scale: number;
  placement: { x: number; y: number };
  frame: { w: number; h: number };
}): { x: number; y: number } {
  const scale = input.scale === 0 ? 1 : input.scale;
  return {
    x: Math.round(input.viewport.w / 2 - (input.placement.x + input.frame.w / 2) * scale),
    y: Math.round(input.viewport.h / 2 - (input.placement.y + input.frame.h / 2) * scale),
  };
}
