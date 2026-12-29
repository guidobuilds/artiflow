import type { Node as ProseMirrorNode } from "@tiptap/pm/model";

import { classifyDocumentHref } from "@artiflow/domain/document-links";
import { normalizeLinkHref } from "./doc-controls.ts";
import { findAnchorTarget } from "./link-navigation.ts";

export type DocLinkDestinationFailureReason = "invalid" | "missing-section";

export type DocLinkDestinationCheck =
  { ok: true; href: string } | { ok: false; reason: DocLinkDestinationFailureReason };

export const DOC_LINK_DESTINATION_MESSAGES: Record<DocLinkDestinationFailureReason, string> = {
  invalid: "Enter a valid link or a section such as #getting-started.",
  "missing-section": "Section not found in this document.",
};

export const docLinkDestinationMessage = (reason: DocLinkDestinationFailureReason): string =>
  DOC_LINK_DESTINATION_MESSAGES[reason];

const schemeOf = (href: string): string | null => /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(href)?.[1]?.toLowerCase() ?? null;

const isValidMailto = (href: string): boolean => {
  const colon = href.indexOf(":");
  const recipients = (href.slice(colon + 1).split("?")[0] ?? "").split(",");
  return recipients.every((recipient) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient.trim()));
};

const isValidHttpUrl = (href: string): boolean => {
  if (/^https?:\/\/[^/?#]+/i.exec(href) === null) return false;
  let parsed: URL;
  try {
    parsed = new URL(href);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  return parsed.hostname !== "";
};

const isValidExternal = (href: string): boolean => {
  const scheme = schemeOf(href);
  if (scheme === "mailto") return isValidMailto(href);
  if (scheme === "http" || scheme === "https") return isValidHttpUrl(href);
  return false;
};

export function checkDocLinkDestination(doc: ProseMirrorNode, raw: string): DocLinkDestinationCheck {
  const href = normalizeLinkHref(raw);
  if (href === null) return { ok: false, reason: "invalid" };
  const destination = classifyDocumentHref(href);
  if (destination === null) return { ok: false, reason: "invalid" };
  if (destination.kind === "anchor") {
    const fragment = destination.fragment ?? "";
    if (fragment === "") return { ok: false, reason: "invalid" };
    return findAnchorTarget(doc, fragment) === null ? { ok: false, reason: "missing-section" } : { ok: true, href };
  }
  if (destination.kind !== "external") return { ok: false, reason: "invalid" };
  if (!isValidExternal(destination.href)) return { ok: false, reason: "invalid" };
  return { ok: true, href };
}
