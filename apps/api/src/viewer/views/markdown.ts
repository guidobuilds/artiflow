import MarkdownIt from "markdown-it";

import { DOC_V2_READING_CSS } from "@artiflow/domain/doc-v2-render";

import { assetsHead, assetsScripts } from "../assets.ts";
import { bannerMarkup, DOCUMENT_HEADERS, NOTICE_CSS, viewerRefreshScript, type ArtifactPage } from "../artifact.ts";
import { artifactBar, publicShell, type ArtifactBarIdentity } from "../chrome/bar.ts";
import { commentsHost } from "../chrome/panel.ts";
import type { ShellFacts } from "../chrome/shell-cells.ts";
import { escapeAttribute, escapeJsonText, FAVICON_LINK, THEME_BOOTSTRAP, VIEWER_CHROME_CSS } from "../chrome/theme.ts";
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

export type ShareBlockRef = { blockId: string; line: number; hash: string; kind: string };

type MarkdownToken = ReturnType<typeof md.parse>[number];

const PENDING_INLINE = "[!pending]";

const pendingIntentOfGroup = (group: readonly MarkdownToken[]): string | null => {
  if (group[0]?.type !== "blockquote_open") return null;
  const inlines = group.filter((token) => token.type === "inline");
  const first = inlines[0];
  if (first === undefined) return null;
  const content = first.content.trimStart();
  if (!content.startsWith(PENDING_INLINE)) return null;
  return [content.slice(PENDING_INLINE.length), ...inlines.slice(1).map((token) => token.content)]
    .map((part) => part.replace(/\s+/g, " ").trim())
    .filter((part) => part.length > 0)
    .join(" ");
};

const groupEnd = (tokens: readonly MarkdownToken[], start: number): number => {
  const first = tokens[start];
  if (first === undefined || first.nesting !== 1) return start;
  let depth = 0;
  for (let index = start; index < tokens.length; index += 1) {
    depth += tokens[index]?.nesting ?? 0;
    if (depth === 0) return index;
  }
  return tokens.length - 1;
};

export function renderShareMarkdown(text: string, blocks: readonly ShareBlockRef[] = []): string {
  if (blocks.length === 0 && !text.includes(PENDING_INLINE)) return md.render(text);
  const tokens = md.parse(text, {});
  const byLine = new Map(blocks.map((block) => [block.line, block] as const));
  let html = "";
  let index = 0;
  while (index < tokens.length) {
    const end = groupEnd(tokens, index);
    const group = tokens.slice(index, end + 1);
    const head = group[0];
    const line = head?.map ? head.map[0] + 1 : null;
    const block = line === null ? undefined : byLine.get(line);
    const intent = pendingIntentOfGroup(group);
    if (intent !== null) {
      const id =
        block === undefined
          ? ""
          : ` data-block-id="${md.utils.escapeHtml(block.blockId)}" data-block-hash="${md.utils.escapeHtml(block.hash)}"`;
      const reservation =
        block?.kind === "pending" ? ` data-reservation-id="${md.utils.escapeHtml(block.blockId)}"` : "";
      html += `<p class="share-pending"${id}${reservation}><span class="share-pending-intent">${md.utils.escapeHtml(intent)}</span></p>\n`;
    } else {
      if (head !== undefined && block !== undefined) {
        head.attrSet("data-block-id", block.blockId);
        head.attrSet("data-block-hash", block.hash);
      }
      html += md.renderer.render(group, md.options, {});
    }
    index = end + 1;
  }
  return html;
}

