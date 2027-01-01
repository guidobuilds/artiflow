import {
  accessScreenOf,
  currentVersionPath,
  loginReturnHref,
  type AccessReason,
} from "@artiflow/domain/artifact-access";

import { embedAttributes, embedPageTitle, embedStateOf } from "../embed-bridge.ts";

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
  ["surface-2", "#1a211d"],
  ["surface-3", "#222a25"],
  ["line", "#212924"],
  ["line-strong", "#2f3933"],
  ["fg", "#f4f4f2"],
  ["fg-muted", "#a9b0ab"],
  ["fg-subtle", "#858d88"],
  ["fg-disabled", "#717c75"],
  ["danger", "#ff6a5e"],
  ["danger-text", "#ff8f84"],
  ["accent", "#ff6a2b"],
  ["accent-fg", "#170b05"],
  ["accent-text", "#ff8a55"],
  ["accent-wash", "rgba(255, 106, 43, 0.14)"],
  ["ins-text", "#4cd08b"],
  ["selected", "color-mix(in srgb, var(--fg) 7%, transparent)"],
  ["overlay", "rgba(0, 0, 0, 0.6)"],
  ["shadow-bar", "0 14px 34px -14px rgba(0, 0, 0, 0.67)"],
  ["shadow-pop", "0 20px 48px -18px rgba(0, 0, 0, 0.67)"],
  ["shadow-slide", "0 20px 50px -30px rgba(0, 0, 0, 0.67)"],
  ["stage-play", "#050706"],
] as const;
const STRUCTURE_LIGHT = [
  ["bg", "#ffffff"],
  ["bg-raised", "#ffffff"],
  ["surface", "#f4f4f3"],
  ["surface-2", "#efefed"],
  ["surface-3", "#e4e4e1"],
  ["line", "#ebebea"],
  ["line-strong", "#d9d9d6"],
  ["fg", "#0f1d16"],
  ["fg-muted", "#545b57"],
  ["fg-subtle", "#6b716d"],
  ["fg-disabled", "#8d938f"],
  ["danger", "#c2261c"],
  ["danger-text", "#b42318"],
  ["accent", "#fa5a1e"],
  ["accent-fg", "#ffffff"],
  ["accent-text", "#c2410c"],
  ["accent-wash", "rgba(250, 90, 30, 0.09)"],
  ["ins-text", "#1f7a4d"],
  ["overlay", "rgba(15, 29, 22, 0.32)"],
  ["shadow-bar", "0 14px 34px -14px rgba(15, 29, 22, 0.25)"],
  ["shadow-pop", "0 20px 48px -18px rgba(15, 29, 22, 0.25)"],
  ["shadow-slide", "0 20px 50px -30px rgba(15, 29, 22, 0.25)"],
  ["stage-play", "#e4e5e1"],
] as const;

const DARK_TOKENS = `${decls(STRUCTURE_DARK)}`;
const LIGHT_TOKENS = `color-scheme:light;${decls(STRUCTURE_LIGHT)}`;

export const VIEWER_TOKENS = `:root{color-scheme:dark;${DARK_TOKENS};--hover:color-mix(in srgb, var(--fg) 4%, transparent)}
@media(prefers-color-scheme:light){:root:not([data-theme="dark"]){${LIGHT_TOKENS}}}
:root[data-theme="light"]{${LIGHT_TOKENS}}`;

export const SCENE_TOKENS = `:root{color-scheme:dark;${DARK_TOKENS};--hover:color-mix(in srgb, var(--fg) 4%, transparent)}
@media(prefers-color-scheme:light){:root{${LIGHT_TOKENS}}}`;

export const THEME_BOOTSTRAP = `<script>try{var stored=localStorage.getItem("artiflow-theme");document.documentElement.dataset.theme=stored==="light"||stored==="dark"?stored:matchMedia("(prefers-color-scheme: light)").matches?"light":"dark"}catch(error){document.documentElement.dataset.theme="dark"}</script>`;

export const LOGO_MARK = `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 19.5V12a5.5 5.5 0 0 1 11 0v7.5M17 6.5h4M14.5 13h5"/><circle cx="9" cy="15.5" r="2" fill="var(--accent)" stroke="none"/></svg>`;

