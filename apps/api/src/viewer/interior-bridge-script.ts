import {
  INTERIOR_BUTTON_ROLES,
  INTERIOR_CHANNEL,
  INTERIOR_GRAPHIC_TAGS,
  INTERIOR_LIMITS,
  INTERIOR_MAX_REQUEST_ID,
  INTERIOR_STYLE_PROPERTIES,
  INTERIOR_VERSION,
} from "@artiflow/domain/interior-protocol";

export type InteriorBridgeOptions = { nonce: string };

const literal = (value: unknown): string => JSON.stringify(value).replaceAll("<", "\\u003c");

export function interiorBridgeBody({ nonce }: InteriorBridgeOptions): string {
  return `const CHANNEL = ${literal(INTERIOR_CHANNEL)};
  const VERSION = ${literal(INTERIOR_VERSION)};
  const NONCE = ${literal(nonce)};
  const STYLE_PROPERTIES = ${literal(INTERIOR_STYLE_PROPERTIES)};
  const GRAPHIC_TAGS = ${literal(INTERIOR_GRAPHIC_TAGS)};
  const BUTTON_ROLES = ${literal(INTERIOR_BUTTON_ROLES)};
  const DEFAULT_LIMITS = ${literal(INTERIOR_LIMITS)};
  const REQUEST_ID_LIMIT = ${literal(INTERIOR_MAX_REQUEST_ID)};
  const encoder = new TextEncoder();
  const byteLength = (value) => encoder.encode(value).length;
  const literalNumber = (value, fallback) => {
    if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
    const next = Math.floor(value);
    if (!Number.isSafeInteger(next)) return fallback;
    return next;
  };
  const limitsOf = (request) => ({
    maxDepth: Math.min(DEFAULT_LIMITS.maxDepth, Math.max(1, literalNumber(request && request.maxDepth, DEFAULT_LIMITS.maxDepth))),
    maxNodes: Math.min(DEFAULT_LIMITS.maxNodes, Math.max(1, literalNumber(request && request.maxNodes, DEFAULT_LIMITS.maxNodes))),
    maxBytes: Math.min(DEFAULT_LIMITS.maxBytes, Math.max(1, literalNumber(request && request.maxBytes, DEFAULT_LIMITS.maxBytes))),
    textLimit: Math.min(DEFAULT_LIMITS.textLimit, Math.max(1, literalNumber(request && request.textLimit, DEFAULT_LIMITS.textLimit))),
  });
  const post = (message) => {
    try { window.parent.postMessage({ channel: CHANNEL, version: VERSION, nonce: NONCE, ...message }, "*"); } catch (error) {}
  };
  const textOf = (element, limit) => {
    const raw = typeof element.textContent === "string" ? element.textContent : "";
    return raw.replace(/\\s+/g, " ").trim().slice(0, limit);
  };
  const inlineOf = (element) => {
    try {
      const style = element.getAttribute ? element.getAttribute("style") : null;
      return typeof style === "string" ? style.slice(0, 2048) : "";
    } catch (error) {
      return "";
    }
  };
  const computedOf = (element) => {
    try {
      const computed = window.getComputedStyle(element);
      return (property) => {
        try { return computed.getPropertyValue(property) || ""; } catch (error) { return ""; }
      };
    } catch (error) {
      return () => "";
    }
  };
  const stylesOf = (element) => {
    const read = computedOf(element);
    const styles = {};
    for (const property of STYLE_PROPERTIES) {
      const value = String(read(property) || "").trim();
      if (value !== "") styles[property] = value;
    }
    return styles;
  };
  const roleOf = (tag, styles, element) => {
    const display = String(styles.display || "").toLowerCase();
    const direction = String(styles["flex-direction"] || "").toLowerCase();
    let declared = "";
    try { declared = String(element.getAttribute("role") || "").toLowerCase(); } catch (error) { declared = ""; }
    let href = null;
    try { href = element.getAttribute("href"); } catch (error) { href = null; }
    if (GRAPHIC_TAGS.indexOf(tag) !== -1) return "graphic";
    if (tag === "button" || tag === "a" || BUTTON_ROLES.indexOf(declared) !== -1) {
      if (tag === "a") return href ? "button" : "text";
      return "button";
    }
    if (display === "flex" || display === "inline-flex") return direction.indexOf("column") === 0 ? "column" : "row";
    if (display === "grid" || display === "inline-grid") return "row";
    if (display === "inline" || display === "inline-block") return "text";
    const children = element.children ? element.children.length : 0;
    return children > 0 ? "column" : "text";
  };
  const boxOf = (element) => {
    const rect = element.getBoundingClientRect();
    const round = (value) => Math.round((Number(value) || 0) * 100) / 100;
    return { x: round(rect.left), y: round(rect.top), width: round(rect.width), height: round(rect.height) };
  };
  const idOf = (path) => (path.length === 0 ? "0" : "0/" + path.join("/"));
  const ancestorsOf = (path) => {
    const ancestors = [];
    for (let length = path.length - 1; length >= 0; length -= 1) {
      ancestors.unshift(length === 0 ? "0" : "0/" + path.slice(0, length).join("/"));
    }
    return ancestors;
  };
  const nodeBytesOf = (node) => byteLength(JSON.stringify({
    id: node.id,
    tag: node.tag,
    role: node.role,
    box: node.box,
    text: node.text,
    styles: node.styles,
    inline: node.inline,
  }));
  const describe = (element, path, limits) => {
    const tag = String(element.tagName || "").toLowerCase();
    const styles = stylesOf(element);
    return {
      id: idOf(path),
      tag,
      role: roleOf(tag, styles, element),
      box: boxOf(element),
      text: textOf(element, limits.textLimit),
      styles,
      inline: inlineOf(element),
      children: [],
    };
  };
  const indexOfElement = (parent, child) => {
    const children = parent.children ? Array.prototype.slice.call(parent.children) : [];
    for (let index = 0; index < children.length; index += 1) if (children[index] === child) return index;
    return -1;
  };
  const snapshot = (request) => {
    const limits = limitsOf(request);
    const root = document.documentElement;
    const reasons = new Set();
    const budget = { nodes: 0, bytes: 0 };
    const build = (element, path, level) => {
      if (level > limits.maxDepth) {
        reasons.add("depth");
        return null;
      }
      if (budget.nodes >= limits.maxNodes) {
        reasons.add("nodes");
        return null;
      }
      const node = describe(element, path, limits);
      const measured = nodeBytesOf(node);
      if (budget.bytes + measured > limits.maxBytes) {
        reasons.add("bytes");
        return null;
      }
      budget.nodes += 1;
      budget.bytes += measured;
      const children = element.children ? Array.prototype.slice.call(element.children) : [];
      for (let index = 0; index < children.length; index += 1) {
        const child = build(children[index], path.concat([index]), level + 1);
        if (child === null) break;
        node.children.push(child);
      }
      return node;
    };
    const tree = build(root, [], 1);
    if (!tree) return null;
    let depth = 0;
    const measureDepth = (node, level) => {
      if (level > depth) depth = level;
      for (const child of node.children) measureDepth(child, level + 1);
    };
    measureDepth(tree, 1);
    return {
      root: tree,
      nodes: budget.nodes,
      depth,
      bytes: budget.bytes,
      truncated: reasons.size > 0,
      truncation: Array.from(reasons),
    };
  };
  const hitTest = (x, y) => {
    const target = typeof document.elementFromPoint === "function" ? document.elementFromPoint(x, y) : null;
    if (!target) return null;
    const root = document.documentElement;
    const path = [];
    let current = target;
    while (current && current !== root) {
      const parent = current.parentElement;
      if (!parent) return null;
      const index = indexOfElement(parent, current);
      if (index < 0) return null;
      path.unshift(index);
      current = parent;
    }
    if (current !== root) return null;
    const tag = String(target.tagName || "").toLowerCase();
    return { id: idOf(path), ancestors: ancestorsOf(path), tag, box: boxOf(target) };
  };
  const validRequestId = (value) =>
    typeof value === "string" && value.length > 0 && value.length <= REQUEST_ID_LIMIT;
  window.addEventListener("message", (event) => {
    if (event.source !== window.parent) return;
    const data = event.data;
    if (!data || typeof data !== "object") return;
    if (data.channel !== CHANNEL || data.version !== VERSION || data.nonce !== NONCE) return;
    if (!validRequestId(data.requestId)) return;
    if (data.type === "artboard:snapshot") {
      try {
        const tree = snapshot(data.limits);
        if (tree === null) post({ type: "artboard:error", requestId: data.requestId, reason: "too-large" });
        else post({ type: "artboard:snapshot:result", requestId: data.requestId, snapshot: tree });
      } catch (error) {
        post({ type: "artboard:error", requestId: data.requestId, reason: "unsupported" });
      }
      return;
    }
    if (data.type === "artboard:hit-test") {
      try {
        if (typeof data.x !== "number" || typeof data.y !== "number") return;
        const hit = hitTest(data.x, data.y);
        post({ type: "artboard:hit-test:result", requestId: data.requestId, hit });
      } catch (error) {
        post({ type: "artboard:error", requestId: data.requestId, reason: "unsupported" });
      }
    }
  });
  post({ type: "artboard:ready", requestId: "artboard:ready" });`;
}

export function interiorBridgeScript(options: InteriorBridgeOptions): string {
  const attribute = (value: string): string =>
    value
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  return `<script data-artiflow-interior="${attribute(INTERIOR_CHANNEL)}" data-nonce="${attribute(options.nonce)}">
(() => {
  ${interiorBridgeBody(options)}
})();
</script>`;
}