export const SHARE_PENDING_CSS = `.mdpage .share-pending{position:relative;margin:.55em 0;color:var(--fg-muted);opacity:.85}
.mdpage .share-pending::before{content:"[";margin-right:.08em;opacity:.7}
.mdpage .share-pending::after{content:"]";margin-left:.08em;opacity:.7}
.mdpage .share-pending:not(:has(.share-pending-intent:not(:empty)))::after{content:"Space for the agent]"}
.mdpage .share-pending[data-agent]{opacity:1}
.mdpage .share-pending[data-agent]::before,.mdpage .share-pending[data-agent]::after{color:var(--accent-text)}
.share-agent-caret{position:relative;display:inline-block;width:0;height:1.1em;margin:0 1px 0 3px;border-left:2px solid var(--accent);vertical-align:-.16em;pointer-events:none;animation:share-blink 1.1s steps(1,end) infinite}
.share-agent-caret>span{position:absolute;bottom:calc(100% + 3px);left:-2px;padding:1px 5px;border-radius:3px;background:var(--accent);color:var(--accent-fg);font:600 11px/1.35 system-ui,-apple-system,"Segoe UI",sans-serif;white-space:nowrap}
@keyframes share-blink{0%,55%{border-left-color:var(--accent)}56%,100%{border-left-color:transparent}}
.mdpage .share-reveal{-webkit-mask-image:linear-gradient(to bottom,#000 40%,transparent 60%);mask-image:linear-gradient(to bottom,#000 40%,transparent 60%);-webkit-mask-size:100% 250%;mask-size:100% 250%;-webkit-mask-repeat:no-repeat;mask-repeat:no-repeat;animation:share-reveal var(--share-reveal-ms,600ms) cubic-bezier(.25,.6,.35,1) var(--share-reveal-delay,0ms) both}
@keyframes share-reveal{from{-webkit-mask-position:0 100%;mask-position:0 100%}to{-webkit-mask-position:0 0;mask-position:0 0}}
.share-live{position:fixed;top:58px;left:0;right:0;z-index:5;display:flex;justify-content:flex-end;max-width:56rem;height:0;margin:0 auto;padding:0 24px;pointer-events:none}
.share-live[hidden]{display:none}
.share-live-pill{display:inline-flex;align-items:center;gap:8px;max-width:100%;min-height:30px;margin-top:2px;padding:0 12px 0 11px;border:1px solid var(--line);border-radius:999px;background:color-mix(in srgb,var(--bg) 90%,transparent);-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px);color:var(--fg-muted);font:12.5px/1.3 system-ui,-apple-system,"Segoe UI",sans-serif;pointer-events:auto}
.share-live-pill:has(button:not([hidden])){padding-right:4px}
.share-live-mark{flex:none;width:6px;height:6px;border-radius:50%;background:var(--fg-muted)}
.share-live[data-live="true"] .share-live-mark{background:var(--accent);animation:share-breathe 2.4s ease-in-out infinite}
.share-live-text{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.share-live button{position:relative;flex:none;height:24px;padding:0 9px;border:0;border-radius:999px;background:var(--surface);color:var(--fg);font:inherit;font-weight:500;cursor:pointer}
.share-live button::before{content:"";position:absolute;inset:-10px -4px}
.share-live button:focus-visible{outline:2px solid var(--fg);outline-offset:2px}
@keyframes share-breathe{0%,100%{opacity:1}50%{opacity:.35}}
.share-gone{margin:2em 0;color:var(--fg-muted)}
@media(max-width:640px){.share-live{padding:0 16px}}
@media(prefers-reduced-motion:reduce){.share-agent-caret,.share-live[data-live="true"] .share-live-mark{animation:none}.mdpage .share-reveal{-webkit-mask-image:none;mask-image:none;animation:none}}`;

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
  const shareCss = live !== undefined || fragment.includes('class="share-pending"') ? `\n${SHARE_PENDING_CSS}` : "";
  const docV2Css = fragment.includes('class="docv2"') ? `\n${DOC_V2_READING_CSS}` : "";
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
          kind: "markdown",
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
  const body =
    shellFacts === undefined
      ? `<div class="docshell solo" id="docshell"><div class="doc-stage">${document}</div>${comments === undefined ? "" : commentsHost(true)}</div>`
      : publicShell({ facts: shellFacts, content: `<div class="vstage doc-stage">${document}</div>` });
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Document</title>
${FAVICON_LINK}
${THEME_BOOTSTRAP}
${assets.length === 0 ? "" : assetsHead(...assets)}
<style>
${VIEWER_CHROME_CSS}
</style><style id="doc-styles">
${DOCUMENT_CSS}
${DOCUMENT_SHELL_CSS}${shareCss}${docV2Css}${deliveryCss}${downloadsCss}${noticeCss}
</style></head>
<body>${bar}${banner}${body}
${shellFacts === undefined ? "" : `<script>\n${shellScript()}\n</script>\n`}${pollerTag}
${tail}${liveTail}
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
          kind: "markdown",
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
        },
    {
      ...(model.banner === undefined ? {} : { banner: model.banner }),
      ...(tabs === undefined ? {} : { tabs }),
      ...(downloads === undefined ? {} : { downloads }),
    },
  );
