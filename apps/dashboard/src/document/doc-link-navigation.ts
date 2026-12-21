import { documentLinkNavigation } from "../components/editor/document-link-navigation.ts";
import { classifyDocumentHref, normalizePastedHref } from "@artiflow/domain/document-links";

export const DOC_LINK_TARGET = "_blank";
export const DOC_LINK_REL = "noopener noreferrer nofollow";

export function safeDocLinkHref(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  return normalizePastedHref(raw);
}

export function docLinkHrefAllowed(raw: unknown): boolean {
  return typeof raw === "string" && classifyDocumentHref(raw) !== null;
}

export function docLinkNavigation(options: { editable: () => boolean }) {
  return documentLinkNavigation(options);
}
