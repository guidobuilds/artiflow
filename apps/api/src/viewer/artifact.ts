import { assetsHead, assetsScripts, type Assets } from "./assets.ts";
import { artifactBar, publicShell, type ArtifactBarIdentity } from "./chrome/bar.ts";
import { commentsHost, PANEL_CSS, shellCommentsClass } from "./chrome/panel.ts";
import { escapeAttribute, escapeJsonText, FAVICON_LINK, THEME_BOOTSTRAP, VIEWER_CHROME_CSS } from "./chrome/theme.ts";
import { embedAttributes, embedLinkScript, embedPageTitle, type EmbedRevision } from "./embed-bridge.ts";
import type { ShellFacts } from "./chrome/shell-cells.ts";
import { shellScript } from "./shell-script.ts";
import {
  SHARE_CANVAS_LIVE_BAR,
  SHARE_CANVAS_LIVE_CSS,
  SHARE_CANVAS_LIVE_SCRIPT,
  type ShareCanvasLiveConfig,
} from "./share-canvas-live-script.ts";
import { DESIGN_REQUEST_STORAGE_KEY, designRequestShellScript } from "./design-request-shell.ts";
import {
  bridgeComments,
  commentThreads,
  type ViewerChrome,
  type ViewerModel,
  type DesignRequestShellConfig,
  type ViewerRefresh,
  type ViewerBanner,
  type WrapperComments,
} from "./model.ts";
import type { SceneNav } from "./views/scene-links.ts";

const CSP_DIRECTIVES = [
  ["default-src", "'none'"],
  ["script-src", "'self' 'unsafe-inline'"],
  ["style-src", "'self' 'unsafe-inline'"],
  ["frame-src", "'self'"],
  ["img-src", "'self'"],
  ["base-uri", "'none'"],
  ["form-action", "'none'"],
  ["connect-src", "'self'"],
] as const;

const cspOf = (directives: ReadonlyArray<readonly [string, string]>): string =>
  directives.map(([directive, sources]) => `${directive} ${sources}`).join("; ");

export type WrapperFrames = "shell" | "artboards";

const frameSourceOf = (frames: WrapperFrames): string => (frames === "artboards" ? "'self' data:" : "'self'");

const viewerPolicy = (frames: WrapperFrames): string =>
  cspOf(
    CSP_DIRECTIVES.map(
      ([directive, sources]) => [directive, directive === "frame-src" ? frameSourceOf(frames) : sources] as const,
    ),
  );

export const VIEWER_CSP: string = viewerPolicy("shell");

export const DOCUMENT_CSP: string = cspOf(CSP_DIRECTIVES.filter(([directive]) => directive !== "frame-src"));

export const VIEWER_HEADERS = {
  "content-security-policy": VIEWER_CSP,
  "x-content-type-options": "nosniff",
  "cache-control": "no-store",
} as const;

export const DOCUMENT_HEADERS = { ...VIEWER_HEADERS, "content-security-policy": DOCUMENT_CSP } as const;

const DOCUMENT_POLICY_META = `<meta http-equiv="content-security-policy" content="${escapeAttribute(DOCUMENT_CSP)}">`;
const LEADING_DOCTYPE = /^<!doctype[^>]*>/i;
const HTML_LEADING_SPACE = /^[ \t\n\f\r]*/;

export function withDocumentPolicy(html: string): string {
  const bom = html.startsWith("\uFEFF") ? "\uFEFF" : "";
  const body = bom === "" ? html : html.slice(1);
  const leading = HTML_LEADING_SPACE.exec(body)?.[0] ?? "";
  const doctype = LEADING_DOCTYPE.exec(body.slice(leading.length));
  if (doctype !== null) {
    const at = leading.length + doctype[0].length;
    return `${bom}${body.slice(0, at)}${DOCUMENT_POLICY_META}${body.slice(at)}`;
  }
  return `${bom}${DOCUMENT_POLICY_META}${body}`;
}

export const SANDBOX = "allow-scripts";

export const originOf = (url: string): string | null => {
  try {
    const origin = new URL(url).origin;
    return origin === "null" ? null : origin;
  } catch {
    return null;
  }
};

const imageSource = (origin: string): string => originOf(origin) ?? "'none'";

const wrapperImageSource = (origin: string): string => {
  const resolved = originOf(origin);
  return resolved === null ? "'self'" : `'self' ${resolved}`;
};

