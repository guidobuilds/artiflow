import {
  accessScreenOf,
  currentVersionPath,
  loginReturnHref,
  type AccessReason,
} from "@artiflow/domain/artifact-access";

export const FAVICON_PATH = "/api/favicon.svg";

export const FAVICON_LINK = `<link rel="icon" type="image/svg+xml" href="${FAVICON_PATH}">`;

export const escapeAttribute = (value: string): string =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

export const escapeJsonText = (json: string): string =>
  json.replace(/[<>&\u2028\u2029]/g, (char) => "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0"));

const decls = (tokens: ReadonlyArray<readonly [string, string]>): string =>
  tokens.map(([name, value]) => `--${name}:${value}`).join(";");

const STRUCTURE_DARK = [
  ["bg", "#0b0f0d"],
  ["bg-raised", "#111613"],
  ["surface", "#161c18"],
  ["surface-3", "#222a25"],
  ["line", "#212924"],
  ["line-strong", "#2f3933"],
  ["fg", "#f4f4f2"],
  ["fg-muted", "#a9b0ab"],
  ["fg-subtle", "#858d88"],
] as const;
const STRUCTURE_LIGHT = [
  ["bg", "#ffffff"],
  ["bg-raised", "#ffffff"],
  ["surface", "#f4f4f3"],
  ["surface-3", "#e4e4e1"],
  ["line", "#ebebea"],
  ["line-strong", "#d9d9d6"],
  ["fg", "#0f1d16"],
  ["fg-muted", "#545b57"],
  ["fg-subtle", "#6b716d"],
] as const;
const ACCENT_DARK = [
  ["danger-text", "#ff8f84"],
  ["accent", "#ff6a2b"],
  ["accent-fg", "#170b05"],
  ["accent-text", "#ff8a55"],
] as const;
const ACCENT_LIGHT = [
  ["danger-text", "#b42318"],
  ["accent", "#fa5a1e"],
  ["accent-fg", "#ffffff"],
  ["accent-text", "#c2410c"],
] as const;

const DARK_TOKENS = `${decls([...STRUCTURE_DARK, ...ACCENT_DARK])}`;
const LIGHT_TOKENS = `color-scheme:light;${decls([...STRUCTURE_LIGHT, ...ACCENT_LIGHT])}`;

export const VIEWER_TOKENS = `:root{color-scheme:dark;${DARK_TOKENS};--hover:color-mix(in srgb, var(--fg) 4%, transparent)}
@media(prefers-color-scheme:light){:root:not([data-theme="dark"]){${LIGHT_TOKENS}}}
:root[data-theme="light"]{${LIGHT_TOKENS}}`;

export const THEME_BOOTSTRAP = `<script>try{var stored=localStorage.getItem("artiflow-theme");document.documentElement.dataset.theme=stored==="light"||stored==="dark"?stored:matchMedia("(prefers-color-scheme: light)").matches?"light":"dark"}catch(error){document.documentElement.dataset.theme="dark"}</script>`;

const MONO = "ui-monospace,SFMono-Regular,Consolas,monospace";

export const LOGO_MARK = `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 19.5V12a5.5 5.5 0 0 1 11 0v7.5M17 6.5h4M14.5 13h5"/><circle cx="9" cy="15.5" r="2" fill="var(--accent)" stroke="none"/></svg>`;

