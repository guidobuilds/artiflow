import MarkdownIt from "markdown-it";

import { DOC_READING_CSS } from "@artiflow/domain/doc-render";

import { assetsHead, assetsScripts } from "../assets.ts";
import { bannerMarkup, DOCUMENT_HEADERS, NOTICE_CSS, viewerRefreshScript, type ArtifactPage } from "../artifact.ts";
import { artifactBar, publicShell, type ArtifactBarIdentity } from "../chrome/bar.ts";
import { commentsHost } from "../chrome/panel.ts";
import type { ShellFacts } from "../chrome/shell-cells.ts";
import { escapeAttribute, escapeJsonText, FAVICON_LINK, THEME_BOOTSTRAP, VIEWER_CHROME_CSS } from "../chrome/theme.ts";
import { embedAttributes, embedLinkScript, embedPageTitle } from "../embed-bridge.ts";
import { shellScript } from "../shell-script.ts";
import { SHARE_LIVE_SCRIPT, type ShareLiveConfig } from "../share-live-script.ts";
import {
  commentThreads,
  marginalComments,
  type ViewerBanner,
  type ViewerChrome,
  type ViewerMarginalComments,
  type ViewerModel,
  type ViewerRefresh,
} from "../model.ts";

const md = new MarkdownIt({ html: false, linkify: true });

export function renderMarkdownFragment(text: string): string {
  return md.render(text);
}

const DOCUMENT_CSS = `*{box-sizing:border-box}
.mdpage{width:660px;max-width:calc(100% - 48px);margin:0 auto;font:16px/1.65 system-ui,-apple-system,"Segoe UI",sans-serif;color:var(--fg);zoom:var(--vzoom,1)}
.mdpage h1,.mdpage h2,.mdpage h3,.mdpage h4{font-weight:600;line-height:1.2;letter-spacing:-0.02em;margin:1.4em 0 .5em}
.mdpage h1{font-size:36px;line-height:1.15;letter-spacing:-.02em;margin:0 0 14px}
.mdpage h2{font-size:21px;line-height:1.3;margin:28px 0 8px}
.mdpage a{color:var(--accent-text)}
.mdpage code{background:var(--surface);border:1px solid var(--line);border-radius:4px;padding:.1em .35em;font:0.92em ui-monospace,SFMono-Regular,Consolas,monospace}
.mdpage pre{background:var(--surface);border:1px solid var(--line);border-radius:8px;padding:12px 14px;overflow:auto}
.mdpage pre code{border:0;background:none;padding:0}
.mdpage table{border-collapse:collapse;margin:1em 0;width:100%}
.mdpage th,.mdpage td{border:1px solid var(--line-strong);padding:6px 10px;text-align:left}
.mdpage ul,.mdpage ol{margin:1em 0;padding-left:1.4em}
.mdpage ul{list-style:disc}
.mdpage ol{list-style:decimal}
.mdpage li{margin:.25em 0}
.mdpage li>ul,.mdpage li>ol{margin:.25em 0}
.mdpage th{background:var(--surface)}
.mdpage blockquote{margin:1em 0;padding:.1em 1em;border-left:3px solid var(--line-strong);color:var(--fg-muted)}
.mdpage img{max-width:100%}
.mdpage hr{border:0;border-top:1px solid var(--line);margin:2em 0}
.doc-stage{position:absolute;inset:0;overflow:auto;padding:52px 0 120px}
.docshell.full .doc-stage{padding-top:104px}
@container (max-width:680px){
.mdpage{max-width:calc(100% - 40px)}
.doc-stage{padding-top:32px}
.docshell.full .doc-stage{padding-top:104px}
}`;

const DOCUMENT_SHELL_CSS = `.docshell.solo .doc-stage{position:absolute;inset:0;padding-top:32px}`;

export type DeliveryTab = { tabId: string; name: string; href: string; current: boolean };

export type DeliveryDownload = { label: string; href: string };

export type DeliveryChrome = {
  readonly banner?: ViewerBanner | undefined;
  readonly tabs?: readonly DeliveryTab[] | undefined;
  readonly downloads?: readonly DeliveryDownload[] | undefined;
};

