import type { SceneFrame } from "@artiflow/domain/scene";

import { fetchArtboardPick, type ArtboardPick } from "./artboard-source.ts";
import { artboardHtmlDigestOf } from "./interior-queue.ts";

export type ArtboardPreview = {
  readonly html: string;
  readonly htmlSha256: string | null;
  readonly revisionId: string | null;
};

export type ArtboardPreviewState =
  | { readonly status: "loading" }
  | { readonly status: "unavailable" }
  | { readonly status: "ready"; readonly preview: ArtboardPreview };

export const ARTBOARD_PREVIEW_LOADING: ArtboardPreviewState = { status: "loading" };
export const ARTBOARD_PREVIEW_UNAVAILABLE: ArtboardPreviewState = { status: "unavailable" };

export const artboardPreviewKeyOf = (designId: string, frame: SceneFrame, seq: number): string | null => {
  const source = frame.source;
  if (source === undefined) return null;
  return JSON.stringify([
    designId,
    frame.id,
    artboardHtmlDigestOf(frame) ?? source.revisionId,
    source.mode,
    frame.overrides ?? null,
    seq,
  ]);
};

export const artboardPreviewOf = (pick: ArtboardPick | null): ArtboardPreviewState =>
  pick === null
    ? ARTBOARD_PREVIEW_UNAVAILABLE
    : {
        status: "ready",
        preview: { html: pick.html, htmlSha256: pick.htmlSha256, revisionId: pick.revisionId },
      };

export const loadArtboardPreview = async (designId: string, frameId: string): Promise<ArtboardPreviewState> =>
  artboardPreviewOf(await fetchArtboardPick(designId, frameId));