export const VIEWER_CHROME_CSS = `${VIEWER_TOKENS}
*{box-sizing:border-box}html,body{margin:0;height:100%}
body{display:flex;flex-direction:column;background:var(--bg);color:var(--fg);font:14px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
.vbar{display:flex;flex:0 0 48px;min-width:0;border-bottom:1px solid var(--line)}
.vbar-cell{display:flex;align-items:center;min-width:0;padding:0 16px;border-right:1px solid var(--line)}
.vbar-back{width:48px;flex:none;justify-content:center;padding:0;color:var(--fg-muted);transition:background .12s,color .12s}
.vbar-back:hover{background:var(--hover);color:var(--fg)}
.vbar-back svg{width:16px;height:16px}
.vbar-brand{flex-shrink:0;gap:9px;font-size:15px;font-weight:500;letter-spacing:-0.02em}
.vbar-brand svg{width:20px;height:20px;flex-shrink:0}
.vbar-title{gap:10px;flex:0 1 auto}
.vbar-title b{overflow:hidden;font-weight:500;text-overflow:ellipsis;white-space:nowrap}
.vbar-version{flex:none;padding:1px 8px;border:1px solid var(--line-strong);border-radius:999px;color:var(--fg-muted);font:11.5px/1.5 ${MONO}}
.vbar-actions{flex:none;margin-left:auto;padding:0 10px;border-right:0}
a:focus-visible,button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
@media(max-width:760px){.vbar-actions{padding:0 6px}.vbar-cell{padding-inline:12px}.vbar-back{padding:0}}
.vembed-bar{display:flex;align-items:center;gap:2px;flex:0 0 52px;height:52px;padding:0 8px;border-bottom:1px solid var(--line);background:var(--bg)}
.vembed-grp{display:flex;align-items:center;gap:2px;min-width:0}
.vembed-left{flex:1 1 auto}
.vembed-right{flex:none}
.vembed-logo{padding:0 8px;font-size:16px;font-weight:600;letter-spacing:-.03em;white-space:nowrap}
.vembed-logo::after{content:"";display:inline-block;width:6px;height:6px;margin-left:2px;border-radius:50%;background:var(--accent)}
.vembed-title{display:inline-flex;align-items:center;gap:6px;flex:0 1 auto;max-width:320px;height:36px;padding:0 8px;border-radius:8px;font-size:14px;font-weight:600;white-space:nowrap}
.vembed-title-text{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.vembed-status{display:inline-flex;align-items:center;gap:6px;flex:0 1 auto;min-width:0;height:36px;padding:0 8px;font-size:13px;white-space:nowrap}
.vembed-status-text{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.vembed-version{display:inline-flex;align-items:center;flex:none;height:36px;padding:0 8px;font-size:13px;font-variant-numeric:tabular-nums}
.vembed-title svg,.vembed-status svg,.vembed-open svg{width:18px;height:18px;flex:none;display:block;fill:none;stroke:currentColor;stroke-width:1.5;stroke-linecap:square}
.vembed-open{display:inline-flex;align-items:center;justify-content:center;gap:6px;flex:none;min-width:36px;height:36px;padding:0 8px;border-radius:8px;font-size:13px;white-space:nowrap;color:inherit;text-decoration:none;transition:background-color .12s}
.vembed-open:hover{background:var(--surface-3)}
.vembed-open:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
@media(max-width:680px){.vembed-bar{padding:0 4px;gap:0}.vembed-grp{gap:0}.vembed-open{min-width:40px;height:44px;padding:0 6px}.vembed-title{flex:1 1 0;justify-content:flex-start}.vembed-title svg{display:none}.vembed-logo{padding:0 6px}}
@media(prefers-reduced-motion:reduce){*{transition-duration:.01ms!important;animation-duration:.01ms!important;animation-iteration-count:1!important}}`;

export const WRAPPER_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-src 'self'; base-uri 'none'; form-action 'none'";

export const NOT_FOUND_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'";

export type AccessPageAction = { readonly label: string; readonly href: string };

export type AccessPageInput = {
  readonly reason: AccessReason;
  readonly email?: string | null;
  readonly versionNumber?: number | null;
  readonly returnTo?: string | null;
  readonly title?: string;
  readonly text?: string;
  readonly actions?: readonly AccessPageAction[];
  readonly documentTitle?: string;
};

const accessActionHref = (
  kind: "sign-in" | "switch-account" | "go-library" | "open-current" | "try-again",
  reason: AccessReason,
  returnTo: string,
): string => {
  if (kind === "sign-in") return reason === "link" ? "/login" : loginReturnHref(returnTo);
  if (kind === "switch-account") return loginReturnHref(returnTo);
  if (kind === "go-library") return "/library";
  if (kind === "open-current") return currentVersionPath(returnTo);
  return returnTo;
};

export function accessPage(input: AccessPageInput): string {
  const screen = accessScreenOf(input.reason, {
    email: input.email,
    versionNumber: input.versionNumber,
  });
  const returnTo = input.returnTo ?? "/";
  const actions =
    input.actions ??
    screen.actions.map((action) => ({
      label: action.label,
      href: accessActionHref(action.kind, input.reason, returnTo),
    }));
  const title = input.title ?? screen.title;
  const text = input.text ?? screen.text;
  const showBack = input.reason !== "login" && input.reason !== "link" && input.reason !== "expired";
  const documentTitle = input.documentTitle ?? `${title} — Artiflow`;
  const actionsHtml = actions
    .map(
      (action, index) =>
        `<a class="cta${index === 0 ? " p" : ""}" href="${escapeAttribute(action.href)}">${escapeAttribute(action.label)}</a>`,
    )
    .join("");
  const backHtml = showBack
    ? `<a class="back" href="/library" aria-label="Back to library"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 12H5m6-6-6 6 6 6"></path></svg></a>`
    : "";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeAttribute(documentTitle)}</title>