const SHARE_DOWNLOADS_CSS = `.share-downloads{width:660px;max-width:calc(100% - 48px);margin:0 auto 10px;font:13px/1.35 system-ui,-apple-system,"Segoe UI",sans-serif;color:var(--fg)}
.share-downloads summary{display:inline-flex;align-items:center;min-height:34px;padding:0 11px;border:1px solid var(--line);border-radius:8px;background:var(--bg);cursor:pointer;list-style:none}
.share-downloads summary::-webkit-details-marker{display:none}
.share-downloads summary::after{content:"";display:inline-block;width:6px;height:6px;margin-left:8px;border-right:1.5px solid currentColor;border-bottom:1.5px solid currentColor;transform:rotate(45deg) translateY(-2px)}
.share-downloads[open] summary::after{transform:rotate(-135deg) translateY(-2px)}
.share-download-menu{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}
.share-download-menu a{display:inline-flex;align-items:center;min-height:34px;padding:0 10px;border:1px solid var(--line);border-radius:8px;color:var(--fg);text-decoration:none;background:var(--bg)}
.share-download-menu a:hover{background:var(--surface)}
.share-downloads summary:focus-visible,.share-download-menu a:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
@media(max-width:640px){.share-downloads{max-width:calc(100% - 40px)}.share-downloads summary,.share-download-menu a{min-height:44px}}`;

const deliveryDownloadsMarkup = (downloads: readonly DeliveryDownload[] | undefined): string =>
  downloads === undefined || downloads.length === 0
    ? ""
    : `<details class="share-downloads"><summary>Download</summary><div class="share-download-menu" role="group" aria-label="Download formats">${downloads
        .map((item) => `<a href="${escapeAttribute(item.href)}">${escapeAttribute(item.label)}</a>`)
        .join("")}</div></details>`;

const SHARE_DELIVERY_CSS = `.share-tabs{display:flex;gap:4px;align-items:center;max-width:100%;margin:0 auto 14px;padding:0 4px 2px;overflow-x:auto;scrollbar-width:thin}
.share-tabs a{display:inline-flex;align-items:center;flex:none;min-height:36px;padding:0 12px;border-radius:8px;color:var(--fg-muted);font:13.5px/1.3 system-ui,-apple-system,"Segoe UI",sans-serif;text-decoration:none;white-space:nowrap}
.share-tabs a:hover{background:var(--surface);color:var(--fg)}
.share-tabs a[aria-current="page"]{background:var(--fg);color:var(--bg);font-weight:600}
.share-tabs a:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
@container (max-width:680px){.share-tabs{margin-bottom:10px}.share-tabs a{min-height:40px}}
@media(max-width:640px){.share-tabs{padding-left:20px;padding-right:20px}.share-tabs a{min-height:44px}}`;

const deliveryTabsMarkup = (tabs: readonly DeliveryTab[] | undefined): string =>
  tabs === undefined || tabs.length <= 1
    ? ""
    : `<nav class="share-tabs" aria-label="Document tabs">${tabs
        .map(
          (tab) =>
            `<a href="${escapeAttribute(tab.href)}"${tab.current ? ' aria-current="page"' : ""}>${escapeAttribute(tab.name)}</a>`,
        )
        .join("")}</nav>`;