export const sceneCsp = (origin: string, frames: WrapperFrames = "shell"): string =>
  `default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; frame-src ${frameSourceOf(frames)}; img-src ${wrapperImageSource(origin)}; base-uri 'none'; form-action 'none'; connect-src 'self'`;

export const sceneDocumentCsp = (origin: string): string =>
  `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src ${imageSource(origin)}; base-uri 'none'; form-action 'none'`;

export const sceneHeaders = (origin: string | null, frames: WrapperFrames = "shell") =>
  ({
    "content-security-policy": origin === null ? viewerPolicy(frames) : sceneCsp(origin, frames),
    "x-content-type-options": "nosniff",
    "cache-control": "no-store",
  }) as const;

const FRAME_CSS = `iframe{height:100%;min-height:0;width:100%;border:0;background:var(--bg)}
.docshell>iframe{position:absolute;inset:0;width:100%;height:100%}
.vstage>iframe{display:block;width:100%;height:100%}
.docshell[data-kind="html"] .vstage>iframe{width:calc(100% / var(--vzoom,1));height:calc(100% / var(--vzoom,1));transform:scale(var(--vzoom,1));transform-origin:0 0}`;

export const NOTICE_CSS = `.vnotice{display:flex;flex:0 0 auto;flex-wrap:wrap;align-items:center;gap:4px 12px;padding:8px 16px;border-bottom:1px solid var(--line);background:var(--bg-raised);color:var(--fg-muted);font:12.5px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif}
.vnotice-text{margin:0;flex:1 1 280px;min-width:0}
.vnotice-link{color:var(--fg);text-decoration:underline;text-underline-offset:3px;text-decoration-color:var(--line-strong)}
.vnotice-link:hover{text-decoration-color:currentColor}
.vnotice-error{flex:1 1 100%;margin:0;color:#ff9a9a;font-size:12px}`;

const DOCUMENT_CSS = `${PANEL_CSS}
${FRAME_CSS}
${NOTICE_CSS}`;

const scriptValue = (value: string | number): string => JSON.stringify(value).replaceAll("<", "\\u003c");

export function viewerRefreshScript(refresh: ViewerRefresh): string {
  if (refresh.plan.kind === "none") return "";
  const config = `{metaUrl:${scriptValue(refresh.plan.metaUrl)},revisionNumber:${scriptValue(
    refresh.revisionNumber,
  )},sha256:${scriptValue(refresh.sha256)}${refresh.comments === undefined ? "" : `,comments:${refresh.comments}`}}`;
  return `const refresh = ${config};
const INTERVAL_MS = 8000;
let seen = { revisionNumber: refresh.revisionNumber, sha256: refresh.sha256 };
let inFlight = false;
let timer = null;
let reloadedFor = null;
let deferred = false;

const shell = () => document.getElementById("docshell");

const draftTyped = () => {
  const host = shell();
  if (host === null || host.dataset === undefined || host.dataset === null) return false;
  return host.dataset.commentDraft === "typed";
};

const markStale = (revision) => {
  const host = shell();
  if (host === null || host.dataset === undefined || host.dataset === null) return;
  host.dataset.revisionStale = String(revision.revisionNumber);
};

const bumpBadge = (revision) => {
  const badge = document.querySelector("[data-version]");
  if (badge === null || typeof revision.revisionNumber !== "number") return;
  badge.textContent = "v" + revision.revisionNumber;
  if (typeof badge.setAttribute === "function") badge.setAttribute("data-version", String(revision.revisionNumber));
};

const stopPolling = () => {
  if (timer !== null) {
    clearInterval(timer);
    timer = null;
  }
};

const keyOf = (revision) => "revision:" + revision.revisionNumber + ":" + revision.sha256;

const reloadOnce = (key) => {
  if (reloadedFor === key) return;
  reloadedFor = key;
  stopPolling();
  try {
    history.scrollRestoration = "auto";
  } catch (error) {}
  location.reload();
};

const revisionOf = (body) =>
  body !== null && typeof body === "object" && body.revision ? body.revision : body;

const isRevision = (revision) =>
  revision !== null &&
  typeof revision === "object" &&
  typeof revision.revisionNumber === "number" &&
  Number.isFinite(revision.revisionNumber) &&
  typeof revision.sha256 === "string";

const isChanged = (revision) =>
  revision.revisionNumber !== seen.revisionNumber || revision.sha256 !== seen.sha256;

const commentsHidden = (body) => body !== null && typeof body === "object" && body.comments === false;

const observe = (revision) => {
  seen = { revisionNumber: revision.revisionNumber, sha256: revision.sha256 };
  bumpBadge(revision);
  if (draftTyped()) {
    deferred = true;
    markStale(revision);
    return;
  }
  reloadOnce(keyOf(revision));
};

const releaseDeferred = () => {
  if (deferred && !draftTyped()) reloadOnce(keyOf(seen));
};

const poll = async () => {
  if (inFlight) return;
  inFlight = true;
  try {
    const response = await fetch(refresh.metaUrl, {
      credentials: "same-origin",
      cache: "no-store",
      headers: { accept: "application/json" },
    });
    if (response.status === 404) {
      reloadOnce("gone");
      return;
    }
    if (!response.ok) return;
    const body = await response.json();
    if (refresh.comments === true && commentsHidden(body)) {
      reloadOnce("comments:off");
      return;
    }
    const revision = revisionOf(body);
    if (isRevision(revision) && isChanged(revision)) observe(revision);
  } catch (error) {
  } finally {
    inFlight = false;
  }
};

const host = shell();
if (host !== null && typeof MutationObserver === "function") {
  new MutationObserver(releaseDeferred).observe(host, {
    attributes: true,
    attributeFilter: ["data-comment-draft"],
  });
}

const startPolling = () => {
  if (timer === null) timer = setInterval(poll, INTERVAL_MS);
};
const resume = () => {
  startPolling();
  poll();
};
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    stopPolling();
    return;
  }
  resume();
});
window.addEventListener("pageshow", resume);
if (!document.hidden) startPolling();`;
}