${FAVICON_LINK}
<style>
${VIEWER_TOKENS}
*{box-sizing:border-box}html,body{margin:0;min-height:100%}
body{min-height:100vh;display:flex;flex-direction:column;background:var(--bg);color:var(--fg);font:14px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;container-type:inline-size}
.bar{display:flex;align-items:center;gap:2px;height:52px;flex:none;padding:0 8px;border-bottom:1px solid var(--line);background:var(--bg)}
.back{display:inline-flex;align-items:center;justify-content:center;flex:none;width:36px;height:36px;border-radius:8px;color:var(--fg);text-decoration:none;transition:background-color .12s}
.back:hover{background:var(--hover)}
.back svg{width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:1.5;stroke-linecap:square}
.logo{padding:0 8px;font-size:16px;font-weight:600;letter-spacing:-.03em}
.logo::after{content:"";display:inline-block;width:6px;height:6px;margin-left:2px;border-radius:50%;background:var(--accent)}
.err{flex:1;display:grid;place-content:center;justify-items:center;padding:0 24px 52px;text-align:center}
.err>.mark{width:46px;height:46px;margin-bottom:17.5px;color:var(--accent-text);fill:none;stroke:currentColor;stroke-width:1.1;stroke-linecap:square}
.err h1{margin:0;max-width:100%;font-size:32px;line-height:1.15;letter-spacing:-.02em;font-weight:600;text-wrap:balance}
.err p{max-width:42ch;margin:14px 0 0;font-size:16px;line-height:1.5;color:var(--fg-muted)}
.as{display:flex;flex-wrap:wrap;justify-content:center;gap:10px;margin-top:24.5px}
.cta{display:inline-flex;align-items:center;justify-content:center;height:44px;padding:0 18px;border:1px solid var(--line-strong);border-radius:10px;background:none;color:var(--fg);font-size:14px;font-weight:500;text-decoration:none}
.cta:hover{background:var(--surface-3)}
.cta.p{background:var(--fg);border-color:var(--fg);color:var(--bg)}
.cta.p:hover{opacity:.86}
a:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
@container (max-width:680px){.bar{padding:0 4px;gap:0}.back{width:44px;height:44px}.logo{padding:0 6px}.err h1{font-size:27px}}
@media(prefers-reduced-motion:reduce){*{transition-duration:.01ms!important;animation-duration:.01ms!important}}
</style></head>
<body>
<header class="bar">${backHtml}<span class="logo">artiflow</span></header>
<main class="err">
<svg class="mark" viewBox="0 0 24 24" aria-hidden="true"><path d="${escapeAttribute(screen.iconPath)}"></path></svg>
<h1>${escapeAttribute(title)}</h1>
<p>${escapeAttribute(text)}</p>
<div class="as">${actionsHtml}</div>
</main>
</body></html>`;
}

export const NOT_FOUND_PAGE = accessPage({ reason: "missing" });

export type MissingTarget = "artboard" | "page" | "revision";

const MISSING_TARGET_COPY: Record<MissingTarget, { label: string; heading: string; body: string; back: string }> = {
  artboard: {
    label: "404 · Artboard not found",
    heading: "This artboard isn't here.",
    body: "The link names an artboard this Design no longer has. Open the Design to see what it holds now.",
    back: "Back to the Design",
  },
  page: {
    label: "404 · Page not found",
    heading: "This page isn't here.",
    body: "The link names a page this Design no longer has. Open the Design to see what it holds now.",
    back: "Back to the Design",
  },
  revision: {
    label: "404 · Version not found",
    heading: "This version isn't here.",
    body: "The link pins a version this artifact no longer has. Open the artifact to see its current version.",
    back: "Open the artifact",
  },
};

export const missingTargetPage = (target: MissingTarget, backHref: string): string => {
  const copy = MISSING_TARGET_COPY[target];
  return accessPage({
    reason: "missing",
    title: copy.heading,
    text: copy.body,
    actions: [{ label: copy.back, href: backHref }],
    documentTitle: `${copy.label} — Artiflow`,
  });
};

export const NOT_FOUND_HEADERS = {
  "content-security-policy": NOT_FOUND_CSP,
  "x-content-type-options": "nosniff",
  "cache-control": "no-store",
} as const;

export const ARTIFACT_PAGE_HEADERS = {
  ...NOT_FOUND_HEADERS,
  vary: "accept",
} as const;
