export const ACCESS_REASONS = [
  "login",
  "denied",
  "missing",
  "version",
  "link",
  "server",
  "net",
  "expired",
  "removed",
] as const;

export type AccessReason = (typeof ACCESS_REASONS)[number];

export type AccessIcon = "lock" | "shield" | "search" | "history" | "link" | "alert" | "offline";

export type AccessActionKind = "sign-in" | "switch-account" | "go-library" | "open-current" | "try-again";

export type AccessAction = {
  readonly kind: AccessActionKind;
  readonly label: string;
};

export type AccessScreen = {
  readonly reason: AccessReason;
  readonly icon: AccessIcon;
  readonly iconPath: string;
  readonly title: string;
  readonly text: string;
  readonly actions: readonly AccessAction[];
};

export type AccessScreenOptions = {
  readonly email?: string | null;
  readonly versionNumber?: number | null;
};

export type AccessViewState = "closed" | "open";
export type AccessProbe = "allowed" | "denied" | "missing";

export type AccessFailureDecision =
  { readonly kind: "screen"; readonly reason: AccessReason } | { readonly kind: "ask" } | { readonly kind: "keep" };

const ICON_PATHS: Record<AccessIcon, string> = {
  lock: "M5 10.5h14v10h-14z M8 10.5V8a4 4 0 0 1 8 0v2.5",
  shield: "M12 3 4.5 6v5.5c0 4.6 3.1 8.3 7.5 9.5 4.4-1.2 7.5-4.9 7.5-9.5V6L12 3z",
  search: "M4.5 11a6.5 6.5 0 1 0 13 0a6.5 6.5 0 1 0 -13 0z M20 20l-4.2-4.2",
  history: "M3 4v6h6M3 10a9 9 0 1 1 1 8M12 7v5l3 2",
  link: "M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1",
  alert: "M3 12a9 9 0 1 0 18 0a9 9 0 1 0 -18 0z M12 7.5v5M12 16v.01",
  offline: "M4 4l16 16M7 18a4 4 0 0 1-.5-8M10 6a6 6 0 0 1 8 3.500 4.200 4.200 0 0 1 2 6.500",
};

const signIn: AccessAction = { kind: "sign-in", label: "Sign in" };
const switchAccount: AccessAction = { kind: "switch-account", label: "Switch account" };
const goToLibrary: AccessAction = { kind: "go-library", label: "Go to library" };
const openCurrent: AccessAction = { kind: "open-current", label: "Open the current version" };
const tryAgain: AccessAction = { kind: "try-again", label: "Try again" };

const deniedText = (email: string | null | undefined): string => {
  const address = email?.trim() ?? "";
  return address === ""
    ? "You’re signed in. Ask whoever sent you the link to share it with this account."
    : `You’re signed in as ${address}. Ask whoever sent you the link to share it with this account.`;
};

const versionText = (versionNumber: number | null | undefined): string =>
  typeof versionNumber === "number" && Number.isInteger(versionNumber) && versionNumber > 0
    ? `The artifact still exists. Version ${versionNumber} doesn’t.`
    : "The artifact still exists. That version doesn’t.";

const DEFINITIONS: Record<
  AccessReason,
  {
    readonly icon: AccessIcon;
    readonly title: string;
    readonly text: (options: AccessScreenOptions) => string;
    readonly actions: readonly AccessAction[];
  }