export const SHELL_CSS = `*{box-sizing:border-box}html,body{margin:0;height:100%}
body{display:flex;flex-direction:column;background:var(--bg);color:var(--fg);font:14px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
.docshell{position:relative;flex:1;min-width:0;min-height:0;overflow:hidden;container-type:inline-size;background:var(--bg);color:var(--fg);font-family:system-ui,-apple-system,"Segoe UI",sans-serif;font-size:14px;line-height:1.45}
.docshell p,.docshell h2,.docshell h3{margin:0}
.docshell button,.docshell input,.docshell select{font:inherit;color:inherit}
.docshell button{cursor:pointer}
.docshell a{color:inherit}
.docshell svg{width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:1.5;stroke-linecap:square;flex:none;display:block}
.docshell :focus-visible{outline:2px solid var(--accent);outline-offset:1px}
.docshell [hidden]{display:none}
.vb{position:relative;display:inline-flex;align-items:center;justify-content:center;gap:6px;flex:none;min-width:36px;height:36px;padding:0 8px;border:0;border-radius:8px;background:none;font-size:13px;white-space:nowrap;text-decoration:none;transition:background-color .12s}
.vb svg.ch{width:13px;height:13px;margin-left:-2px}
.vb:hover{background:var(--surface-3)}
.vb[aria-pressed="true"]{background:var(--fg);color:var(--bg)}
.vb.exit{background:var(--fg);color:var(--bg)}
.vb.exit:hover{opacity:.85}
.docshell .vb[data-control="exit"]{display:none}
.docshell.play .vb[data-control="exit"]{display:inline-flex}
.docshell.play .vb[data-control="play"]{display:none}
.vb[aria-disabled="true"]{color:var(--fg-disabled);cursor:not-allowed}
.vb[aria-disabled="true"]:hover{background:none}
.vb .i-alt{display:none}
.docshell.full [data-control="fullScreen"] .i-main{display:none}
.docshell.full [data-control="fullScreen"] .i-alt{display:block}
.vb[data-tip]:hover::after,.vb[data-tip]:focus-visible::after{content:attr(data-tip);position:absolute;top:calc(100% + 8px);left:50%;transform:translateX(-50%);z-index:60;width:max-content;max-width:240px;padding:6px 10px;border-radius:7px;background:var(--fg);color:var(--bg);font-size:12.5px;font-weight:400;line-height:1.4;text-align:center;white-space:pre-line;pointer-events:none}
.vtools .vb[data-tip]:hover::after,.vtools .vb[data-tip]:focus-visible::after,.vdock .vb[data-tip]:hover::after,.vdock .vb[data-tip]:focus-visible::after,.vnav .vb[data-tip]:focus-visible::after{top:auto;bottom:calc(100% + 10px)}
.vb.tl[data-tip]:hover::after,.vb.tl[data-tip]:focus-visible::after{left:0;transform:none;text-align:left}
.vb.tr[data-tip]:hover::after,.vb.tr[data-tip]:focus-visible::after{left:auto;right:0;transform:none;text-align:right}
.vb.title{flex:0 1 auto;min-width:60px;max-width:320px;font-size:14px;font-weight:600}
.vb.title .vtxt{overflow:hidden;text-overflow:ellipsis;min-width:0}
.vsep{flex:none;width:1px;height:20px;margin:0 5px;background:var(--line-strong)}
.vnum{flex:none;padding:0 6px;font-size:13px;font-variant-numeric:tabular-nums;min-width:44px;text-align:center}
.vfact{flex:none;padding:1px 8px;border:1px solid var(--line-strong);border-radius:999px;color:var(--fg-muted);font:11.5px/1.5 ui-monospace,SFMono-Regular,Consolas,monospace}
.sp{flex:1}
.vbar{position:absolute;inset:0 0 auto;z-index:20;display:flex;align-items:center;gap:2px;height:52px;padding:0 8px;border-bottom:1px solid var(--line);background:var(--bg)}
.vgrp{display:flex;align-items:center;gap:2px;min-width:0}
.vgrp.l{flex:1 1 auto}
.vgrp.r{flex:none}
.vlogo{display:inline-flex;align-items:center;gap:6px;flex:none;padding:0 8px;font-size:16px;font-weight:600;letter-spacing:-.03em}
.vlogo svg{width:20px;height:20px}
.vlogo::after{content:"";display:inline-block;width:6px;height:6px;margin-left:2px;border-radius:50%;background:var(--accent)}
.vstage{position:absolute;inset:52px 0 0;overflow:hidden}
.docshell.full .vstage{inset:0}
.vtools{position:absolute;bottom:16px;left:50%;z-index:15;display:flex;align-items:center;gap:1px;transform:translateX(-50%);padding:5px;border:1px solid var(--line-strong);border-radius:13px;background:var(--bg-raised);box-shadow:var(--shadow-bar)}
.vtools.play{display:none}
.docshell.play .vtools[data-tools="normal"]{display:none}
.docshell.play .vtools.play{display:flex}
.vdock{position:absolute;bottom:16px;z-index:14;display:flex;align-items:center;gap:1px;padding:5px;border:1px solid var(--line-strong);border-radius:13px;background:var(--bg-raised)}
.vdock.l{left:16px}
.vdock.r{right:16px}
.docshell.play .vdock{display:none}
.docshell.full .vbar,.docshell.full .vtools{transition:opacity .2s}
.docshell.idle .vbar,.docshell.idle .vtools{opacity:0;pointer-events:none}
.vpop{position:absolute;top:50px;left:8px;z-index:40;padding:6px;border:1px solid var(--line-strong);border-radius:12px;background:var(--bg-raised);box-shadow:var(--shadow-pop)}
.vpop:not(.pad){width:244px}
.vpop.pad{width:340px;max-width:calc(100% - 16px);padding:8px 14px 14px}
.vpop-head{display:flex;align-items:center;gap:2px;height:44px;margin-right:-6px}
.vpop-head h2{font-size:15px;font-weight:600}
.vmut{color:var(--fg-muted);font-size:13px}
.vrow{display:flex;align-items:center;gap:8px;height:32px;font-size:13px}
.vmi{display:flex;align-items:center;gap:10px;width:100%;height:38px;padding:0 10px;border:0;border-radius:8px;background:none;font-size:13.5px;text-align:left;text-decoration:none}
.vmi:hover{background:var(--surface-3)}
.vmi span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.vmi kbd{font:12px ui-monospace,SFMono-Regular,Consolas,monospace;color:var(--fg-muted)}
.vmi[aria-current="page"]{background:var(--surface-3);font-weight:600}
.vveil{position:absolute;inset:52px 0 0;z-index:30;border:0;background:none;padding:0;cursor:default}
.vnav{position:absolute;left:16px;bottom:74px;z-index:25;width:230px;max-height:60vh;overflow-y:auto;padding:6px;border:1px solid var(--line-strong);border-radius:13px;background:var(--bg-raised);box-shadow:var(--shadow-pop)}
.vtoast{position:absolute;left:50%;bottom:84px;z-index:50;display:flex;align-items:center;gap:8px;transform:translateX(-50%);padding:9px 14px;border-radius:10px;background:var(--fg);color:var(--bg);font-size:13px;white-space:nowrap}
.vtoast svg{width:16px;height:16px}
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
@container (max-width:680px){
.docshell .vbar{padding:0 4px;gap:0}
.docshell .vbar .vb{min-width:40px;height:44px;padding:0 6px}
.docshell .vgrp{gap:0}
.docshell .vb.title{flex:1 1 0;justify-content:flex-start}
.docshell .vb.title svg:first-child{display:none}
.docshell .vlogo{padding:0 6px}
.vtools,.docshell.comments-visible .vtools{left:76px;right:12px;transform:none;overflow-x:auto;scrollbar-width:none;justify-content:flex-start}
.vtools::-webkit-scrollbar{display:none}
.vtools .vb{min-width:42px;height:44px}
.vtools>.vb:last-child{position:sticky;right:-5px;background:var(--bg-raised)}
.vtools>.vb:last-child[aria-pressed="true"]{background:var(--fg)}
.vtools .wd,.vtools .vsep.wd{display:none}
.docshell.play .vtools.play{left:50%;right:auto;transform:translateX(-50%);max-width:calc(100% - 24px)}
.vdock .vb{height:44px;min-width:44px}
.vdock [data-control="zoom-reset"]{min-width:44px;font-variant-numeric:tabular-nums}
.vdock.r{display:none}
.vdock.l{left:12px}
.vnav{left:12px;bottom:82px}
.vmi{height:44px}
}
@media(prefers-reduced-motion:reduce){.docshell *,.vembed-bar *{transition:none!important;animation-duration:.01ms!important;animation-iteration-count:1!important}}`;

