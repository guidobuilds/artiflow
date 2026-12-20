import { documentLinkNavigation } from "../components/editor/document-link-navigation.ts";
import { classifyDocumentHref, normalizePastedHref } from "@artiflow/domain/document-links";

export const DOC_V2_LINK_TARGET = "_blank";
export const DOC_V2_LINK_REL = "noopener noreferrer nofollow";

export function safeDocV2LinkHref(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  return normalizePastedHref(raw);
}

export function docV2LinkHrefAllowed(raw: unknown): boolean {
  return typeof raw === "string" && classifyDocumentHref(raw) !== null;
}

export function docV2LinkNavigation(options: { editable: () => boolean }) {
  return documentLinkNavigation(options);
}
