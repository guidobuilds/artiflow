import { designComponentsOf, designTokensOf, type DesignSystem } from "@artiflow/domain/design-system";
import { contentHash } from "@artiflow/domain/content-hash";
import { frameHtmlOf, frameSourceOf, type SceneFrame } from "@artiflow/domain/scene";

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

export const designSystemSignatureOf = (system: DesignSystem | undefined): string =>
  JSON.stringify([
    designTokensOf(system).map((token) => [token.id, token.kind, token.name, token.value]),
    designComponentsOf(system).map((component) => [component.id, component.name, component.entries]),
  ]);

export const artboardPreviewKeyOf = (
  designId: string,
  frame: SceneFrame,
  systemSignature = "",
  revisionId: string | null = null,
): string | null => {
  const html = frameHtmlOf(frame);
  if (html === null) return null;
  const content = artboardHtmlDigestOf(frame) ?? contentHash(html);
  const parts = [designId, frame.id, content, overridesSignatureOf(frame), systemSignature];
  if (revisionId !== null && revisionId !== "") parts.push(revisionId);
  return JSON.stringify(parts);
};

export const artboardRequestKeyOf = (key: string | null, savedVersion: string | null): string | null =>
  key === null || savedVersion === null ? key : JSON.stringify([key, savedVersion]);

export type PreviewSchedule = { readonly applied: string | null; readonly restart: boolean };

export const previewScheduleOf = (applied: string | null, incoming: string | null, held: boolean): PreviewSchedule => {
  if (held || incoming === null || incoming === applied) return { applied, restart: false };
  return { applied: incoming, restart: true };
};

const PREVIEW_RETRY_DELAYS = [1000, 2000, 4000, 8000] as const;

export const previewRetryDelayOf = (attempt: number): number | null => PREVIEW_RETRY_DELAYS[attempt] ?? null;

export type ArtboardPreviewExpectation = {
  readonly htmlSha256: string | null;
  readonly revisionId: string | null;
};

export const artboardPreviewExpectationOf = (
  frame: SceneFrame,
  liveDigest?: string | null,
): ArtboardPreviewExpectation | null => {
  const source = frameSourceOf(frame);
  if (source !== null) return { htmlSha256: null, revisionId: source.revisionId };
  const digest = liveDigest ?? artboardHtmlDigestOf(frame);
  return digest === undefined || digest === null || digest === "" ? null : { htmlSha256: digest, revisionId: null };
};

export const artboardPreviewIdentityMatchesOf = (
  actual: { readonly htmlSha256: string | null; readonly revisionId: string | null },
  expected: ArtboardPreviewExpectation,
): boolean => {
  if (expected.revisionId !== null) return actual.revisionId === expected.revisionId;
  return expected.htmlSha256 !== null && actual.htmlSha256 === expected.htmlSha256;
};

export const artboardPreviewMatchesOf = (preview: ArtboardPreview, expected: ArtboardPreviewExpectation): boolean =>
  artboardPreviewIdentityMatchesOf(preview, expected);

export const artboardPreviewOf = (pick: ArtboardPick | null): ArtboardPreviewState =>
  pick === null
    ? ARTBOARD_PREVIEW_UNAVAILABLE
    : {
        status: "ready",
        preview: { html: pick.html, htmlSha256: pick.htmlSha256, revisionId: pick.revisionId },
      };

export type ArtboardPreviewRequester = (
  designId: string,
  frameId: string,
  revisionId?: string | null,
) => Promise<ArtboardPreviewState>;

export const loadArtboardPreview: ArtboardPreviewRequester = async (designId, frameId) =>
  artboardPreviewOf(await fetchArtboardPick(designId, frameId));

export const loadPublishedArtboardPreview: ArtboardPreviewRequester = async (designId, frameId, revisionId) =>
  artboardPreviewOf(await fetchArtboardPick(designId, frameId, true, revisionId));

export type ArtboardPreviewCache = {
  readonly request: (
    key: string,
    designId: string,
    frameId: string,
    revisionId?: string | null,
    expected?: ArtboardPreviewExpectation | null,
  ) => Promise<ArtboardPreviewState>;
  readonly retained: () => number;
};

export const createArtboardPreviewCache = (
  requester: ArtboardPreviewRequester = loadArtboardPreview,
  limit = 240,
): ArtboardPreviewCache => {
  const settled = new Map<string, ArtboardPreviewState>();
  const inFlight = new Map<string, Promise<ArtboardPreviewState>>();
  const retain = (key: string, state: ArtboardPreviewState) => {
    settled.delete(key);
    settled.set(key, state);
    for (const oldest of settled.keys()) {
      if (settled.size <= limit) break;
      settled.delete(oldest);
    }
  };
  const verified = (
    key: string,
    state: ArtboardPreviewState,
    expected: ArtboardPreviewExpectation | null | undefined,
  ): ArtboardPreviewState => {
    if (expected === undefined) return state;
    if (expected !== null && state.status === "ready" && artboardPreviewMatchesOf(state.preview, expected))
      return state;
    settled.delete(key);
    return ARTBOARD_PREVIEW_UNAVAILABLE;
  };
  const request = (
    key: string,
    designId: string,
    frameId: string,
    revisionId?: string | null,
    expected?: ArtboardPreviewExpectation | null,
  ): Promise<ArtboardPreviewState> => {
    const known = settled.get(key);
    if (known !== undefined) {
      const checked = verified(key, known, expected);
      if (checked !== ARTBOARD_PREVIEW_UNAVAILABLE) {
        retain(key, known);
        return Promise.resolve(known);
      }
      if (expected === undefined) return Promise.resolve(known);
    }
    const running = inFlight.get(key);
    if (running !== undefined) return running.then((state) => verified(key, state, expected));
    const next = requester(designId, frameId, revisionId).then(
      (state) => {
        inFlight.delete(key);
        if (state.status === "ready") retain(key, state);
        return state;
      },
      (error: unknown) => {
        inFlight.delete(key);
        throw error;
      },
    );
    inFlight.set(key, next);
    return next.then((state) => verified(key, state, expected));
  };
  return { request, retained: () => settled.size };
};

export const artboardPreviews = createArtboardPreviewCache();

export const publishedArtboardPreviews = createArtboardPreviewCache(loadPublishedArtboardPreview);
