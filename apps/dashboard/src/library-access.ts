import { editsDocumentInApp, editsSceneInApp, presentsSlides } from "@artiflow/domain/kinds";

export type LibraryRowAccess = {
  readonly canShare: boolean;
  readonly canDelete: boolean;
  readonly canEdit: boolean;
  readonly ownerLabel: string;
};

export const libraryRowAccess = (input: { kind: string; owner?: string }): LibraryRowAccess => {
  const mine = input.owner === undefined;
  return {
    canShare: mine,
    canDelete: mine,
    canEdit: mine && (editsSceneInApp(input.kind) || editsDocumentInApp(input.kind)),
    ownerLabel: input.owner ?? "You",
  };
};

export type OpenSurface = "canvas" | "editor" | "deck" | "viewer";

export const openSurfaceOf = (kind: string): OpenSurface =>
  editsSceneInApp(kind) ? "canvas" : presentsSlides(kind) ? "deck" : editsDocumentInApp(kind) ? "editor" : "viewer";

export const openSurfaceHref = (kind: string, id: string): string | null => {
  const surface = openSurfaceOf(kind);
  if (surface === "canvas") return `/canvas/${encodeURIComponent(id)}`;
  if (surface === "deck") return `/deck/${encodeURIComponent(id)}`;
  if (surface === "editor") return `/edit/${encodeURIComponent(id)}`;
  return null;
};

export const ownArtifactOpenHref = (kind: string, id: string): string =>
  openSurfaceHref(kind, id) ?? `/artifact/${encodeURIComponent(id)}`;
