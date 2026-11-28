export type ArtboardView = { readonly frameId: string | null; readonly pageId: string | null };

export type ArtboardInteraction = { readonly frameId: string; readonly pageId: string | null };

const sameView = (interaction: ArtboardInteraction, view: ArtboardView): boolean =>
  interaction.frameId === view.frameId && interaction.pageId === view.pageId;

export const interactionToggle = (
  current: ArtboardInteraction | null,
  view: ArtboardView,
): ArtboardInteraction | null => {
  if (view.frameId === null) return null;
  if (current !== null && sameView(current, view)) return null;
  return { frameId: view.frameId, pageId: view.pageId };
};

export const interactionHeldOn = (
  current: ArtboardInteraction | null,
  view: ArtboardView,
): ArtboardInteraction | null => (current !== null && sameView(current, view) ? current : null);

export const frameIsInteractive = (current: ArtboardInteraction | null, frameId: string): boolean =>
  current !== null && current.frameId === frameId;

export const selectionLeavesInteraction = (current: ArtboardInteraction | null, frameId: string): boolean =>
  current !== null && current.frameId !== frameId;
