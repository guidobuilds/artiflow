import { KIND_CAPABILITIES } from "@artiflow/domain/kinds";

export type ViewerCapabilities = Record<string, { viewer: string } | undefined>;

const scriptJson = (value: unknown): string =>
  JSON.stringify(value).replace(
    /[<>&\u2028\u2029]/g,
    (char) => "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0"),
  );

export const viewerScriptMap = (capabilities: ViewerCapabilities): string =>
  scriptJson(Object.fromEntries(Object.entries(capabilities).map(([kind, row]) => [kind, row?.viewer ?? null])));

export const VIEWER_DOCUMENT_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-src 'self'; base-uri 'none'; form-action 'none'";

export type ViewerOptions = { imageOrigin?: string; artifactOrigin?: string };

const CSP_SAFE_ORIGIN = /^https?:\/\/[a-z0-9._:\-[\]]+$/i;

export const viewerImageOrigin = (value: string | undefined): string | null => {
  if (value === undefined) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return CSP_SAFE_ORIGIN.test(url.origin) ? url.origin : null;
  } catch {
    return null;
  }
};

export const SCENE_DOCUMENT_CSP = (imageOrigin?: string): string =>
  `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src ${viewerImageOrigin(imageOrigin) ?? "'none'"}; frame-src data:; base-uri 'none'; form-action 'none'`;

const statusEyeIcon =
  "M2.500 12S6 5.500 12 5.500 21.500 12 21.500 12 18 18.500 12 18.500 2.500 12 2.500 12z M9.5 12a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0 -5 0z";
const openInArtiflowIcon = "M14 4h6v6M20 4l-9 9M18 14v6H4V6h6";
const kindIconPaths = {
  html: "M14 3H5v18h14V8z M14 3v5h5M10 12l-2 2 2 2M14 12l2 2-2 2",
  markdown: "M14 3H5v18h14V8z M14 3v5h5M8 17v-5m0 0-1.8 1.8M8 12l1.8 1.8M16 12v5m0 0 1.8-1.8M16 17l-1.8-1.8",
  canvas: "M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4 M8 8h8v8h-8z",
  deck: "M3 8h18v12h-18z M6 4h12",
  unknown: "M14 3H5v18h14V8z M14 3v5h5M8 17v-5m0 0-1.8 1.8M8 12l1.8 1.8M16 12v5m0 0 1.8-1.8M16 17l-1.8-1.8",
} as const;

