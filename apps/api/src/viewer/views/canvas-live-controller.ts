export const SHARE_CANVAS_CHANNEL = "artiflow-share-canvas";
export const SHARE_CANVAS_VERSION = 1;

export const canvasLiveControllerScript = (): string => `
  const LIVE_CHANNEL = "${SHARE_CANVAS_CHANNEL}";
  const LIVE_VERSION = ${SHARE_CANVAS_VERSION};
  const MANUAL_IGNORED = ["Shift", "Control", "Alt", "Meta", "CapsLock"];
  const LEGIBLE_WIDTH = 160;
  let liveTarget = null;
  let liveFollowing = true;
  let liveShown = null;
  let livePending = null;
  let liveTimer = null;
  let liveHeld = false;
  let liveWheelUntil = 0;
  let liveMoveTimer = null;
  let liveEngaged = false;

  const liveReduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const liveBusy = () => liveHeld || drag !== null || sceneMode !== "canvas" || performance.now() < liveWheelUntil;
  const livePost = (message) => {
    window.parent.postMessage(Object.assign({ channel: LIVE_CHANNEL, version: LIVE_VERSION }, message), "*");
  };

  const syncUnit = () => {
    stage.style.setProperty("--live-unit", String(1 / view.scale));
    stage.style.setProperty("--live-scale", String(view.scale));
  };
  new MutationObserver(syncUnit).observe(surface, { attributes: true, attributeFilter: ["style"] });
  syncUnit();

  const liveKey = (node) => {
    if (node.nodeType !== 1) return null;
    const frame = node.getAttribute("data-frame-id");
    if (frame !== null) return "frame:" + frame;
    const reservation = node.getAttribute("data-reservation-id");
    if (reservation !== null) return "reservation:" + reservation;
    const loose = node.getAttribute("data-node-id");
    if (loose !== null) return "node:" + loose;
    return node.classList.contains("scene-guides") ? "guides" : null;
  };

  const liveMark = (node) => node.getAttribute("data-live-mark");

  const liveMerge = (update, joining) => {
    const template = document.createElement("template");
    template.innerHTML = update.surface;
    const current = new Map();
    for (const node of Array.from(surface.children)) {
      const key = liveKey(node);
      if (key !== null) current.set(key, node);
    }
    const wanted = new Set();
    const was = { x: figure(surface, "data-surface-x", 0), y: figure(surface, "data-surface-y", 0) };
    const empty = current.size === 0;
    let after = null;
    for (const node of Array.from(template.content.children)) {
      const key = liveKey(node);
      if (key === null) continue;
      wanted.add(key);
      const before = current.get(key);
      const mark = liveMark(node);
      if (before !== undefined && mark !== null && liveMark(before) === mark) {
        before.style.left = node.style.left;
        before.style.top = node.style.top;
        for (const name of ["data-frame-x", "data-frame-y"]) {
          const value = node.getAttribute(name);
          if (value !== null) before.setAttribute(name, value);
        }
        after = before;
        continue;
      }
      if (before === undefined && key.indexOf("frame:") === 0 && !joining && !liveReduced())
        node.classList.add("scene-live-arrived");
      if (before !== undefined) before.replaceWith(node);
      else if (after === null) surface.insertBefore(node, surface.firstChild);
      else after.after(node);
      after = node;
    }
    for (const entry of current) if (!wanted.has(entry[0])) entry[1].remove();
    surface.setAttribute("data-surface-w", String(update.w));
    surface.setAttribute("data-surface-h", String(update.h));
    surface.setAttribute("data-surface-x", String(update.x));
    surface.setAttribute("data-surface-y", String(update.y));
    frames.splice(0, frames.length, ...Array.from(surface.querySelectorAll("[data-frame-id]")));
    if (index !== null) {
      index.innerHTML = update.index;
      index.hidden = frames.length === 0;
      tabs.splice(0, tabs.length, ...Array.from(index.querySelectorAll("button[data-target]")));
    }
    const kept = activeFrameOf() || frames[0];
    if (kept !== undefined) activate(kept);
    if (empty) {
      fit();
      return;
    }
    view.x += (update.x - was.x) * view.scale;
    view.y += (update.y - was.y) * view.scale;
    apply();
  };

  const reservationOf = (id) =>
    Array.from(surface.querySelectorAll("[data-reservation-id]")).find(
      (node) => node.getAttribute("data-reservation-id") === id,
    ) || null;

  const liveBox = (node) => ({
    x: Number.parseFloat(node.style.left) || 0,
    y: Number.parseFloat(node.style.top) || 0,
    w: Math.max(1, Number.parseFloat(node.style.width) || 1),
    h: Math.max(1, Number.parseFloat(node.style.height) || 1),
  });

  const liveReveal = (node, still) => {
    const box = liveBox(node);
    const room = stageSize();
    const fitting = Math.min((room.w - VIEW_PAD * 2) / box.w, (room.h - VIEW_PAD * 2) / box.h);
    const whole = clamp(fitting, MIN_SCALE, MAX_SCALE);
    const scale =
      view.scale > whole || box.w * view.scale < Math.min(LEGIBLE_WIDTH, box.w * whole) ? whole : view.scale;
    const left = view.x + box.x * view.scale;
    const top = view.y + box.y * view.scale;
    const seen =
      left >= 0 && top >= 0 && left + box.w * view.scale <= room.w && top + box.h * view.scale <= room.h;
    if (seen && scale === view.scale) return;
    if (!still && !liveReduced()) {
      surface.setAttribute("data-following", "true");
      clearTimeout(liveMoveTimer);
      liveMoveTimer = setTimeout(() => surface.removeAttribute("data-following"), 360);
    }
    view.scale = scale;
    view.x = room.w / 2 - (box.x + box.w / 2) * scale;
    view.y = room.h / 2 - (box.y + box.h / 2) * scale;
    apply();
  };

  const livePresence = (still) => {
    const before = surface.querySelector(".scene-live-cursor");
    for (const node of Array.from(surface.querySelectorAll(".scene-reservation")))
      node.setAttribute("data-agent", node.getAttribute("data-reservation-id") === liveTarget ? "active" : "idle");
    const node = liveTarget === null ? null : reservationOf(liveTarget);
    if (node === null) {
      if (before !== null) before.remove();
      return;
    }
    const box = liveBox(node);
    const cursor = before === null ? document.createElement("span") : before;
    if (before === null) {
      cursor.className = "scene-live-cursor";
      cursor.setAttribute("aria-hidden", "true");
      cursor.innerHTML =
        '<span><svg viewBox="0 0 16 18" width="16" height="18"><path d="M1.5 1.5 14 8.2 8.2 9.9 5.4 15.6Z"/></svg><b>Agent</b></span>';
    }
    cursor.style.left = box.x + box.w / 2 + "px";
    cursor.style.top = box.y + box.h / 2 + "px";
    surface.appendChild(cursor);
    if (liveFollowing && liveShown !== liveTarget) {
      liveShown = liveTarget;
      liveReveal(node, still);
    }
  };

  const liveFlush = () => {
    clearTimeout(liveTimer);
    liveTimer = null;
    if (livePending === null) return;
    if (liveBusy()) {
      liveTimer = setTimeout(liveFlush, 100);
      return;
    }
    const next = livePending;
    livePending = null;
    if (next.update !== null) liveMerge(next.update, next.joining);
    if (liveTarget !== next.target) liveShown = null;
    liveTarget = next.target;
    liveEngaged = next.live;
    livePresence(next.joining);
  };

  const livePause = () => {
    if (!liveEngaged || !liveFollowing) return;
    liveFollowing = false;
    clearTimeout(liveMoveTimer);
    surface.removeAttribute("data-following");
    livePost({ kind: "follow", following: false });
  };

  window.addEventListener("message", (event) => {
    if (window.parent === window || event.source !== window.parent) return;
    const data = event.data;
    if (data === null || typeof data !== "object") return;
    if (data.channel !== LIVE_CHANNEL || data.version !== LIVE_VERSION) return;
    if (data.kind === "resume") {
      liveFollowing = true;
      liveShown = null;
      livePost({ kind: "follow", following: true });
      livePresence(false);
      return;
    }
    if (data.kind !== "state") return;
    const update = data.update;
    const valid =
      update !== null &&
      typeof update === "object" &&
      typeof update.surface === "string" &&
      typeof update.index === "string" &&
      [update.w, update.h, update.x, update.y].every(Number.isFinite);
    livePending = {
      update: valid ? update : livePending === null ? null : livePending.update,
      target: typeof data.target === "string" ? data.target : null,
      live: data.live === true,
      joining: data.joining === true,
    };
    liveFlush();
  });

  stage.addEventListener("pointerdown", () => {
    liveHeld = true;
    livePause();
  }, true);
  const liveFree = () => setTimeout(() => { liveHeld = false; }, 0);
  window.addEventListener("pointerup", liveFree, true);
  window.addEventListener("pointercancel", liveFree, true);
  stage.addEventListener("wheel", () => {
    liveWheelUntil = performance.now() + 240;
    livePause();
  }, { capture: true, passive: true });
  window.addEventListener("keydown", (event) => {
    if (!MANUAL_IGNORED.includes(event.key)) livePause();
  }, true);
  if (index !== null) index.addEventListener("pointerdown", livePause, true);
  if (frames.length === 0) fit();
  livePost({ kind: "ready" });
`;
