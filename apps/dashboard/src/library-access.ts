import { editsDocumentInApp, editsSceneInApp, presentsSlides, rendersSandboxedHtml } from "@artiflow/domain/kinds";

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

export type OpenSurface = "canvas" | "editor" | "deck" | "view" | "viewer";

export const openSurfaceOf = (kind: string): OpenSurface =>
  editsSceneInApp(kind)
    ? "canvas"
    : presentsSlides(kind)
      ? "deck"
      : editsDocumentInApp(kind)
        ? "editor"
        : rendersSandboxedHtml(kind)
          ? "view"
          : "viewer";

export const openSurfaceHref = (kind: string, id: string): string | null => {
  const surface = openSurfaceOf(kind);
  const encoded = encodeURIComponent(id);
  if (surface === "canvas") return `/canvas/${encoded}`;
  if (surface === "deck") return `/deck/${encoded}`;
  if (surface === "editor") return `/edit/${encoded}`;
  if (surface === "view") return `/view/${encoded}`;
  return null;
};

export const ownArtifactOpenHref = (kind: string, id: string): string =>
  openSurfaceHref(kind, id) ?? `/artifact/${encodeURIComponent(id)}`;
