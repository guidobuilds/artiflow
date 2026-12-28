export type DocumentLinkKind = "external" | "anchor" | "relative";

export type DocumentLinkDestination = {
  kind: DocumentLinkKind;
  href: string;
  fragment?: string;
};

const hasControlCharacter = (value: string): boolean => {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
};
const DOMAIN_LIKE =
  /^(?:www\.)?[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+(?::\d+)?(?:[/?#][^\s]*)?$/;
const RELATIVE_LIKE = /^[A-Za-z0-9._~\-/%#?=&+@]+$/;

const looksLikeDomain = (href: string): boolean => {
  if (!DOMAIN_LIKE.test(href)) return false;
  const host = href.split(/[/?#]/, 1)[0] ?? "";
  const withoutPort = host.replace(/:\d+$/, "");
  const labels = withoutPort.split(".");
  const last = labels[labels.length - 1] ?? "";
  return labels.length >= 2 && /^[A-Za-z]{2,}$/.test(last);
};

const safeRawHref = (raw: string): string | null => {
  const href = raw.trim();
  if (
    href === "" ||
    href.length > 2048 ||
    /\s/.test(href) ||
    href.includes("\\") ||
    href.startsWith("//") ||
    hasControlCharacter(href)
  ) {
    return null;
  }
  return href;
};

export function normalizePastedHref(raw: string): string | null {
  const href = safeRawHref(raw);
  if (href === null) return null;
  const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(href);
  if (scheme !== null) {
    const name = (scheme[1] ?? "").toLowerCase();
    if (name === "http" || name === "https" || name === "mailto") return href;
    return null;
  }
  if (
    href.startsWith("/") ||
    href.startsWith("#") ||
    href.startsWith("?") ||
    href.startsWith("./") ||
    href.startsWith("../")
  ) {
    return href;
  }
  if (looksLikeDomain(href)) return `https://${href}`;
  if (RELATIVE_LIKE.test(href)) return href;
  return null;
}

export function classifyDocumentHref(raw: string): DocumentLinkDestination | null {
  const href = safeRawHref(raw);
  if (href === null) return null;
  const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(href);
  if (scheme !== null) {
    const name = (scheme[1] ?? "").toLowerCase();
    if (name === "http" || name === "https" || name === "mailto") return { kind: "external", href };
    return null;
  }
  if (href.startsWith("#")) {
    const rawFragment = href.slice(1);
    let fragment = rawFragment;
    try {
      fragment = decodeURIComponent(rawFragment);
    } catch {
      fragment = rawFragment;
    }
    return { kind: "anchor", href, fragment: fragment.toLowerCase() };
  }
  if (looksLikeDomain(href)) return { kind: "external", href: `https://${href}` };
  if (
    href.startsWith("/") ||
    href.startsWith("./") ||
    href.startsWith("../") ||
    href.startsWith("?") ||
    RELATIVE_LIKE.test(href)
  ) {
    return { kind: "relative", href };
  }
  return null;
}

export function headingSlug(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, "")
    .replace(/\s+/g, "-");
}

export function isAllowedDocumentHref(raw: string): boolean {
  return classifyDocumentHref(raw) !== null;
}
