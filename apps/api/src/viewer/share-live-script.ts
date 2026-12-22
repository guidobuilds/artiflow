export type ShareLiveConfig = {
  snapshotUrl: string;
  eventsUrl: string;
  fragmentUrl: string;
  metaUrl: string;
};

export const SHARE_LIVE_PHASE = `  const phaseOf = (generation) => {
    if (generation.status === "completed") return { kind: "completed", label: "Agent finished" };
    if (generation.status === "cancelled") return { kind: "cancelled", label: "Agent stopped" };
    if (generation.status === "failed") return { kind: "failed", label: "Agent could not finish" };
    const intent = generation.currentIntent;
    const reservation = intent && intent.reservationId
      ? generation.reservations.find((entry) => entry.id === intent.reservationId && entry.state === "pending")
      : undefined;
    if (reservation) {
      const label = (intent.label || "").trim() || reservation.label;
      return { kind: "writing", id: reservation.id, label: label ? "Agent is writing " + label : "Agent is writing" };
    }
    if (generation.activity === "idle") return { kind: "waiting", label: "Agent is waiting" };
    const label = intent ? (intent.label || "").trim() : "";
    const delivered = generation.reservations.some((entry) => entry.state !== "pending");
    if (!label && !delivered && generation.shareableSeq === 0) return { kind: "preparing", label: "Agent is preparing…" };
    return { kind: "working", label: label ? "Agent is working: " + label : "Agent is working" };
  };

`;

export const SHARE_LIVE_RESYNC = `  const RESYNC_BURST = 8;
  let ended = false;
  let resyncTask = null;
  let resyncTimer = null;
  let resyncTries = 0;
  let hideTimer = null;

  const backoff = (tries) => Math.min(15000, 500 * Math.pow(2, Math.min(tries, 10)));
  const transient = (status) => status >= 500 || status === 408 || status === 425 || status === 429;

  const holdResync = () => {
    if (resyncTimer !== null) clearTimeout(resyncTimer);
    resyncTimer = null;
    resyncTask = null;
  };

  const settleResync = () => {
    holdResync();
    resyncTries = 0;
  };

  const runResync = () => {
    const task = resyncTask;
    holdResync();
    if (!ended && task !== null) void task();
  };

  const resyncLater = (task) => {
    if (ended) return;
    holdResync();
    resyncTask = task;
    if (resyncTries >= RESYNC_BURST) return;
    resyncTimer = setTimeout(runResync, backoff(resyncTries));
    resyncTries += 1;
  };

  const confirmGone = async () => {
    try {
      const meta = await fetch(config.metaUrl, { headers: { accept: "application/json" }, credentials: "omit" });
      if (meta.status === 404) gone();
      return !transient(meta.status);
    } catch (error) {
      return false;
    }
  };

  const readSnapshot = async () => {
    try {
      const response = await fetch(config.snapshotUrl, { headers: { accept: "application/json" }, credentials: "omit" });
      if (response.status === 404) return { again: !(await confirmGone()), snapshot: null };
      if (!response.ok) return { again: transient(response.status), snapshot: null };
      return { again: false, snapshot: await response.json() };
    } catch (error) {
      return { again: true, snapshot: null };
    }
  };

`;

export const SHARE_LIVE_CONNECTION = `  let watchTimer = null;
  const disconnect = () => {
    if (source !== null) source.close();
    source = null;
    if (retry !== null) clearTimeout(retry);
    retry = null;
    if (watchTimer !== null) clearTimeout(watchTimer);
    watchTimer = null;
  };

  const reconnectLater = () => {
    if (closed || source !== null) return;
    if (retry !== null) clearTimeout(retry);
    retry = setTimeout(() => {
      retry = null;
      connect();
    }, backoff(attempt));
    attempt += 1;
  };

  const wake = () => {
    if (ended || document.hidden) return;
    resyncTries = 0;
    runResync();
    if (closed) return;
    if (source !== null) {
      if (watchTimer !== null) clearTimeout(watchTimer);
      void watch();
      return;
    }
    if (retry === null) return;
    clearTimeout(retry);
    retry = null;
    attempt = 0;
    connect();
  };
  window.addEventListener("online", wake);
  document.addEventListener("visibilitychange", wake);

  const armWatch = () => {
    if (watchTimer !== null) clearTimeout(watchTimer);
    watchTimer = setTimeout(watch, 15000);
  };

  const watch = async () => {
    watchTimer = null;
    if (closed || source === null) return;
    try {
      const response = await fetch(config.snapshotUrl, { headers: { accept: "application/json" }, credentials: "omit" });
      if (response.status === 404) {
        await confirmGone();
        return;
      }
      if (response.ok) {
        const snapshot = await response.json();
        if (!closed && snapshot && snapshot.generation && typeof snapshot.progressSeq === "number" && snapshot.progressSeq > progress) {
          if (source !== null) source.close();
          source = null;
          progress = snapshot.progressSeq;
          render(snapshot);
          connect();
          return;
        }
        if (!closed && stale()) void loadFragment();
      }
    } catch (error) {}
    if (!closed && source !== null) armWatch();
  };

  const connect = () => {
    if (closed || source !== null) return;
    armWatch();
    source = new EventSource(config.eventsUrl);
    source.onmessage = (event) => {
      let snapshot = null;
      try {
        snapshot = JSON.parse(event.data);
      } catch (error) {
        return;
      }
      if (snapshot === null || typeof snapshot.progressSeq !== "number" || !snapshot.generation) return;
      if (snapshot.progressSeq < progress) return;
      if (snapshot.progressSeq === progress && snapshot.shareableSeq <= shareable && bar.dataset.phase !== undefined) return;
      progress = snapshot.progressSeq;
      attempt = 0;
      resyncTries = 0;
      render(snapshot);
    };
    source.onerror = () => {
      if (source !== null) source.close();
      source = null;
      if (closed) return;
      void fetch(config.metaUrl, { headers: { accept: "application/json" }, credentials: "omit" })
        .then((response) => {
          if (response.status === 404) {
            gone();
            return;
          }
          reconnectLater();
        })
        .catch(reconnectLater);
    };
  };

`;