export const mcpAppsViewerHtml = (
  capabilities: ViewerCapabilities = KIND_CAPABILITIES,
  options: ViewerOptions = {},
): string => `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Artiflow</title>
<style>
  :root { color-scheme: light dark; --bg: light-dark(#fff, #0b0f0d); --raised: light-dark(#fff, #151b17); --sf2: light-dark(#e9e9e6, #262e29); --line: light-dark(#e6e6e4, #262f29); --line2: light-dark(#cfcfcb, #3f4a43); --fg: light-dark(#0f1d16, #f4f4f2); --mut: light-dark(#545b57, #a9b0ab); --off: light-dark(#8d938f, #717c75); --acc: light-dark(#fa5a1e, #ff6a2b); --bad: light-dark(#b42318, #ff8f84); }
  * { box-sizing: border-box; }
  html, body { height: 100%; }
  body { margin: 0; background: var(--bg); color: var(--fg); font: 14px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; }
  #bar { display: flex; align-items: center; gap: 2px; height: 52px; padding: 0 8px; border-bottom: 1px solid var(--line); background: var(--bg); }
  .grp { display: flex; align-items: center; gap: 2px; min-width: 0; }
  .grp.l { flex: 1 1 auto; }
  .grp.r { flex: none; }
  .logo { padding: 0 8px; font-size: 16px; font-weight: 600; letter-spacing: -.03em; white-space: nowrap; }
  .logo::after { content: ""; display: inline-block; width: 6px; height: 6px; margin-left: 2px; border-radius: 50%; background: var(--acc); }
  .b { display: inline-flex; align-items: center; justify-content: center; gap: 6px; flex: none; min-width: 36px; height: 36px; padding: 0 8px; border: 0; border-radius: 8px; background: none; color: inherit; font: inherit; font-size: 13px; white-space: nowrap; transition: background-color .12s; }
  button.b { cursor: pointer; }
  .b:hover { background: var(--sf2); }
  .b[aria-disabled="true"] { color: var(--off); cursor: not-allowed; }
  .b[aria-disabled="true"]:hover { background: none; }
  .b svg, .st svg { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: square; flex: none; display: block; }
  .b[hidden], .st[hidden], .ver[hidden], #frame[hidden], #text[hidden] { display: none; }
  .title { flex: 0 1 auto; max-width: 320px; font-size: 14px; font-weight: 600; }
  .title .tt { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .st { display: inline-flex; align-items: center; gap: 6px; flex: 0 1 auto; min-width: 0; height: 36px; padding: 0 8px; font-size: 13px; white-space: nowrap; }
  #status { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  #status.error { color: var(--bad); }
  .ver { display: inline-flex; align-items: center; flex: none; height: 36px; padding: 0 8px; font-size: 13px; font-variant-numeric: tabular-nums; }
  #frame { display: block; width: 100%; height: calc(100% - 52px); border: 0; background: var(--bg); }
  #text { margin: 0; height: calc(100% - 52px); overflow: auto; padding: 12px 16px; font: 13px/1.5 ui-monospace, SFMono-Regular, monospace; white-space: pre-wrap; overflow-wrap: anywhere; }
  :focus-visible { outline: 2px solid var(--acc); outline-offset: 1px; }
  @media (max-width: 680px) {
    #bar { padding: 0 4px; gap: 0; }
    .grp { gap: 0; }
    .b { min-width: 40px; height: 44px; padding: 0 6px; }
    .title { flex: 1 1 0; justify-content: flex-start; }
    .title .ti { display: none; }
    .logo { padding: 0 6px; }
  }
  @media (prefers-reduced-motion: reduce) { * { transition: none !important; } }
</style>
</head>
<body>
<div id="bar"><div class="grp l"><span class="logo">artiflow</span><span class="b title" id="title" hidden><span class="ti" id="title-icon" aria-hidden="true"></span><span class="tt" id="title-text"></span></span><span class="st"><span id="status-icon" aria-hidden="true" hidden><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${statusEyeIcon}"></path></svg></span><span id="status">Connecting…</span></span><span class="ver" id="version" hidden></span></div><div class="grp r"><button id="open-link" class="b" type="button" hidden aria-label="Open in Artiflow" title="Open in Artiflow"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${openInArtiflowIcon}"></path></svg><span>Open in Artiflow</span></button></div></div>
<pre id="text" hidden></pre>
<iframe id="frame" hidden sandbox="allow-scripts" title="Artifact preview"></iframe>
<script>
"use strict";
var statusEl = document.getElementById("status");
var statusIconEl = document.getElementById("status-icon");
var titleEl = document.getElementById("title");
var titleIconEl = document.getElementById("title-icon");
var titleTextEl = document.getElementById("title-text");
var versionEl = document.getElementById("version");
var openLinkEl = document.getElementById("open-link");
var textEl = document.getElementById("text");
var frameEl = document.getElementById("frame");
var VIEWER_STATUS = "You can view";
var DOCUMENT_CSP = "${VIEWER_DOCUMENT_CSP}";
var SCENE_DOCUMENT_CSP = "${SCENE_DOCUMENT_CSP(options.imageOrigin)}";
var ARTIFACT_ORIGIN = ${scriptJson(viewerImageOrigin(options.artifactOrigin))};
var HOST_TOOL_CALL_CAP_MS = 4 * 60 * 1000;
var REQUEST_TIMEOUT_MS = HOST_TOOL_CALL_CAP_MS - 60 * 1000;
var loadSeq = 0;
var currentBlobUrl = null;
var currentArtifactId = null;
var canonicalUrl = null;
var requestedCanonicalUrls = Object.create(null);
var requestedMetadata = Object.create(null);
var pinned = null;
var renderedSha256 = null;
var KIND_ICONS = ${scriptJson(kindIconPaths)};

function setStatus(message, isError) {
  statusEl.textContent = message;
  statusEl.className = isError ? "error" : "";
  statusEl.hidden = false;
  statusIconEl.hidden = message !== VIEWER_STATUS;
}

function resetMetadataBar() {
  titleEl.hidden = true;
  titleIconEl.innerHTML = "";
  titleTextEl.textContent = "";
  versionEl.hidden = true;
  versionEl.textContent = "";
}

function showMetadataBar(payload) {
  var title = typeof payload.title === "string" ? payload.title : "";
  var revisionNumber = typeof payload.revisionNumber === "number" ? payload.revisionNumber : 0;
  if (title !== "") {
    var path = KIND_ICONS[payload.kind] || KIND_ICONS.unknown;
    titleIconEl.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + path + '"></path></svg>';
    titleTextEl.textContent = title;
    titleEl.hidden = false;
  }
  if (revisionNumber > 0) {
    versionEl.textContent = "v" + revisionNumber;
    versionEl.hidden = false;
  }
}

async function loadMetadataBar(artifactId, seq) {
  if (requestedMetadata[artifactId]) return;
  requestedMetadata[artifactId] = true;
  try {
    var result = await sendRequest("tools/call", {
      name: "artifact_get",
      arguments: { artifactId: artifactId, metadataOnly: true }
    });
    if (seq !== loadSeq) return;
    if (!result || result.isError === true) return;
    var payload = toolPayload(result);
    if (!payload) return;
    showMetadataBar(payload);
  } catch (error) {}
}

function canonicalHint() {
  if (!currentArtifactId) return "";
  return " Open it in the dashboard: /artifact/" + encodeURIComponent(currentArtifactId) + ".";
}

function revokeCurrentBlob() {
  if (currentBlobUrl !== null) {
    URL.revokeObjectURL(currentBlobUrl);
    currentBlobUrl = null;
  }
}

function cancelPending() {
  for (var key in pending) {
    var entry = pending[key];
    delete pending[key];
    if (entry.timer !== undefined) clearTimeout(entry.timer);
    entry.reject(new Error("request cancelled"));
  }
}

function teardownPreviousLoad() {
  cancelPending();
  loadSeq++;
  revokeCurrentBlob();
  frameEl.hidden = true;
  textEl.hidden = true;
  resetMetadataBar();
}

var nextId = 1;
var pending = Object.create(null);
function sendRequest(method, params) {
  var id = nextId++;
  return new Promise(function (resolve, reject) {
    var entry = {
      resolve: function (value) { clearTimeout(entry.timer); resolve(value); },
      reject: function (error) { clearTimeout(entry.timer); reject(error); },
      timer: undefined
    };
    entry.timer = setTimeout(function () {
      if (pending[id] !== entry) return;
      delete pending[id];
      reject(new Error(method + " did not answer within " + REQUEST_TIMEOUT_MS + " ms"));
    }, REQUEST_TIMEOUT_MS);
    pending[id] = entry;
    window.parent.postMessage({ jsonrpc: "2.0", id: id, method: method, params: params }, "*");
  });
}
var nextOpenId = 1;
var openPending = Object.create(null);
function requestHostOpen(url) {
  var id = "open-" + nextOpenId++;
  return new Promise(function (resolve, reject) {
    var entry = {
      resolve: function (value) { clearTimeout(entry.timer); delete openPending[id]; resolve(value); },
      reject: function (error) { clearTimeout(entry.timer); delete openPending[id]; reject(error); },
      timer: undefined
    };
    entry.timer = setTimeout(function () {
      if (openPending[id] !== entry) return;
      delete openPending[id];
      reject(new Error("ui/open-link did not answer within 3000 ms"));
    }, 3000);
    openPending[id] = entry;
    window.parent.postMessage({ jsonrpc: "2.0", id: id, method: "ui/open-link", params: { url: url } }, "*");
  });
}
function sendNotification(method, params) {
  window.parent.postMessage({ jsonrpc: "2.0", method: method, params: params }, "*");
}

function base64Decode(value) {
  var binary = atob(value);
  var bytes = new Uint8Array(binary.length);
  for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

function metadataOf(params) {
  var out = { artifactId: null, revisionId: null, sha256: null, url: null };
  var fill = function (structured, allowUrl) {
    if (!structured || typeof structured !== "object") return false;
    if (typeof structured.artifactId === "string") out.artifactId = structured.artifactId;
    if (typeof structured.revisionId === "string") out.revisionId = structured.revisionId;
    if (typeof structured.sha256 === "string") out.sha256 = structured.sha256;
    if (allowUrl && typeof structured.url === "string") out.url = structured.url;
    return out.artifactId !== null;
  };
  var structured = params && params.structuredContent;
  if (fill(structured, true)) return out;
  try {
    var parsed = JSON.parse(params && params.content && params.content[0] && params.content[0].text);
    fill(parsed, false);
  } catch (error) {}
  return out;
}

function isCanonicalArtifactUrl(url, artifactId) {
  if (typeof url !== "string" || typeof artifactId !== "string" || artifactId === "") return false;
  if (typeof ARTIFACT_ORIGIN !== "string") return false;
  return url === ARTIFACT_ORIGIN + "/artifact/" + encodeURIComponent(artifactId);
}

function openInBrowser(url) {
  if (typeof window.open !== "function") return false;
  try {
    return window.open(url, "_blank", "noopener,noreferrer") !== null;
  } catch (error) {
    return false;
  }
}

function requestCanonicalOpen(url, force) {
  if (!url) return;
  if (!force && requestedCanonicalUrls[url]) return;
  requestedCanonicalUrls[url] = true;
  requestHostOpen(url).then(
    function (result) {
      if (result && result.isError === true) openInBrowser(url);
    },
    function () {
      openInBrowser(url);
    }
  );
}

function showCanonicalLink(url, artifactId) {
  if (!isCanonicalArtifactUrl(url, artifactId)) {
    canonicalUrl = null;
    openLinkEl.hidden = true;
    return;
  }
  canonicalUrl = url;
  openLinkEl.hidden = false;
  requestCanonicalOpen(url, false);
}

function showHtml(html) {
  showDocument(html, DOCUMENT_CSP);
}

function showDocument(html, policy) {
  textEl.hidden = true;
  frameEl.hidden = false;
  currentBlobUrl = URL.createObjectURL(new Blob([withCspAfterDoctype(html, policy)], { type: "text/html" }));
  frameEl.src = currentBlobUrl;
}

function withCspAfterDoctype(html, policy) {
  var meta = '<meta http-equiv="Content-Security-Policy" content="' + policy + '">';
  var doctype = html.slice(0, 200).toLowerCase().indexOf("<!doctype");
  var close = doctype === -1 ? -1 : html.indexOf(">", doctype);
  if (close === -1) return meta + html;
  return html.slice(0, close + 1) + meta + html.slice(close + 1);
}

var KIND_VIEWERS = ${viewerScriptMap(capabilities)};

function viewerIsSandboxedDocument(kind) {
  return KIND_VIEWERS[kind] === "sandboxed-html";
}

function viewerRendersScene(kind) {
  return KIND_VIEWERS[kind] === "scene";
}

function showText(text) {
  frameEl.hidden = true;
  textEl.hidden = false;
  textEl.textContent = text;
}

function showPayload(payload) {
  var content = typeof payload.contentBase64 === "string" ? base64Decode(payload.contentBase64) : null;
  if (content === null) { setStatus("This artifact has no readable content." + canonicalHint(), true); return false; }
  if (viewerIsSandboxedDocument(payload.kind)) showHtml(content);
  else if (payload.kind === "markdown" && typeof payload.documentHtml === "string" && payload.documentHtml !== "")
    showDocument(payload.documentHtml, DOCUMENT_CSP);
  else showText(content);
  setStatus(VIEWER_STATUS, false);
  return true;
}

function toolPayload(result) {
  var payload = result && result.structuredContent;
  if (payload && typeof payload === "object") return payload;
  try {
    var parsed = JSON.parse(result && result.content && result.content[0] && result.content[0].text);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch (error) {
    return null;
  }
}

async function loadSceneDocument(artifactId) {
  var result = await sendRequest("tools/call", { name: "artifact_get_scene", arguments: { artifactId: artifactId } });
  if (result && result.isError) {
    setStatus("The scene could not be read: " + JSON.stringify(result.content) + canonicalHint(), true);
    return null;
  }
  var payload = toolPayload(result);
  var html = payload === null ? null : payload.documentHtml;
  if (typeof html !== "string" || html === "") {
    setStatus("The scene response carried no document." + canonicalHint(), true);
    return null;
  }
  return html;
}

async function loadArtifact(artifactId, revisionId) {
  var seq = loadSeq;
  currentArtifactId = artifactId;
  setStatus("Loading artifact…", false);
  try {
    var result = await sendRequest("tools/call", {
      name: "artifact_get",
      arguments: revisionId ? { artifactId: artifactId, revisionId: revisionId } : { artifactId: artifactId }
    });
    if (seq !== loadSeq) return;
    if (result && result.isError) { setStatus("The artifact could not be read: " + JSON.stringify(result.content) + canonicalHint(), true); return; }
    var payload = toolPayload(result);
    if (!payload) { setStatus("The artifact response was empty." + canonicalHint(), true); return; }
    var rendered = false;
    if (viewerRendersScene(payload.kind)) {
      var documentHtml = await loadSceneDocument(artifactId);
      if (seq !== loadSeq) return;
      if (documentHtml === null) return;
      showDocument(documentHtml, SCENE_DOCUMENT_CSP);
      setStatus(VIEWER_STATUS, false);
      rendered = true;
    } else {
      rendered = showPayload(payload);
    }
    if (typeof payload.sha256 === "string") renderedSha256 = payload.sha256;
    if (rendered) loadMetadataBar(artifactId, seq);
  } catch (error) {
    if (seq !== loadSeq) return;
    setStatus("The artifact could not be loaded: " + (error && error.message ? error.message : error) + canonicalHint(), true);
  }
}

async function main() {
  try {
    await sendRequest("ui/initialize", {
      protocolVersion: "2026-01-26",
      clientInfo: { name: "artiflow-viewer", version: "0.1.0" },
      appCapabilities: { availableDisplayModes: ["inline", "fullscreen"] }
    });
    sendNotification("ui/notifications/initialized", {});
    setStatus("Connecting…", false);
  } catch (error) {
    setStatus("This host does not support MCP Apps.", true);
  }
}

function sameRenderedBytes(metadata) {
  return renderedSha256 !== null && metadata.sha256 === renderedSha256;
}

openLinkEl.onclick = function () {
  if (!canonicalUrl) return;
  if (openInBrowser(canonicalUrl)) return;
  requestCanonicalOpen(canonicalUrl, true);
};

window.addEventListener("message", function (event) {
  if (event.source !== window.parent) return;
  var data = event.data;
  if (!data || data.jsonrpc !== "2.0") return;
  if (data.id !== undefined && openPending[data.id]) {
    var openEntry = openPending[data.id];
    if (data.error) openEntry.reject(new Error(data.error.message || JSON.stringify(data.error)));
    else openEntry.resolve(data.result);
    return;
  }
  if (data.id !== undefined && pending[data.id]) {
    var entry = pending[data.id];
    delete pending[data.id];
    if (data.error) entry.reject(new Error(data.error.message || JSON.stringify(data.error)));
    else entry.resolve(data.result);
    return;
  }
  if (data.method === "ui/notifications/tool-result") {
    var metadata = metadataOf(data.params);
    if (!metadata.artifactId) {
      teardownPreviousLoad();
      showCanonicalLink(null, null);
      setStatus("No artifact was created by this tool call.", true);
      return;
    }
    if (sameRenderedBytes(metadata)) {
      showCanonicalLink(metadata.url, metadata.artifactId);
      pinned = metadata;
      return;
    }
    teardownPreviousLoad();
    delete requestedMetadata[metadata.artifactId];
    pinned = metadata;
    showCanonicalLink(metadata.url, metadata.artifactId);
    loadArtifact(metadata.artifactId, metadata.revisionId);
  }
});

main();
</script>
</body>
</html>
`;
