import { SHARE_LIVE_CONNECTION, SHARE_LIVE_PHASE, SHARE_LIVE_RESYNC } from "./share-live-script.ts";
import { SHARE_CANVAS_CHANNEL, SHARE_CANVAS_VERSION } from "./views/canvas-live-controller.ts";

export type ShareCanvasLiveConfig = {
  readonly snapshotUrl: string;
  readonly eventsUrl: string;
  readonly fragmentUrl: string;
  readonly metaUrl: string;
};

export const SHARE_CANVAS_LIVE_CSS = `.docshell{position:relative}
.share-live{position:absolute;top:12px;left:50%;z-index:5;display:flex;justify-content:center;max-width:calc(100% - 160px);transform:translateX(-50%);pointer-events:none}
.share-live[hidden]{display:none}
.share-live-pill{display:inline-flex;align-items:center;gap:8px;min-width:0;max-width:100%;min-height:30px;padding:0 12px 0 11px;border:1px solid var(--line);border-radius:999px;background:color-mix(in srgb,var(--bg) 90%,transparent);-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px);color:var(--fg-muted);font:12.5px/1.3 system-ui,-apple-system,"Segoe UI",sans-serif;pointer-events:auto}
.share-live-pill:has(button:not([hidden])){padding-right:4px}
.share-live-mark{flex:none;width:6px;height:6px;border-radius:50%;background:var(--fg-muted)}
.share-live[data-live="true"] .share-live-mark{background:#ff6a2b;animation:share-breathe 2.4s ease-in-out infinite}
.share-live-text{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.share-live button{position:relative;flex:none;height:24px;padding:0 9px;border:0;border-radius:999px;background:var(--hover);color:var(--fg);font:inherit;font-weight:500;cursor:pointer}
.share-live button[hidden]{display:none}
.share-live button::before{content:"";position:absolute;inset:-10px -4px}
.share-live button:focus-visible{outline:2px solid var(--fg);outline-offset:2px}
.share-gone{display:grid;place-content:center;height:100%;margin:0;color:var(--fg-muted);font:14px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
@keyframes share-breathe{0%,100%{opacity:1}50%{opacity:.35}}
@media(max-width:640px){.share-live{top:52px;max-width:calc(100% - 24px)}}
@media(prefers-reduced-motion:reduce){.share-live[data-live="true"] .share-live-mark{animation:none}}`;

export const SHARE_CANVAS_LIVE_BAR = `<div class="share-live" id="share-live" hidden><div class="share-live-pill"><span class="share-live-mark" aria-hidden="true"></span><span class="share-live-text" role="status" aria-live="polite"></span><button type="button" hidden>Follow Agent</button></div></div>`;