export const VIEWER_CHROME_CSS = `${VIEWER_TOKENS}
${SHELL_CSS}`;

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
  readonly embed?: { readonly artifactId?: string | null };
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
  const embedState = input.embed === undefined ? null : embedStateOf(input.reason);
  const documentTitle =
    embedState === null ? (input.documentTitle ?? `${title} — Artiflow`) : embedPageTitle(embedState);
  const actionsHtml = actions
    .map(
      (action, index) =>
        `<a class="cta${index === 0 ? " p" : ""}" href="${escapeAttribute(action.href)}">${escapeAttribute(action.label)}</a>`,
    )
    .join("");
  const backHtml = showBack
    ? `<a class="back" href="/library" aria-label="Back to library"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 12H5m6-6-6 6 6 6"></path></svg></a>`
    : "";
  const embedAttrs =
    input.embed === undefined ? "" : embedAttributes(embedStateOf(input.reason), input.embed.artifactId);
  return `<!doctype html>
<html lang="en"${embedAttrs}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeAttribute(documentTitle)}</title>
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

export const missingTargetPage = (
  target: MissingTarget,
  backHref: string,
  embed?: { readonly artifactId?: string | null },
): string => {
  const copy = MISSING_TARGET_COPY[target];
  return accessPage({
    reason: "missing",
    title: copy.heading,
    text: copy.body,
    actions: [{ label: copy.back, href: backHref }],
    documentTitle: `${copy.label} — Artiflow`,
    ...(embed === undefined ? {} : { embed }),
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
