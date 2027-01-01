import type { AccessReason } from "@artiflow/domain/artifact-access";

export type EmbedState = "ready" | "login" | "missing" | "denied" | "error";

const EMBED_STATES: Record<AccessReason, EmbedState> = {
  login: "login",
  expired: "login",
  denied: "denied",
  removed: "denied",
  missing: "missing",
  version: "missing",
  link: "missing",
  server: "error",
  net: "error",
};

export const embedStateOf = (reason: AccessReason): EmbedState => EMBED_STATES[reason];

export const embedPageTitle = (state: EmbedState): string => `Artiflow viewer: ${state}`;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HEX_SHA256_PATTERN = /^[0-9a-f]{64}$/;

export type EmbedRevision = {
  readonly id?: string | null;
  readonly number?: number | null;
  readonly sha256?: string | null;
  readonly current?: boolean;
};

const embedRevisionAttribute = (revision: EmbedRevision | null | undefined): string => {
  if (revision === null || revision === undefined || revision.current !== true) return "";
  const { id, number, sha256 } = revision;
  if (typeof id !== "string" || !UUID_PATTERN.test(id)) return "";
  if (typeof number !== "number" || !Number.isInteger(number) || number <= 0) return "";
  if (typeof sha256 !== "string" || !HEX_SHA256_PATTERN.test(sha256)) return "";
  return ` data-embed-revision="${id} ${number} ${sha256}"`;
};

export const embedAttributes = (
  state: EmbedState,
  artifactId?: string | null,
  revision?: EmbedRevision | null,
): string =>
  ` data-embed-state="${state}"${
    typeof artifactId === "string" && UUID_PATTERN.test(artifactId) ? ` data-embed-artifact="${artifactId}"` : ""
  }${state === "ready" ? embedRevisionAttribute(revision) : ""}`;

export const embedLinkScript = (): string => `(() => {
  const hasClass = (element, name) => {
    const list = element.classList;
    if (list !== null && typeof list === "object" && typeof list.contains === "function")
      return list.contains(name) === true;
    const attr = typeof element.getAttribute === "function" ? element.getAttribute("class") : null;
    const value = typeof attr === "string" ? attr : typeof element.className === "string" ? element.className : "";
    return (" " + value + " ").indexOf(" " + name + " ") !== -1;
  };
  const handle = (event) => {
    if (typeof window === "undefined" || window.opencode === null || typeof window.opencode !== "object") return;
    if (event.button !== 0 && event.button !== 1) return;
    const target = event.target;
    if (target === null || typeof target !== "object" || typeof target.closest !== "function") return;
    const anchor = target.closest("a[href]");
    if (anchor === null) return;
    let url;
    try {
      url = new URL(anchor.getAttribute("href"), location.href);
    } catch (error) {
      event.preventDefault();
      return;
    }
    if (
      url.origin === location.origin &&
      url.pathname === location.pathname &&
      url.search === location.search &&
      url.hash !== location.hash
    )
      return;
    if (
      url.origin === location.origin &&
      url.pathname === location.pathname &&
      location.pathname.startsWith("/artifact/") &&
      !hasClass(anchor, "vembed-open")
    ) {
      event.preventDefault();
      url.searchParams.set("embed", "1");
      location.assign(url.href);
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (url.protocol === "http:" || url.protocol === "https:" || url.protocol === "mailto:") {
      if (url.origin === location.origin) url.searchParams.delete("embed");
      document.documentElement.setAttribute("data-embed-open", url.href);
    }
  };
  document.addEventListener("click", handle, true);
  document.addEventListener("auxclick", handle, true);
})()`;