export const SHARE_CANVAS_LIVE_SCRIPT = `(() => {
  const configNode = document.getElementById("share-live-config");
  const shell = document.getElementById("docshell");
  const bar = document.getElementById("share-live");
  const canvas = shell === null ? null : shell.querySelector("iframe");
  if (configNode === null || bar === null || canvas === null) return;
  const config = JSON.parse(configNode.textContent || "{}");
  const text = bar.querySelector(".share-live-text");
  const followButton = bar.querySelector("button");
  let progress = -1;
  let shareable = -1;
  let joining = true;
  let source = null;
  let closed = false;
  let attempt = 0;
  let retry = null;
  let following = true;
  let target = null;
  let fetching = false;
  let applied = "";
  let wanted = "";
  let ready = false;
  let held = null;

${SHARE_LIVE_PHASE}  const planOf = (snapshot) =>
    [snapshot.generation.sessionId, snapshot.generation.status, snapshot.shareableSeq]
      .concat(snapshot.generation.reservations.map((entry) => entry.id + ":" + entry.state))
      .join(" ");

  const send = (message) => {
    if (canvas.contentWindow === null) return;
    canvas.contentWindow.postMessage(Object.assign({ channel: "${SHARE_CANVAS_CHANNEL}", version: ${SHARE_CANVAS_VERSION} }, message), "*");
  };

  const syncFollow = () => {
    if (followButton === null) return;
    followButton.hidden = following || target === null || bar.dataset.live !== "true";
  };

  const tell = (update) => {
    const message = { kind: "state", update: update, target: target, live: bar.dataset.live === "true", joining: joining };
    if (ready) send(message);
    else held = update === null && held !== null ? Object.assign(message, { update: held.update }) : message;
  };

${SHARE_LIVE_RESYNC}  let revisionTimer = null;
  const stale = () => wanted !== applied;

  const loadFragment = async () => {
    if (fetching || ended) return;
    fetching = true;
    holdResync();
    let again = false;
    try {
      while (stale()) {
        again = true;
        const asked = wanted;
        const response = await fetch(config.fragmentUrl, { headers: { accept: "application/json" }, credentials: "omit" });
        if (ended) return;
        if (response.status === 404) {
          again = !(await confirmGone());
          break;
        }
        if (!response.ok) {
          again = transient(response.status);
          break;
        }
        const body = await response.json();
        if (ended) return;
        if (typeof body.shareableSeq !== "number" || typeof body.surface !== "string") break;
        if (body.current === false) {
          again = false;
          location.reload();
          return;
        }
        again = false;
        applied = asked;
        shareable = Math.max(shareable, body.shareableSeq);
        tell(body);
      }
    } catch (error) {
    } finally {
      fetching = false;
    }
    if (ended) return;
    if (again) resyncLater(loadFragment);
    else settleResync();
    if (stale()) tell(null);
  };

  const render = (snapshot) => {
    const phase = phaseOf(snapshot.generation);
    const live = phase.kind === "preparing" || phase.kind === "writing" || phase.kind === "working" || phase.kind === "waiting";
    bar.hidden = false;
    bar.dataset.live = live ? "true" : "false";
    bar.dataset.phase = phase.kind;
    if (text !== null) text.textContent = phase.label.replace("Agent is writing", "Agent is designing");
    target = phase.kind === "writing" ? phase.id : null;
    syncFollow();
    wanted = planOf(snapshot);
    if (wanted === applied) tell(null);
    else void loadFragment().then(() => { if (!closed && wanted === applied) tell(null); });
    if (!live) finish(phase.kind === "completed");
  };

  const finish = (completed) => {
    closed = true;
    target = null;
    syncFollow();
    disconnect();
    if (completed) hideTimer = setTimeout(() => { bar.hidden = true; }, 6000);
    void watchRevision();
  };

  const watchRevision = async () => {
    let seen = null;
    const look = async () => {
      if (document.hidden) return;
      try {
        const response = await fetch(config.metaUrl, { headers: { accept: "application/json" }, credentials: "omit" });
        if (response.status === 404) {
          gone();
          return;
        }
        if (!response.ok) return;
        const meta = await response.json();
        const key = meta.revisionNumber + ":" + meta.sha256;
        if (seen !== null && seen !== key) location.reload();
        seen = key;
      } catch (error) {}
    };
    revisionTimer = setInterval(look, 8000);
    await look();
  };

  const gone = () => {
    if (ended) return;
    closed = true;
    ended = true;
    settleResync();
    disconnect();
    if (hideTimer !== null) clearTimeout(hideTimer);
    if (revisionTimer !== null) clearInterval(revisionTimer);
    bar.hidden = true;
    const notice = document.createElement("p");
    notice.className = "share-gone";
    notice.setAttribute("role", "status");
    notice.textContent = "This link is no longer available.";
    canvas.replaceWith(notice);
  };

${SHARE_LIVE_CONNECTION}  window.addEventListener("message", (event) => {
    if (event.source !== canvas.contentWindow) return;
    const data = event.data;
    if (data === null || typeof data !== "object") return;
    if (data.channel !== "${SHARE_CANVAS_CHANNEL}" || data.version !== ${SHARE_CANVAS_VERSION}) return;
    if (data.kind === "ready") {
      ready = true;
      if (held !== null) send(held);
      held = null;
      return;
    }
    if (data.kind === "follow") {
      following = data.following === true;
      syncFollow();
    }
  });

  if (followButton !== null)
    followButton.addEventListener("click", () => {
      following = true;
      syncFollow();
      send({ kind: "resume" });
    });

  const boot = async () => {
    const { again, snapshot } = await readSnapshot();
    if (ended) return;
    if (again) {
      resyncLater(boot);
      return;
    }
    if (snapshot !== null && snapshot.generation && typeof snapshot.progressSeq === "number") {
      progress = snapshot.progressSeq;
      wanted = planOf(snapshot);
      await loadFragment();
      if (ended) return;
      render(snapshot);
      joining = false;
      if (closed) return;
    }
    joining = false;
    connect();
  };
  void boot();
})();`;