> = {
  login: {
    icon: "lock",
    title: "Sign in to open this",
    text: () => "You’ll come straight back here.",
    actions: [signIn],
  },
  denied: {
    icon: "shield",
    title: "You don’t have access",
    text: (options) => deniedText(options.email),
    actions: [switchAccount, goToLibrary],
  },
  missing: {
    icon: "search",
    title: "This artifact doesn’t exist",
    text: () => "The link may be mistyped, or the artifact was deleted.",
    actions: [goToLibrary],
  },
  version: {
    icon: "history",
    title: "That version doesn’t exist",
    text: (options) => versionText(options.versionNumber),
    actions: [openCurrent, goToLibrary],
  },
  link: {
    icon: "link",
    title: "This link was turned off",
    text: () => "Ask whoever sent it for a new one. If it’s shared with your account, sign in.",
    actions: [signIn],
  },
  server: {
    icon: "alert",
    title: "Something broke on our side",
    text: () => "Nothing was lost. Try again in a moment.",
    actions: [tryAgain, goToLibrary],
  },
  net: {
    icon: "offline",
    title: "You’re offline",
    text: () => "This will open by itself when the connection is back.",
    actions: [tryAgain],
  },
  expired: {
    icon: "lock",
    title: "Your session ended",
    text: () => "Sign in again to pick up where you left off.",
    actions: [signIn],
  },
  removed: {
    icon: "shield",
    title: "You no longer have access",
    text: () => "The owner changed who can open this.",
    actions: [goToLibrary],
  },
};

export function accessScreenOf(reason: AccessReason, options: AccessScreenOptions = {}): AccessScreen {
  const definition = DEFINITIONS[reason];
  return {
    reason,
    icon: definition.icon,
    iconPath: ICON_PATHS[definition.icon],
    title: definition.title,
    text: definition.text(options),
    actions: definition.actions,
  };
}

const SCREEN = (reason: AccessReason): AccessFailureDecision => ({ kind: "screen", reason });
const isRefusal = (code: string): boolean =>
  code === "not_found" || code === "forbidden" || code === "http_404" || code === "http_403";
const isServerFailure = (code: string): boolean =>
  /^http_5\d\d$/.test(code) || code === "artifact_unavailable" || code === "unreadable_answer";

export function accessFailureOf(input: {
  readonly code: string;
  readonly state: AccessViewState;
  readonly access?: AccessProbe;
}): AccessFailureDecision {
  const closed = input.state === "closed";
  if (input.code === "unauthorized") return SCREEN(closed ? "login" : "expired");
  if (input.code === "network") return closed ? SCREEN("net") : { kind: "keep" };
  if (input.code === "revision_not_found" || input.code === "version_missing") return SCREEN("version");
  if (isRefusal(input.code)) {
    if (input.access === undefined) return { kind: "ask" };
    if (input.access === "missing") return SCREEN("missing");
    if (input.access === "denied") return SCREEN(closed ? "denied" : "removed");
    return closed ? SCREEN("server") : { kind: "keep" };
  }
  if (isServerFailure(input.code)) return closed ? SCREEN("server") : { kind: "keep" };
  return closed ? SCREEN("server") : { kind: "keep" };
}

export function accessFailureKeepsOpenView(code: string): boolean {
  return accessFailureOf({ code, state: "open" }).kind === "keep";
}

export function acceptsHtml(accept: string | undefined): boolean {
  if (accept === undefined) return false;
  return accept.split(",").some((part) => part.split(";")[0]?.trim().toLowerCase() === "text/html");
}

export function safeInternalPath(value: string): string | null {
  if (!value.startsWith("/") || value.startsWith("//") || /[\\\s]/.test(value)) return null;
  for (const character of value) {
    const code = character.charCodeAt(0);
    if (code < 0x20 || code === 0x7f) return null;
  }
  return value;
}

export function loginReturnHref(returnTo: string): string {
  const safe = safeInternalPath(returnTo);
  return safe === null ? "/login" : `/login?return=${encodeURIComponent(safe)}`;
}

export function currentVersionPath(href: string): string {
  const parsed = new URL(href, "http://artiflow.invalid");
  const compare = parsed.pathname.endsWith("/compare");
  if (compare) parsed.pathname = parsed.pathname.slice(0, -"/compare".length) || "/";
  parsed.searchParams.delete("revision");
  parsed.searchParams.delete("compare");
  if (compare) {
    parsed.searchParams.delete("from");
    parsed.searchParams.delete("to");
    parsed.searchParams.delete("frame");
  }
  return `${parsed.pathname}${parsed.search}${parsed.hash}`;
}
