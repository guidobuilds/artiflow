import { sceneArtboardDigest } from "@artiflow/domain/scene-artboard";

import { artboardPickPage } from "../../apps/api/src/viewer/artboard-pick.ts";

export type PickBodyInput = {
  readonly frameId: string;
  readonly html: string;
  readonly artifactId?: string;
  readonly revisionId?: string | null;
  readonly htmlSha256?: string | null;
  readonly nonce?: string;
  readonly design?: string;
  readonly overrides?: Parameters<typeof artboardPickPage>[1];
};

export const pickHtmlOf = (html: string, nonce = "nonce-1", design = ""): string =>
  artboardPickPage({ kind: "ready", html, revisionNumber: null, origin: null }, [], nonce, design);

export const pickBodyOf = (input: PickBodyInput) => {
  const nonce = input.nonce ?? "nonce-1";
  return {
    artifactId: input.artifactId ?? "pick-artifact",
    frameId: input.frameId,
    revisionId: input.revisionId ?? null,
    htmlSha256: input.htmlSha256 === undefined ? sceneArtboardDigest(input.html) : input.htmlSha256,
    nonce,
    html: artboardPickPage(
      { kind: "ready", html: input.html, revisionNumber: null, origin: null },
      input.overrides ?? [],
      nonce,
      input.design ?? "",
    ),
  };
};
