import type { SceneOutcome } from "./scene/scene-handlers.ts";

export type ViewerLinkRequest = {
  link: string;
  ownerId: string;
  viewerUrl?: (artifactId: string) => string;
};

export type ViewerLinkTarget = {
  view: string | null;
  width: number | null;
  frame: { id: string; name: string } | null;
  page: { id: string; name: string } | null;
};

export type ViewerLinkMissing = "artboard" | "page" | null;

export type ViewerLinkValue = {
  artifactId: string;
  title: string | null;
  kind: string;
  revisionId: string;
  revisionNumber: number;
  pinnedRevision: boolean;
  url?: string;
  link: string;
  target: ViewerLinkTarget | null;
  missing: ViewerLinkMissing;
};

export type ViewerLinkHandler = (request: ViewerLinkRequest) => Promise<SceneOutcome<ViewerLinkValue>>;
