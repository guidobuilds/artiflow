import { frameHtmlOf, type SceneFrame } from "@artiflow/domain/scene";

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

const overridesSignatureOf = (frame: SceneFrame): string => {
  const overrides = (frame as { overrides?: unknown }).overrides;
  return overrides === undefined ? "" : JSON.stringify(overrides);
};

export const artboardPreviewKeyOf = (designId: string, frame: SceneFrame, seq: number): string | null => {
  const html = frameHtmlOf(frame);
  if (html === null) return null;
  const content = artboardHtmlDigestOf(frame) ?? html.length;
  return JSON.stringify([designId, frame.id, content, overridesSignatureOf(frame), seq]);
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