export function markdownViewerPage(
  fragment: string,
  chrome: ViewerChrome,
  refresh: ViewerRefresh,
  comments?: ViewerMarginalComments,
  live?: ShareLiveConfig,
  shellInput?: ShellFacts | ArtifactBarIdentity,
  delivery?: DeliveryChrome,
): ArtifactPage {
  const docCss = fragment.includes('class="doc"') ? `\n${DOC_READING_CSS}` : "";
  const deliveryCss = delivery?.tabs !== undefined ? `\n${SHARE_DELIVERY_CSS}` : "";
  const downloadsCss =
    delivery?.downloads !== undefined && delivery.downloads.length > 0 ? `\n${SHARE_DOWNLOADS_CSS}` : "";
  const noticeCss = delivery?.banner === undefined ? "" : `\n${NOTICE_CSS}`;
  const banner = bannerMarkup(delivery?.banner);
  const tabsNav = deliveryTabsMarkup(delivery?.tabs);
  const downloads = deliveryDownloadsMarkup(delivery?.downloads);
  const liveBar =
    live === undefined
      ? ""
      : `<div class="share-live" id="share-live" hidden><div class="share-live-pill"><span class="share-live-mark" aria-hidden="true"></span><span class="share-live-text" role="status" aria-live="polite"></span><button type="button" hidden>Follow Agent</button></div></div>`;
  const liveTail =
    live === undefined
      ? ""
      : `\n<script type="application/json" id="share-live-config">${escapeJsonText(JSON.stringify(live))}</script>\n<script>\n${SHARE_LIVE_SCRIPT}\n</script>`;
  const commentsData =
    comments === undefined || comments.assets.script === ""
      ? ""
      : `<script type="application/json" id="viewer-comments-data">${escapeJsonText(JSON.stringify(comments.config))}</script>`;
  const assets = comments === undefined || comments.assets.script === "" ? [] : [comments.assets];
  const tail = commentsData === "" ? "" : `${commentsData}\n${assetsScripts(...assets)}`;
  const document = `${tabsNav}${downloads}${liveBar}<main class="mdpage" id="document">${fragment}</main>`;
  const providedFacts = shellInput !== undefined && !("artifactId" in shellInput) ? shellInput : undefined;
  const barIdentity = shellInput !== undefined && "artifactId" in shellInput ? shellInput : undefined;
  const shellFacts: ShellFacts | undefined =
    chrome !== "anonymous"
      ? undefined
      : (providedFacts ?? {
          kind: "doc",
          title: "Document",
          revisionNumber: refresh.revisionNumber,
          comments: comments !== undefined,
          openThreads:
            comments === undefined ? 0 : comments.config.threads.filter((thread) => thread.resolvedAt === null).length,
          scene: null,
          playing: false,
        });
  const poller = viewerRefreshScript(refresh);
  const pollerTag = poller === "" ? "" : `<script>\n${poller}\n</script>`;
  const bar =
    chrome === "embed" ? artifactBar(barIdentity === undefined ? { chrome } : { chrome, ...barIdentity }) : "";
  const embedAttrs =
    chrome === "embed"
      ? embedAttributes("ready", barIdentity?.artifactId, {
          id: barIdentity?.revisionId ?? null,
          number: barIdentity?.revisionNumber ?? null,
          sha256: barIdentity?.sha256 ?? null,
          current: barIdentity?.currentRevision === true,
        })
      : "";
  const documentTitle = chrome === "embed" ? embedPageTitle("ready") : "Document";
  const embedScript = chrome === "embed" ? `<script>\n${embedLinkScript()}\n</script>` : "";
  const body =
    shellFacts === undefined
      ? `<div class="docshell solo" id="docshell"><div class="doc-stage">${document}</div>${comments === undefined ? "" : commentsHost(true)}</div>`
      : publicShell({ facts: shellFacts, content: `<div class="vstage doc-stage">${document}</div>` });
  const html = `<!doctype html>
<html lang="en"${embedAttrs}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${documentTitle}</title>
${FAVICON_LINK}
${THEME_BOOTSTRAP}
${assets.length === 0 ? "" : assetsHead(...assets)}
<style>
${VIEWER_CHROME_CSS}
</style><style id="doc-styles">
${DOCUMENT_CSS}
${DOCUMENT_SHELL_CSS}${docCss}${deliveryCss}${downloadsCss}${noticeCss}
</style></head>
<body>${bar}${banner}${body}
${shellFacts === undefined ? "" : `<script>\n${shellScript()}\n</script>\n`}${pollerTag}
${tail}${liveTail}${embedScript}
</body></html>`;
  return { html, headers: { ...DOCUMENT_HEADERS } };
}

export const markdownView = (
  model: ViewerModel,
  fragment: string,
  live?: ShareLiveConfig,
  tabs?: readonly DeliveryTab[],
  downloads?: readonly DeliveryDownload[],
): ArtifactPage =>
  markdownViewerPage(
    fragment,
    model.chrome,
    model.refresh,
    marginalComments(model.comments),
    live,
    model.chrome === "anonymous"
      ? {
          kind: "doc",
          title: model.title,
          revisionNumber: model.refresh.revisionNumber,
          comments: model.comments.kind === "page",
          openThreads: commentThreads(model.comments).filter((thread) => thread.resolvedAt === null).length,
          scene: null,
          playing: false,
        }
      : {
          artifactId: model.id,
          kind: model.kind,
          title: model.title,
          revisionNumber: model.revision.number,
          revisionId: model.revision.id,
          sha256: model.revision.sha256,
          currentRevision: model.currentRevision,
        },
    {
      ...(model.banner === undefined ? {} : { banner: model.banner }),
      ...(tabs === undefined ? {} : { tabs }),
      ...(downloads === undefined ? {} : { downloads }),
    },
  );
