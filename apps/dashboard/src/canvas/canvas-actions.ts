import type { ArtifactCapabilities } from "../lib/editor-freshness.ts";

export type CanvasActions = { readonly share: boolean; readonly delete: boolean };

export const canvasActionsOf = (capabilities: ArtifactCapabilities | null | undefined): CanvasActions => ({
  share: capabilities?.share === true,
  delete: capabilities?.delete === true,
});
