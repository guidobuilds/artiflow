import { BRIDGE_CHANNEL, BRIDGE_VERSION } from "@artiflow/domain/html-bridge";
import {
  cssEscape,
  cssString,
  locate,
  quoteDigest,
  rangeAt,
  textHintOf,
  textOffsetsOf,
  uniqueSelectorOf,
} from "@artiflow/domain/html-locator";

import type { BridgePin } from "./comments-data.ts";

export type { BridgePin };

export type HtmlBridgeOptions = { nonce: string; pins: BridgePin[] };

const literal = (value: unknown): string => JSON.stringify(value).replaceAll("<", "\\u003c");

export function htmlBridgeScript({ nonce, pins }: HtmlBridgeOptions): string {
  return `<script data-artiflow-bridge="${BRIDGE_CHANNEL}" data-nonce="${nonce}">
(() => {
  const CHANNEL = ${literal(BRIDGE_CHANNEL)};
  const VERSION = ${literal(BRIDGE_VERSION)};
  const NONCE = ${literal(nonce)};
  let PINS = ${literal(pins)};
  const positioned = (pins) => pins.map((pin) => ({ ...pin, stalePixels: pin.stale === true }));
  PINS = positioned(PINS);
  const cssEscape = ${cssEscape.toString()};
  const cssString = ${cssString.toString()};
  const uniqueSelectorOf = ${uniqueSelectorOf.toString()};
  const textHintOf = ${textHintOf.toString()};
  const locate = ${locate.toString()};
  const textOffsetsOf = ${textOffsetsOf.toString()};
  const rangeAt = ${rangeAt.toString()};
  const quoteDigest = ${quoteDigest.toString()};
  const describe = (element) => ({ selector: uniqueSelectorOf(element, document), textHint: textHintOf(element) });
  const resolve = (pin) => {
    try {
      const element = locate(document, pin);
      return element ? { element } : { missing: true };
    } catch (error) {
      return { missing: true };
    }
  };
  const layer = document.createElement("div");
  layer.setAttribute("data-artiflow-pin-layer", "");
  layer.style.cssText = "position:absolute;top:0;left:0;width:0;height:0;pointer-events:none;z-index:2147483647";
  const rangeLayer = document.createElement("div");
  rangeLayer.setAttribute("data-artiflow-range-layer", "");
  rangeLayer.style.cssText = "position:absolute;top:0;left:0;width:0;height:0;pointer-events:none;z-index:2147483645";
  const post = (message) => {
    try { window.parent.postMessage({ channel: CHANNEL, version: VERSION, nonce: NONCE, ...message }, "*"); } catch (error) {}
  };
  const box = (element) => element.getBoundingClientRect();
  const reducedMotion = () => {
    try { return window.matchMedia("(prefers-reduced-motion: reduce)").matches === true; } catch (error) { return false; }
  };
  const cache = new Map();
  const resolvePin = (pin) => {
    if (cache.has(pin.id)) return cache.get(pin.id);
    const element = resolve(pin).element || null;
    let range = null;
    let stale = element === null;
    if (element && pin.range) {
      const offsets = rangeAt(element, pin.range.start, pin.range.end, document);
      if (!offsets) {
        stale = true;
      } else {
        const quote = String(element.textContent || "").slice(pin.range.start, pin.range.end);
        if (quoteDigest(quote) !== pin.range.digest) {
          stale = true;
        } else {
          const selection = document.createRange();
          selection.setStart(offsets.startNode, offsets.startOffset);
          selection.setEnd(offsets.endNode, offsets.endOffset);
          range = selection;
          stale = false;
        }
      }
    }
    const entry = { element, range, stale };
    cache.set(pin.id, entry);
    return entry;
  };
  const rangeBoxes = new Map();
  const drawRange = (pin, range) => {
    let boxes = rangeBoxes.get(pin.id);
    if (!boxes) {
      boxes = [];
      rangeBoxes.set(pin.id, boxes);
    }
    let rects = [];
    try { rects = Array.from(range.getClientRects()); } catch (error) { rects = []; }
    if (rects.length === 0) {
      try { rects = [range.getBoundingClientRect()]; } catch (error) { rects = []; }
    }
    const scrollX = window.scrollX || 0;
    const scrollY = window.scrollY || 0;
    while (boxes.length < rects.length) {
      const box = document.createElement("div");
      box.style.cssText = "position:absolute;top:0;left:0;pointer-events:none;border-radius:2px;transition:background 120ms ease";
      rangeLayer.appendChild(box);
      boxes.push(box);
    }
    for (let index = 0; index < boxes.length; index++) {
      const box = boxes[index];
      const rect = rects[index];
      if (!rect) {
        box.style.display = "none";
        continue;
      }
      box.style.display = "block";
      box.style.transform = "translate(" + Math.round(rect.left + scrollX) + "px," + Math.round(rect.top + scrollY) + "px)";
      box.style.width = Math.round(rect.width) + "px";
      box.style.height = Math.round(rect.height) + "px";
      box.style.background = pin.id === activePinId ? "rgba(255,106,43,.28)" : "rgba(255,106,43,.18)";
    }
  };
  const hideRange = (pin) => {
    const boxes = rangeBoxes.get(pin.id);
    if (!boxes) return;
    for (const box of boxes) box.style.display = "none";
  };
  const marks = new Map();
  let activePinId = null;
  const place = () => {
    const scrollX = window.scrollX || 0;
    const scrollY = window.scrollY || 0;
    const seen = [];
    for (const pin of PINS) {
      const mark = marks.get(pin.id);
      if (!mark) continue;
      const found = resolvePin(pin);
      const previous = mark.dataset.at ? mark.dataset.at.split(",").map(Number) : null;
      let left = 0;
      let top = 0;
      let visible = false;
      if (found.range) {
        let first = null;
        try { first = found.range.getClientRects()[0] || found.range.getBoundingClientRect(); } catch (error) {}
        if (first) {
          left = first.left + scrollX;
          top = first.top + scrollY;
          visible = true;
        }
        if (visible) drawRange(pin, found.range);
        else hideRange(pin);
      } else if (found.element) {
        const rect = box(found.element);
        left = rect.left + scrollX + pin.x * rect.width;
        top = rect.top + scrollY + pin.y * rect.height;
        visible = !found.stale;
        hideRange(pin);
      } else {
        hideRange(pin);
        if (pin.stalePixels === true) {
          left = pin.x * (window.innerWidth || 1);
          top = pin.y;
        } else if (previous !== null) {
          left = previous[0];
          top = previous[1];
        } else {
          left = pin.x * (window.innerWidth || 1);
          top = Math.max(24, Math.round(pin.y * (window.innerHeight || 1)));
        }
      }
      let shifted = true;
      while (shifted) {
        shifted = false;
        for (const other of seen) {
          const dx = left - other[0];
          const dy = top - other[1];
          if (dx * dx + dy * dy < 144) {
            left += 14;
            shifted = true;
            break;
          }
        }
      }
      seen.push([left, top]);
      if (visible) {
        mark.classList.remove("artiflow-pin-stale");
        mark.style.borderStyle = "solid";
        mark.style.opacity = "1";
      } else {
        mark.classList.add("artiflow-pin-stale");
        mark.style.borderStyle = "dashed";
        mark.style.opacity = "0.6";
      }
      const rounded = Math.round(left) + "," + Math.round(top) + "," + visible;
      mark.style.transform = "translate(" + Math.round(left) + "px," + Math.round(top) + "px)";
      if (visible) mark.dataset.at = Math.round(left) + "," + Math.round(top);
      if (mark.dataset.sent === rounded) continue;
      mark.dataset.sent = rounded;
      post({ type: "geometry", id: pin.id, x: Math.round(left), y: Math.round(top), visible });
    }
  };
  const mount = () => {
    if (!layer.isConnected) document.documentElement.appendChild(layer);
    if (!rangeLayer.isConnected) document.documentElement.appendChild(rangeLayer);
    marks.clear();
    layer.textContent = "";
    rangeLayer.textContent = "";
    rangeBoxes.clear();
    for (const pin of PINS) {
      const mark = document.createElement("button");
      mark.type = "button";
      mark.className = "artiflow-pin";
      mark.dataset.pinId = pin.id;
      mark.textContent = String(pin.number);
      mark.style.cssText =
        "position:absolute;top:0;left:0;width:24px;height:24px;margin:-12px 0 0 -12px;border-radius:999px;border:1px solid #fff;background:#ff6a2b;color:#170b05;font:600 12px/22px system-ui;cursor:pointer;pointer-events:auto;box-shadow:0 2px 8px rgba(0,0,0,.3)";
      mark.style.transform =
        "translate(" +
        Math.round(pin.x * (window.innerWidth || 1)) +
        "px," +
        Math.round(pin.stalePixels === true ? pin.y : Math.max(24, pin.y * (window.innerHeight || 1))) +
        "px)";
      mark.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        post({ type: "pin-click", id: pin.id });
      });
      marks.set(pin.id, mark);
      layer.appendChild(mark);
    }
    place();
  };
  let mode = false;
  let hovered = null;
  const highlight = document.createElement("div");
  highlight.style.cssText =
    "position:absolute;pointer-events:none;border:2px solid #ff6a2b;border-radius:4px;z-index:2147483646;display:none";
  const showHighlight = (element) => {
    if (!element) { highlight.style.display = "none"; return; }
    const rect = box(element);
    highlight.style.display = "block";
    highlight.style.transform =
      "translate(" + Math.round(rect.left + (window.scrollX || 0)) + "px," + Math.round(rect.top + (window.scrollY || 0)) + "px)";
    highlight.style.width = Math.round(rect.width) + "px";
    highlight.style.height = Math.round(rect.height) + "px";
  };
  const onMove = (event) => {
    if (!mode) return;
    hovered = event.target;
    showHighlight(hovered);
  };
  let swallowClick = false;
  const onMouseUp = (event) => {
    if (!mode) return;
    const selection = window.getSelection ? window.getSelection() : null;
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return;
    const range = selection.getRangeAt(0);
    let element = range.commonAncestorContainer;
    if (element && element.nodeType === 9) element = document.documentElement;
    if (element && element.nodeType === 3) element = element.parentElement;
    if (!element || element.nodeType !== 1) element = element && element.parentElement;
    if (!element || element.nodeType !== 1) return;
    const tag = String(element.tagName || "").toLowerCase();
    if (tag === "html" || tag === "body") {
      const blocks = ["p","li","td","th","h1","h2","h3","h4","h5","h6","blockquote","figcaption","pre","div","section","article"];
      let node = range.startContainer;
      if (node && node.nodeType === 3) node = node.parentElement;
      while (node && node.nodeType === 1) {
        if (blocks.indexOf(String(node.tagName || "").toLowerCase()) >= 0) { element = node; break; }
        if (node === document.documentElement) break;
        node = node.parentElement;
      }
    }
    if (!element || layer.contains(element)) return;
    const offsets = textOffsetsOf(element, range);
    if (!offsets) return;
    const text = String(element.textContent || "");
    let start = offsets.start;
    let end = offsets.end;
    if (start < 0) start = 0;
    if (start >= text.length || end <= start) return;
    if (end > text.length) end = text.length;
    if (end - start > 500) end = start + 500;
    const quotedText = text.slice(start, end);
    if (quotedText.trim() === "") return;
    let first = null;
    try { first = range.getClientRects()[0] || range.getBoundingClientRect(); } catch (error) {}
    const rect = box(element);
    let x = 0;
    let y = 0;
    if (first && rect.width > 0 && rect.height > 0) {
      x = Math.min(1, Math.max(0, (first.left - rect.left) / rect.width));
      y = Math.min(1, Math.max(0, (first.top - rect.top) / rect.height));
    }
    const described = describe(element);
    post({
      type: "pick",
      selector: described.selector,
      textHint: described.textHint,
      range: { start, end, quotedText },
      x,
      y,
      viewportWidth: window.innerWidth,
      viewportX: Math.round(first ? first.left : event.clientX),
      viewportY: Math.round(first ? first.top : event.clientY),
    });
    swallowClick = true;
    try { selection.removeAllRanges(); } catch (error) {}
  };
  const onClick = (event) => {
    if (swallowClick) {
      swallowClick = false;
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const target = event.target;
    if (target && layer.contains(target)) return;
    if (!mode) {
      post({ type: "dismiss" });
      return;
    }
    const element = target;
    if (!(element instanceof Element)) return;
    event.preventDefault();
    event.stopPropagation();
    const rect = box(element);
    const described = describe(element);
    post({
      type: "pick",
      selector: described.selector,
      textHint: described.textHint,
      x: rect.width === 0 ? 0 : Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)),
      y: rect.height === 0 ? 0 : Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)),
      viewportWidth: window.innerWidth,
      viewportX: Math.round(event.clientX),
      viewportY: Math.round(event.clientY),
    });
  };
  window.addEventListener("message", (event) => {
    const data = event.data;
    if (!data || typeof data !== "object") return;
    if (data.channel !== CHANNEL || data.version !== VERSION || data.nonce !== NONCE) return;
    if (event.source !== window.parent) return;
    if (data.type === "mode") {
      mode === false && data.on === true && post({ type: "ready" });
      mode = data.on === true;
      document.documentElement.style.cursor = mode ? "crosshair" : "";
      if (!mode) { showHighlight(null); hovered = null; }
      return;
    }
    if (data.type === "pins" && Array.isArray(data.pins)) {
      PINS = positioned(data.pins);
      cache.clear();
      mount();
      return;
    }
    if (data.type === "focus") {
      activePinId = data.id || null;
      const mark = data.id ? marks.get(data.id) : null;
      for (const other of marks.values()) other.classList.toggle("artiflow-pin-active", other === mark);
      place();
      if (!mark) return;
      const pin = PINS.find((candidate) => candidate.id === data.id);
      const found = pin ? resolvePin(pin) : { missing: true };
      const target = found.element || mark;
      const rect = box(target);
      if (rect.bottom < 0 || rect.top > (window.innerHeight || 0)) {
        const reduced = reducedMotion();
        try { target.scrollIntoView({ block: "center", behavior: reduced ? "instant" : "smooth" }); } catch (error) {}
      }
      if (!reducedMotion() && typeof mark.animate === "function") {
        try {
          mark.animate(
            [{ boxShadow: "0 0 0 0 rgba(255,106,43,.7)" }, { boxShadow: "0 0 0 14px rgba(255,106,43,0)" }],
            { duration: 600, easing: "ease-out" },
          );
        } catch (error) {}
      }
    }
  });
  let frame = 0;
  let scrolled = false;
  let lastScrollX = 0;
  const flush = () => {
    frame = 0;
    place();
    if (scrolled) {
      scrolled = false;
      const currentX = Math.round(window.scrollX || 0);
      if (currentX !== 0 || lastScrollX !== 0)
        post({ type: "scroll", x: currentX, y: Math.round(window.scrollY || 0) });
      else post({ type: "scroll", y: Math.round(window.scrollY || 0) });
      lastScrollX = currentX;
    }
  };
  const schedule = () => {
    if (frame !== 0) return;
    frame = window.requestAnimationFrame(flush);
  };
  const announceScroll = () => {
    scrolled = true;
    schedule();
  };
  const start = () => {
    if (!document.documentElement) return;
    document.documentElement.appendChild(highlight);
    document.documentElement.appendChild(rangeLayer);
    mount();
    document.addEventListener("mousemove", onMove, true);
    document.addEventListener("mouseup", onMouseUp, true);
    document.addEventListener("click", onClick, true);
    window.addEventListener("load", () => { cache.clear(); place(); });
    window.addEventListener("load", announceScroll);
    setTimeout(place, 120);
    document.addEventListener("DOMContentLoaded", place);
    window.addEventListener("scroll", announceScroll, true);
    window.addEventListener("resize", () => { cache.clear(); schedule(); }, true);
    if (typeof MutationObserver === "function") {
      const observer = new MutationObserver((records) => {
        for (const record of records) {
          const target = record.target;
          if (layer.contains(target) || rangeLayer.contains(target) || highlight.contains(target)) continue;
          cache.clear();
          schedule();
          return;
        }
      });
      observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
    }
    if (typeof ResizeObserver === "function") new ResizeObserver(() => { cache.clear(); schedule(); }).observe(document.documentElement);
    post({ type: "ready" });
    announceScroll();
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
</script>`;
}