export const SHARE_LIVE_SCRIPT = `(() => {
  const configNode = document.getElementById("share-live-config");
  const page = document.getElementById("document");
  const shell = document.getElementById("docshell");
  const bar = document.getElementById("share-live");
  if (configNode === null || page === null || bar === null) return;
  const config = JSON.parse(configNode.textContent || "{}");
  const text = bar.querySelector(".share-live-text");
  const followButton = bar.querySelector("button");
  const reduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  let progress = -1;
  let shareable = -1;
  let joining = true;
  let source = null;
  let closed = false;
  let attempt = 0;
  let retry = null;
  let following = true;
  let target = null;
  let scrolledTo = null;
  let fetching = false;
  let paused = false;
  let wanted = 0;
  let revealTimer = null;
  let queued = 0;

${SHARE_LIVE_PHASE}  const reservationNode = (id) =>
    Array.from(page.querySelectorAll("[data-reservation-id]")).find((node) => node.getAttribute("data-reservation-id") === id) || null;

  const placePresence = () => {
    page.querySelectorAll(".share-agent-caret").forEach((node) => node.remove());
    page.querySelectorAll("[data-agent]").forEach((node) => node.removeAttribute("data-agent"));
    if (target === null) return;
    const node = reservationNode(target);
    if (node === null) return;
    node.setAttribute("data-agent", "writing");
    const caret = document.createElement("span");
    caret.className = "share-agent-caret";
    caret.setAttribute("aria-hidden", "true");
    const tag = document.createElement("span");
    tag.textContent = "Agent";
    caret.appendChild(tag);
    const intent = node.querySelector(".share-pending-intent");
    (intent || node).appendChild(caret);
  };

  let ownScrollUntil = 0;
  const ownScroll = (ms) => {
    ownScrollUntil = Math.max(ownScrollUntil, performance.now() + ms);
  };
  const onScroll = () => {
    const at = performance.now();
    if (at < ownScrollUntil) {
      ownScrollUntil = Math.max(ownScrollUntil, at + 160);
      return;
    }
    pause();
  };

  const scrollToTarget = () => {
    if (!following || target === null || scrolledTo === target) return;
    const node = reservationNode(target);
    if (node === null) return;
    scrolledTo = target;
    const box = node.getBoundingClientRect();
    if (box.top >= 96 && box.bottom <= window.innerHeight - 96) return;
    ownScroll(1200);
    node.scrollIntoView({ block: "center", behavior: reduced() ? "instant" : "smooth" });
  };

  const finishReveal = () => {
    if (revealTimer !== null) clearTimeout(revealTimer);
    revealTimer = null;
    queued = 0;
    page.querySelectorAll(".share-reveal").forEach((node) => node.classList.remove("share-reveal"));
  };

  const pause = () => {
    finishReveal();
    if (!following) return;
    following = false;
    syncFollow();
  };

  const syncFollow = () => {
    if (followButton === null) return;
    followButton.hidden = following || target === null || bar.dataset.live !== "true";
  };

  const swap = (html) => {
    ownScroll(320);
    const template = document.createElement("template");
    template.innerHTML = html;
    const before = new Map();
    page.querySelectorAll("[data-block-id]").forEach((node) => before.set(node.getAttribute("data-block-id"), node.classList.contains("share-pending")));
    const fresh = Array.from(template.content.children).filter((node) => {
      if (!node.hasAttribute("data-block-id") || node.classList.contains("share-pending")) return false;
      const wasPending = before.get(node.getAttribute("data-block-id"));
      return wasPending === undefined || wasPending === true;
    });
    finishReveal();
    page.replaceChildren(...Array.from(template.content.childNodes));
    if (!joining && !reduced() && fresh.length > 0) {
      const pressure = queued + Math.max(0, fresh.length - 1);
      let delay = 0;
      let total = 0;
      fresh.forEach((node) => {
        const chars = (node.textContent || "").length;
        const base = Math.min(1400, Math.max(180, Math.round(chars * 4)));
        const ms = Math.max(180, Math.round(base / (1 + pressure)));
        node.style.setProperty("--share-reveal-ms", ms + "ms");
        node.style.setProperty("--share-reveal-delay", delay + "ms");
        node.classList.add("share-reveal");
        total = Math.max(total, delay + ms);
        delay += Math.round(ms * 0.6);
      });
      queued += 1;
      revealTimer = setTimeout(finishReveal, total + 120);
    }
    placePresence();
  };

${SHARE_LIVE_RESYNC}  const stale = () => wanted > shareable;

  const loadFragment = async () => {
    if (fetching || ended || paused) return;
    fetching = true;
    holdResync();
    let again = false;
    try {
      while (stale()) {
        again = true;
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
        if (typeof body.shareableSeq !== "number" || typeof body.html !== "string") break;
        if (body.shareableSeq <= shareable) break;
        again = false;
        if (body.current === false) {
          paused = true;
          break;
        }
        shareable = body.shareableSeq;
        swap(body.html);
        scrolledTo = null;
      }
    } catch (error) {
    } finally {
      fetching = false;
    }
    if (ended) return;
    if (again) resyncLater(loadFragment);
    else settleResync();
    scrollToTarget();
  };

  const render = (snapshot) => {
    ownScroll(320);
    const phase = phaseOf(snapshot.generation);
    const live = phase.kind === "preparing" || phase.kind === "writing" || phase.kind === "working" || phase.kind === "waiting";
    bar.hidden = false;
    bar.dataset.live = live ? "true" : "false";
    bar.dataset.phase = phase.kind;
    if (text !== null) text.textContent = phase.label;
    target = phase.kind === "writing" ? phase.id : null;
    placePresence();
    syncFollow();
    if (snapshot.shareableSeq > shareable) {
      wanted = Math.max(wanted, snapshot.shareableSeq);
      void loadFragment();
    } else {
      scrollToTarget();
    }
    if (!live) finish(phase.kind === "completed");
  };

  const finish = (completed) => {
    closed = true;
    target = null;
    placePresence();
    syncFollow();
    disconnect();
    if (completed) hideTimer = setTimeout(() => { bar.hidden = true; }, 6000);
  };

  const gone = () => {
    if (ended) return;
    closed = true;
    ended = true;
    settleResync();
    disconnect();
    if (hideTimer !== null) clearTimeout(hideTimer);
    finishReveal();
    bar.hidden = true;
    const notice = document.createElement("p");
    notice.className = "share-gone";
    notice.setAttribute("role", "status");
    notice.textContent = "This link is no longer available.";
    page.replaceChildren(notice);
  };

${SHARE_LIVE_CONNECTION}  const watchManual = () => {
    window.addEventListener("wheel", pause, { passive: true });
    window.addEventListener("touchmove", pause, { passive: true });
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onPointer, true);
    window.addEventListener("scroll", onScroll, { passive: true });
    if (shell !== null) {
      shell.addEventListener("wheel", pause, { passive: true });
      shell.addEventListener("scroll", onScroll, { passive: true });
    }
  };

  const boot = async () => {
    const { again, snapshot } = await readSnapshot();
    if (ended) return;
    if (again) {
      resyncLater(boot);
      return;
    }
    if (snapshot === null || !snapshot.generation) return;
    if (typeof snapshot.progressSeq !== "number" || typeof snapshot.shareableSeq !== "number") return;
    if (snapshot.generation.status !== "active") {
      joining = false;
      return;
    }
    wanted = snapshot.shareableSeq;
    await loadFragment();
    joining = false;
    if (closed || snapshot.generation.status !== "active") return;
    progress = snapshot.progressSeq;
    watchManual();
    render(snapshot);
    connect();
  };

  if (followButton !== null)
    followButton.addEventListener("click", () => {
      following = true;
      scrolledTo = null;
      syncFollow();
      scrollToTarget();
    });
  const onKey = (event) => {
    if (["Shift", "Control", "Alt", "Meta", "CapsLock"].includes(event.key)) return;
    if (event.target instanceof Element && event.target.closest("#share-live")) return;
    pause();
  };
  const onPointer = (event) => {
    if (event.target instanceof Element && event.target.closest("#share-live")) return;
    pause();
  };
  void boot();
})();`;
