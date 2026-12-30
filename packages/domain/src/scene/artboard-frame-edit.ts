import { createHash } from "node:crypto";

import { applyArtboardOps } from "./artboard-ops.ts";
import { artboardOpsFailureOf, type ArtboardOp, type ArtboardOpRejection } from "./artboard-edits.ts";
import { SCENE_HTML_DIGEST_PATTERN } from "./scene-overrides.ts";

const sceneArtboardDigest = (html: string): string => createHash("sha256").update(html, "utf8").digest("hex");

export type ArtboardFrameEditRefusal =
  | { readonly error: "invalid_html_digest" }
  | { readonly error: "stale_artboard"; readonly currentHtmlDigest: string }
  | { readonly error: "edit_rejected"; readonly rejection: ArtboardOpRejection }
  | { readonly error: "too_large"; readonly maxBytes: number };

export type ArtboardFrameEdit =
  | {
      readonly ok: true;
      readonly html: string;
      readonly htmlDigest: string;
      readonly applied: number;
      readonly changed: boolean;
    }
  | { readonly ok: false; readonly refusal: ArtboardFrameEditRefusal };

export type ArtboardFrameEditInput = {
  readonly html: string;
  readonly expectedHtmlDigest: string;
  readonly ops: unknown;
  readonly maxBytes: number;
  readonly digest?: (html: string) => string;
};

export function editArtboardHtml(input: ArtboardFrameEditInput): ArtboardFrameEdit {
  const digest = input.digest ?? sceneArtboardDigest;
  if (!SCENE_HTML_DIGEST_PATTERN.test(input.expectedHtmlDigest))
    return { ok: false, refusal: { error: "invalid_html_digest" } };
  const currentHtmlDigest = digest(input.html);
  if (input.expectedHtmlDigest !== currentHtmlDigest)
    return { ok: false, refusal: { error: "stale_artboard", currentHtmlDigest } };
  const invalid = artboardOpsFailureOf(input.ops);
  if (invalid !== null) return { ok: false, refusal: { error: "edit_rejected", rejection: invalid } };
  const written = applyArtboardOps(input.html, input.ops as readonly ArtboardOp[], {
    maxBytes: input.maxBytes,
    digest,
  });
  if (written.rejection !== null) {
    if (written.rejection.kind === "result" && written.rejection.reason === "too-large")
      return { ok: false, refusal: { error: "too_large", maxBytes: input.maxBytes } };
    return { ok: false, refusal: { error: "edit_rejected", rejection: written.rejection } };
  }
  const changed = written.html !== input.html;
  return {
    ok: true,
    html: changed ? written.html : input.html,
    htmlDigest: changed ? digest(written.html) : currentHtmlDigest,
    applied: written.applied,
    changed,
  };
}