export type ArtifactFrame = {
  readonly srcdoc: string;
  readonly images?: string | null;
  readonly frames?: WrapperFrames | undefined;
  readonly live?: ShareCanvasLiveConfig | undefined;
  readonly scene?: SceneNav | null | undefined;
};

export type ArtifactPage = { readonly html: string; readonly headers: Record<string, string> };

type ArtifactSlots = {
  readonly srcdoc: string;
  readonly images?: string | null;
  readonly frames?: WrapperFrames | undefined;
  readonly live?: ShareCanvasLiveConfig | undefined;
  readonly chrome: ViewerChrome;
  readonly bar?: ArtifactBarIdentity | undefined;
  readonly revision?: EmbedRevision | undefined;
  readonly refresh: ViewerRefresh;
  readonly comments?: WrapperComments | undefined;
  readonly designRequest?: DesignRequestShellConfig | undefined;
  readonly banner?: ViewerBanner | undefined;
  readonly facts?: ShellFacts | undefined;
};

export function bannerMarkup(banner: ViewerBanner | undefined): string {
  if (banner === undefined) return "";
  const links = banner.links
    .map((link) => `<a class="vnotice-link" href="${escapeAttribute(link.href)}">${escapeAttribute(link.label)}</a>`)
    .join("");
  return `<div class="vnotice" role="status" data-tone="${banner.tone}"><p class="vnotice-text">${escapeAttribute(banner.text)}</p>${links}</div>`;
}

export const wrapperHeaders = (
  images: string | null | undefined,
  frames: WrapperFrames = "shell",
): Record<string, string> =>
  images === undefined
    ? { ...VIEWER_HEADERS, "content-security-policy": viewerPolicy(frames) }
    : { ...sceneHeaders(images, frames) };

type ShellKind = "doc" | "canvas" | "deck" | "html";

const kindOf = (value: string): ShellKind =>
  value === "doc" || value === "canvas" || value === "deck" ? value : "html";

const factsOf = (
  model: ViewerModel,
  refresh: ViewerRefresh,
  comments: WrapperComments | undefined,
  scene: SceneNav | null | undefined,
): ShellFacts => ({
  kind: kindOf(model.kind),
  title: model.title,
  revisionNumber: refresh.revisionNumber,
  comments: model.comments.kind === "page" && comments !== undefined,
  openThreads: commentThreads(model.comments).filter((thread) => thread.resolvedAt === null).length,
  scene: scene ?? null,
  playing: scene?.playing === true,
});

