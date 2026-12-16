export const VIEWER_CHANNEL = "artiflow-viewer";
export const VIEWER_VERSION = 1;
export const VIEWER_ZOOM_MIN = 0.5;
export const VIEWER_ZOOM_MAX = 1.5;
export const VIEWER_ZOOM_STEP = 10;
export const VIEWER_IDLE_MS = 2600;

export const shellScript = (): string => `(() => {
  const CHANNEL = "${VIEWER_CHANNEL}";
  const VERSION = ${VIEWER_VERSION};
  const ZOOM_MIN = ${VIEWER_ZOOM_MIN * 100};
  const ZOOM_MAX = ${VIEWER_ZOOM_MAX * 100};
  const ZOOM_STEP = ${VIEWER_ZOOM_STEP};
  const IDLE_MS = ${VIEWER_IDLE_MS};
  const root = document.getElementById("docshell");
  if (root === null || typeof root.addEventListener !== "function") return;
  const kind = root.getAttribute("data-kind") || "";
  const scene = root.getAttribute("data-scene") === "true";
  const frame = root.querySelector("iframe");
  const one = (selector) => root.querySelector(selector);
  const all = (selector) => Array.from(root.querySelectorAll(selector));
  const control = (name) => one('[data-control="' + name + '"]');
  const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches === true;
  let zoom = 100;
  let tool = "select";
  let openPopup = null;
  let opener = null;
  let idleTimer = null;
  let toastTimer = null;

  const postScene = (payload) => {
    if (!scene || frame === null) return;
    const target = frame.contentWindow;
    if (target === null || target === undefined || typeof target.postMessage !== "function") return;
    try {
      target.postMessage(payload, "*");
    } catch (error) {
      return;
    }
  };

  const sendZoom = () => postScene({ channel: CHANNEL, version: VERSION, kind: "zoom", zoom: zoom / 100 });

  const syncZoom = () => {
    root.style.setProperty("--vzoom", String(zoom / 100));
    const reset = control("zoom-reset");
    if (reset !== null) {
      const label = reset.querySelector(".vtxt");
      if (label !== null) label.textContent = zoom + "%";
    }
    sendZoom();
  };

  const applyZoom = (next) => {
    const value = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, Math.round(next / ZOOM_STEP) * ZOOM_STEP));
    if (value === zoom) return;
    const stage = one(".vstage");
    const ratio = value / zoom;
    const before = kind === "markdown" && stage !== null ? stage.scrollTop : 0;
    zoom = value;
    syncZoom();
    if (kind === "markdown" && stage !== null) stage.scrollTop = before * ratio;
  };

  const setTool = (next) => {
    tool = next === "pan" ? "pan" : "select";
    for (const button of [control("select"), control("pan")]) {
      if (button === null) continue;
      button.setAttribute("aria-pressed", button.getAttribute("data-control") === tool ? "true" : "false");
    }
    postScene({ channel: CHANNEL, version: VERSION, kind: "mode", mode: tool });
  };

  const toast = (text) => {
    const box = one(".vtoast");
    const label = one("[data-toast-text]");
    if (box === null || label === null) return;
    label.textContent = text;
    box.hidden = false;
    if (toastTimer !== null) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      box.hidden = true;
      toastTimer = null;
    }, 2200);
  };

  const popupOf = (name) => one('[data-popup="' + name + '"]');
  const triggerOf = (name) => {
    const direct = control(name);
    if (direct !== null) return direct;
    if (name === "shortcuts") return control("shortcuts");
    return null;
  };

  const closePopup = (returnFocus) => {
    if (openPopup === null) return;
    const box = popupOf(openPopup);
    if (box !== null) box.hidden = true;
    const veil = one(".vveil");
    if (veil !== null) veil.hidden = true;
    for (const name of ["menu", "status", "shortcuts", "nav"]) {
      const trigger = triggerOf(name);
      if (trigger !== null) trigger.setAttribute("aria-expanded", "false");
    }
    openPopup = null;
    if (returnFocus && opener !== null && opener.isConnected !== false && typeof opener.focus === "function") {
      opener.focus({ preventScroll: true });
    }
  };

  const showPopup = (name, source) => {
    const box = popupOf(name);
    if (box === null) return;
    if (openPopup === name) {
      closePopup(true);
      return;
    }
    closePopup(false);
    opener = source;
    openPopup = name;
    box.hidden = false;
    const veil = one(".vveil");
    if (veil !== null) veil.hidden = false;
    for (const candidate of ["menu", "status", "shortcuts", "nav"]) {
      const trigger = control(candidate);
      if (trigger !== null) trigger.setAttribute("aria-expanded", candidate === name ? "true" : "false");
    }
    const focusable = box.querySelector("button, a[href]");
    if (focusable !== null && typeof focusable.focus === "function") focusable.focus({ preventScroll: true });
  };

  const commentsButton = control("comments");
  const commentsOpen = () => root.classList.contains("comments-visible");

  const setComments = (visible, focus) => {
    root.classList.toggle("comments-visible", visible);
    if (commentsButton !== null) commentsButton.setAttribute("aria-pressed", visible ? "true" : "false");
    try {
      localStorage.setItem("artiflow:comments-visible", visible ? "shown" : "hidden");
    } catch (error) {}
    document.dispatchEvent(new CustomEvent("artiflow-comments", { detail: { visible: visible } }));
    if (visible) {
      const close = control("comments-close");
      if (close !== null && typeof close.focus === "function") close.focus({ preventScroll: true });
    } else if (focus && commentsButton !== null && typeof commentsButton.focus === "function") {
      commentsButton.focus({ preventScroll: true });
    }
  };

  const isFull = () => root.classList.contains("full");
  const isPlaying = () => root.classList.contains("play");
  const scriptedPlay = kind === "markdown" || kind === "html";

  const syncFull = () => {
    const full = isFull();
    const button = control("fullScreen");
    if (button !== null) {
      const label = button.getAttribute("data-label") || "Full screen";
      const alt = button.getAttribute("data-label-alt") || "Leave full screen";
      const text = full ? alt : label;
      button.setAttribute("aria-label", text);
      button.setAttribute("data-tip", text + "\\u2003F");
    }
    if (!full) root.classList.remove("idle");
  };

  const wake = () => {
    if (!isFull()) return;
    if (root.classList.contains("idle")) root.classList.remove("idle");
    if (idleTimer !== null) clearTimeout(idleTimer);
    if (reducedMotion()) return;
    idleTimer = setTimeout(() => {
      idleTimer = null;
      if (isFull()) root.classList.add("idle");
    }, IDLE_MS);
  };

  const setFull = (next) => {
    root.classList.toggle("full", next);
    if (next) root.classList.add("play");
    syncFull();
    wake();
  };

  const setPlay = (next) => {
    if (next) root.classList.add("play");
    else {
      root.classList.remove("play");
      root.classList.remove("full");
      root.classList.remove("idle");
      syncFull();
    }
  };

  const leave = () => {
    if (isPlaying() && isFull() && kind !== "markdown") {
      root.classList.remove("full");
      root.classList.remove("idle");
      syncFull();
      return true;
    }
    if (isPlaying()) {
      if (scriptedPlay) {
        setPlay(false);
        return true;
      }
      const exit = control("exit");
      const href = exit === null ? null : exit.getAttribute("href");
      if (href !== null && exit.tagName === "A") {
        location.href = href;
        return true;
      }
      setPlay(false);
      return true;
    }
    return false;
  };

  const reloadFrame = () => {
    if (frame === null) return;
    if (scene) {
      postScene({ channel: CHANNEL, version: VERSION, kind: "zoom", zoom: zoom / 100 });
      return;
    }
    const srcdoc = frame.getAttribute("srcdoc");
    if (srcdoc === null) return;
    frame.setAttribute("srcdoc", srcdoc);
  };

  const copyLink = () => {
    const value = typeof location !== "undefined" ? location.href : "";
    const clip = navigator.clipboard;
    if (clip !== undefined && typeof clip.writeText === "function") {
      clip.writeText(value).then(
        () => toast("Link copied"),
        () => toast("Link copied"),
      );
      return;
    }
    toast("Link copied");
  };

  const activate = (action, source) => {
    if (action === "menu" || action === "status" || action === "shortcuts") {
      showPopup(action, source);
      return;
    }
    if (action === "nav") {
      showPopup("nav", source);
      return;
    }
    if (action === "dismiss" || action === "close-popup") {
      closePopup(true);
      return;
    }
    if (action === "comments") {
      setComments(!commentsOpen(), true);
      return;
    }
    if (action === "copy") {
      closePopup(false);
      copyLink();
      return;
    }
    if (action === "reload") {
      closePopup(false);
      location.reload();
      return;
    }
    if (action === "zoom-out") {
      applyZoom(zoom - ZOOM_STEP);
      return;
    }
    if (action === "zoom-in") {
      applyZoom(zoom + ZOOM_STEP);
      return;
    }
    if (action === "zoom-reset" || action === "zoom-fit") {
      applyZoom(100);
      return;
    }
    if (action === "select" || action === "pan") {
      setTool(action);
      return;
    }
    if (action === "reload-frame") {
      reloadFrame();
      return;
    }
    if (action === "full") {
      setFull(!isFull());
      return;
    }
    if (action === "play") {
      if (kind === "markdown") setFull(!isFull());
      else setPlay(!isPlaying());
      return;
    }
    if (action === "exit") {
      leave();
    }
  };

  root.addEventListener("click", (event) => {
    const target = event.target;
    if (target === null || typeof target !== "object" || typeof target.closest !== "function") return;
    const commentsClose = target.closest('[data-control="comments-close"]');
    if (commentsClose !== null) {
      setComments(false, true);
      return;
    }
    const element = target.closest("[data-action]");
    if (element === null) return;
    const action = element.getAttribute("data-action");
    if (action !== null) activate(action, element);
  });

  window.addEventListener("mousemove", wake, { passive: true });
  window.addEventListener("keydown", wake);
  window.addEventListener("touchstart", wake, { passive: true });

  const isTyping = (target) => {
    if (target === null || typeof target !== "object") return false;
    if (target.isContentEditable === true) return true;
    if (typeof target.closest === "function")
      return target.closest("input, textarea, select, [contenteditable=''], [contenteditable='true']") !== null;
    const tag = typeof target.tagName === "string" ? target.tagName.toLowerCase() : "";
    return tag === "input" || tag === "textarea" || tag === "select";
  };

  const navigate = (name) => {
    const link = control(name);
    if (link === null || link.tagName !== "A") return false;
    const href = link.getAttribute("href");
    if (href === null) return false;
    location.href = href;
    return true;
  };

  document.addEventListener("keydown", (event) => {
    if (isTyping(event.target)) return;
    if (event.key === "Escape") {
      if (openPopup !== null) {
        closePopup(true);
        event.preventDefault();
        return;
      }
      if (leave()) {
        event.preventDefault();
        return;
      }
      if (commentsOpen()) {
        setComments(false, true);
        event.preventDefault();
        return;
      }
      return;
    }
    const meta = event.metaKey || event.ctrlKey;
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    if (meta && (key === "-" || key === "_")) {
      event.preventDefault();
      applyZoom(zoom - ZOOM_STEP);
      return;
    }
    if (meta && (key === "+" || key === "=")) {
      event.preventDefault();
      applyZoom(zoom + ZOOM_STEP);
      return;
    }
    if (event.altKey || meta) return;
    if (key === "?") {
      showPopup("shortcuts", triggerOf("shortcuts") || control("menu"));
      event.preventDefault();
      return;
    }
    if (key === "1") {
      applyZoom(100);
      event.preventDefault();
      return;
    }
    if (key === "f" && isPlaying()) {
      if (kind === "markdown") leave();
      else setFull(!isFull());
      event.preventDefault();
      return;
    }
    if (key === "p" && !isPlaying()) {
      const play = control("play");
      if (play !== null && play.getAttribute("aria-disabled") !== "true") {
        if (play.tagName === "A") {
          const href = play.getAttribute("href");
          if (href !== null) location.href = href;
        } else activate(play.getAttribute("data-action"), play);
        event.preventDefault();
      }
      return;
    }
    if (key === "r") {
      if (kind === "html") {
        reloadFrame();
        event.preventDefault();
        return;
      }
      if (kind === "canvas" || kind === "deck") {
        if (navigate("restart")) event.preventDefault();
      }
      return;
    }
    if (key === "ArrowLeft" || key === "ArrowRight") {
      if (kind === "deck" || (kind === "canvas" && isPlaying())) {
        if (navigate(key === "ArrowLeft" ? "previous" : "next")) event.preventDefault();
      }
      return;
    }
    if (kind === "canvas" && !isPlaying() && key === "v") {
      setTool("select");
      event.preventDefault();
      return;
    }
    if (kind === "canvas" && !isPlaying() && key === "h") {
      setTool("pan");
      event.preventDefault();
    }
  });

  syncZoom();
  syncFull();
  try {
    const stored = localStorage.getItem("artiflow:comments-visible");
    if (stored !== "hidden" && commentsButton !== null) setComments(true, false);
  } catch (error) {}
})();`;
