import { createHash } from "node:crypto";

import * as markup from "./artboard-markup.ts";
import type {
  ArtboardDigest,
  ArtboardDocument,
  ArtboardEdit,
  ArtboardIdentity,
  ArtboardIdentityOverrides,
  ArtboardWrite,
} from "./artboard-markup.ts";

const sha256 = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

export {
  ARTBOARD_MAX_ATTRIBUTE_VALUE,
  applyStyleDeclarations,
  artboardAttributeOf,
  artboardElementAt,
  decodeArtboardText,
  escapeArtboardAttribute,
  parseArtboardDocument,
  splitStyleDeclarations,
  type ArtboardAttribute,
  type ArtboardAttributeOverrides,
  type ArtboardChange,
  type ArtboardDigest,
  type ArtboardDocument,
  type ArtboardEdit,
  type ArtboardElement,
  type ArtboardIdentity,
  type ArtboardIdentityOverrides,
  type ArtboardItem,
  type ArtboardMarkup,
  type ArtboardRejection,
  type ArtboardText,
  type ArtboardWrite,
} from "./artboard-markup.ts";

export const artboardIdentityOf = (
  document: ArtboardDocument,
  digest: ArtboardDigest = sha256,
  overrides?: ArtboardIdentityOverrides,
): ArtboardIdentity => markup.artboardIdentityOf(document, digest, overrides);

export const artboardDigestOf = (text: string): string => sha256(text);

export function serializeArtboardLive(
  source: string,
  edits: readonly ArtboardEdit[] = [],
  options: { digest?: ArtboardDigest } = {},
): ArtboardWrite {
  return markup.serializeArtboardLive(source, edits, { ...options, digest: options.digest ?? sha256 });
}
