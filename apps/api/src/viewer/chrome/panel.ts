import { iconSvg } from "./icons.ts";

export const commentsHost = (mounted: boolean): string =>
  mounted ? `<div id="viewer-comments" class="viewer-comments"></div>` : "";

export const shellCommentsClass = (mounted: boolean): string => (mounted ? " comments-available" : "");

export const commentsPanel = (mounted: boolean): string =>
  mounted
    ? `<aside class="vpanel" id="vcomments-panel" aria-label="Comments">
<div class="vpanel-head"><h2>Comments</h2><span class="sp"></span><button type="button" class="vb" data-control="comments-close" aria-label="Close" data-tip="Close\u2003Esc">${iconSvg("x")}</button></div>
${commentsHost(true)}
</aside>`
    : "";

export const PANEL_CSS = `.docshell.comments-visible .vpanel{display:block}
.vpanel{display:none;position:absolute;top:52px;right:0;bottom:0;z-index:16;width:320px;padding:8px 14px;border-left:1px solid var(--line);background:var(--bg);overflow-y:auto;overflow-x:hidden}
.vpanel-head{display:flex;align-items:center;gap:2px;height:44px;margin-right:-6px}
.vpanel-head h2{margin:0;font-size:15px;font-weight:600}
.docshell.comments-visible .viewer-comments{display:block;position:relative;overflow:hidden}
.viewer-comments{display:block}
.docshell.comments-visible .vstage{right:320px}
.docshell.comments-visible .vdock.r{right:336px}
.docshell.comments-visible .vdock.r .zb{display:none}
.docshell.comments-visible .vtools{left:calc(50% - 160px)}
@container (max-width:680px){
.docshell.comments-visible .vstage{right:0;bottom:55%}
.docshell.comments-visible .vpanel{top:45%;left:0;width:auto;border-left:0;border-top:1px solid var(--line-strong);z-index:26;padding:8px 14px}
.docshell.comments-visible .vpanel-head{height:44px}
.vpanel-head .vb{min-width:44px;height:44px}
.docshell.comments-visible .vtools{left:76px}
}`;

export const DOCUMENT_PANEL_CSS = `.docshell .vstage{scrollbar-gutter:stable}
.docshell.comments-visible .mdpage{margin-left:auto;margin-right:auto}`;