function artifactPage(slots: ArtifactSlots): ArtifactPage {
  const comments = slots.comments;
  const assets = [comments?.assets].filter((set): set is Assets => set !== undefined);
  const bridge = comments === undefined ? "" : escapeAttribute(comments.bridge);
  const bar = slots.chrome === "embed" ? artifactBar({ chrome: slots.chrome, ...slots.bar }) : "";
  const embedAttrs = slots.chrome === "embed" ? embedAttributes("ready", slots.bar?.artifactId, slots.revision) : "";
  const documentTitle = slots.chrome === "embed" ? embedPageTitle("ready") : "Artifact";
  const embedScript = slots.chrome === "embed" ? `<script>\n${embedLinkScript()}\n</script>\n` : "";
  const commentsData =
    comments === undefined
      ? ""
      : `<script type="application/json" id="viewer-comments-data">${escapeJsonText(JSON.stringify(comments.config))}</script>`;
  const designRequest = slots.designRequest;
  const designRequestData =
    designRequest === undefined
      ? ""
      : `<script type="application/json" id="${DESIGN_REQUEST_STORAGE_KEY}">${escapeJsonText(JSON.stringify(designRequest))}</script>`;
  const payloads = [commentsData, designRequestData].filter((value) => value !== "");
  const tail = payloads.length === 0 ? "" : `${payloads.join("\n")}\n${assetsScripts(...assets)}`;
  const live = slots.live;
  const refresh: ViewerRefresh = live === undefined ? slots.refresh : { ...slots.refresh, plan: { kind: "none" } };
  const iframe = `<iframe sandbox="${SANDBOX}" referrerpolicy="no-referrer" srcdoc="${slots.srcdoc}${bridge}"></iframe>`;
  const facts = slots.chrome === "anonymous" ? slots.facts : undefined;
  const liveBar = live === undefined ? "" : SHARE_CANVAS_LIVE_BAR;
  const shell =
    facts === undefined
      ? `<div class="docshell${shellCommentsClass(comments !== undefined)}" id="docshell">${iframe}${commentsHost(comments !== undefined)}</div>`
      : publicShell({ facts, content: `${liveBar}${iframe}` });
  const poller = viewerRefreshScript(refresh);
  const pollerTag = poller === "" ? "" : `<script>\n${poller}\n</script>`;
  const html = `<!doctype html>
<html lang="en"${embedAttrs}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${documentTitle}</title>
${FAVICON_LINK}
${THEME_BOOTSTRAP}
<style>
${VIEWER_CHROME_CSS}
${DOCUMENT_CSS}${live === undefined ? "" : `\n${SHARE_CANVAS_LIVE_CSS}`}
</style>
${assets.length === 0 ? "" : assetsHead(...assets)}</head>
<body>${bar}${bannerMarkup(slots.banner)}
${shell}${facts === undefined ? liveBar : ""}
${tail}
${facts === undefined ? "" : `<script>\n${shellScript()}\n</script>\n`}${pollerTag}${designRequest === undefined ? "" : `\n<script>\n${designRequestShellScript()}\n</script>`}${
    live === undefined
      ? ""
      : `\n<script type="application/json" id="share-live-config">${escapeJsonText(JSON.stringify(live))}</script>\n<script>\n${SHARE_CANVAS_LIVE_SCRIPT}\n</script>`
  }${embedScript}</body></html>`;
  return { html, headers: wrapperHeaders(slots.images, slots.frames) };
}

export const artifactView = (model: ViewerModel, frame: ArtifactFrame): ArtifactPage => {
  const comments = bridgeComments(model.comments);
  return artifactPage({
    srcdoc: frame.srcdoc,
    images: frame.images,
    frames: frame.frames,
    live: frame.live,
    chrome: model.chrome,
    bar: {
      artifactId: model.id,
      kind: model.kind,
      title: model.title,
      revisionNumber: model.revision.number,
    },
    revision: {
      id: model.revision.id,
      number: model.revision.number,
      sha256: model.revision.sha256,
      current: model.currentRevision,
    },
    refresh: model.refresh,
    comments,
    designRequest: model.designRequest,
    banner: model.banner,
    facts: model.chrome === "anonymous" ? factsOf(model, model.refresh, comments, frame.scene) : undefined,
  });
};

export const wrapperPage = (
  escaped: string,
  chrome: ViewerChrome,
  refresh: ViewerRefresh,
  comments?: WrapperComments,
  facts?: ShellFacts,
): string =>
  artifactPage({
    srcdoc: escaped,
    chrome,
    refresh,
    comments,
    facts:
      chrome === "anonymous"
        ? (facts ?? {
            kind: "html",
            title: "Artifact",
            revisionNumber: refresh.revisionNumber,
            comments: comments !== undefined,
            openThreads: 0,
            scene: null,
            playing: false,
          })
        : undefined,
  }).html;
