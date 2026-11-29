import {
  INTERIOR_EDIT_DIGEST_SOURCE,
  INTERIOR_EDIT_FORBIDDEN_VALUE_SOURCE,
  INTERIOR_EDIT_MAX_OPS,
  INTERIOR_EDIT_MAX_PATCH_BYTES,
  INTERIOR_EDIT_MAX_STYLE_VALUE_BYTES,
  INTERIOR_EDIT_MAX_TEXT_BYTES,
  INTERIOR_EDIT_PATH_SOURCE,
  INTERIOR_EDIT_STYLE_PROPERTIES,
} from "@artiflow/domain/interior-edit";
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
  const EDIT_STYLE_PROPERTIES = ${literal(INTERIOR_EDIT_STYLE_PROPERTIES)};
  const EDIT_MAX_OPS = ${literal(INTERIOR_EDIT_MAX_OPS)};
  const EDIT_MAX_STYLE_VALUE_BYTES = ${literal(INTERIOR_EDIT_MAX_STYLE_VALUE_BYTES)};
  const EDIT_MAX_TEXT_BYTES = ${literal(INTERIOR_EDIT_MAX_TEXT_BYTES)};
  const EDIT_MAX_PATCH_BYTES = ${literal(INTERIOR_EDIT_MAX_PATCH_BYTES)};
  const EDIT_STYLE_SET = new Set(EDIT_STYLE_PROPERTIES);
  const FORBIDDEN_VALUE = new RegExp(${literal(INTERIOR_EDIT_FORBIDDEN_VALUE_SOURCE)}, "i");
  const DIGEST_SHAPE = new RegExp(${literal(INTERIOR_EDIT_DIGEST_SOURCE)});
  const NODE_PATH = new RegExp(${literal(INTERIOR_EDIT_PATH_SOURCE)});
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
      digest: digest(),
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
  const digestOfText = (text) => {
    let first = 0x811c9dc5;
    let second = 0x01000193;
    for (let index = 0; index < text.length; index += 1) {
      const code = text.charCodeAt(index);
      first = Math.imul(first ^ code, 0x01000193) >>> 0;
      second = Math.imul(second ^ code, 0x00000101) >>> 0;
      second = (second + code) >>> 0;
    }
    const hex = (value) => (value >>> 0).toString(16).padStart(8, "0");
    return hex(first) + hex(second);
  };
  const attributeNamesOf = (element) => {
    try {
      if (typeof element.getAttributeNames === "function") return element.getAttributeNames();
      if (element.attributes && typeof element.attributes.length === "number") {
        const names = [];
        for (let index = 0; index < element.attributes.length; index += 1) {
          const attribute = element.attributes[index];
          if (attribute && typeof attribute.name === "string") names.push(attribute.name);
        }
        return names;
      }
    } catch (error) {}
    return [];
  };
  const attributeOf = (element, name) => {
    try {
      const value = element.getAttribute ? element.getAttribute(name) : null;
      return typeof value === "string" ? value : "";
    } catch (error) {
      return "";
    }
  };
  const digest = () => {
    const parts = [];
    const walk = (element) => {
      if (!element) return;
      parts.push(String(element.tagName || "").toLowerCase());
      const names = attributeNamesOf(element).slice().sort();
      for (const name of names) parts.push(name + "=" + attributeOf(element, name));
      const children = element.children ? Array.prototype.slice.call(element.children) : [];
      if (children.length === 0) {
        let text = "";
        try { text = typeof element.textContent === "string" ? element.textContent : ""; } catch (error) { text = ""; }
        parts.push("#t:" + text);
      }
      for (const child of children) {
        parts.push("<");
        walk(child);
      }
      parts.push(">");
    };
    try {
      walk(document.documentElement);
    } catch (error) {
      return "";
    }
    return digestOfText(parts.join(String.fromCharCode(1)));
  };
  const pathOf = (id) => {
    if (id === "0") return [];
    if (typeof id !== "string" || !NODE_PATH.test(id)) return null;
    const segments = id.slice(2).split("/");
    const path = [];
    for (const segment of segments) {
      const value = Number(segment);
      if (!Number.isSafeInteger(value) || value < 0) return null;
      path.push(value);
    }
    return path;
  };
  const elementAt = (id) => {
    const path = pathOf(id);
    if (path === null) return null;
    let current = document.documentElement;
    for (const index of path) {
      const children = current.children ? Array.prototype.slice.call(current.children) : [];
      if (index >= children.length) return null;
      current = children[index];
    }
    return current;
  };
  const patchFailureOf = (patch) => {
    if (!patch || typeof patch !== "object") return "invalid-node";
    if (pathOf(patch.nodeId) === null && patch.nodeId !== "0") return "invalid-node";
    if (typeof patch.digest !== "string" || !DIGEST_SHAPE.test(patch.digest)) return "invalid-digest";
    if (!Array.isArray(patch.ops)) return "unknown-op";
    if (patch.ops.length === 0) return "empty-ops";
    if (patch.ops.length > EDIT_MAX_OPS) return "too-many-ops";
    for (const op of patch.ops) {
      if (!op || typeof op !== "object") return "unknown-op";
      if (op.kind === "text") {
        if (Object.keys(op).length !== 2) return "unknown-op";
        if (typeof op.value !== "string") return "invalid-value";
        if (byteLength(op.value) > EDIT_MAX_TEXT_BYTES) return "too-long";
        continue;
      }
      if (op.kind !== "inline-style") return "unknown-op";
      if (Object.keys(op).length !== 3) return "unknown-op";
      if (typeof op.name !== "string" || !EDIT_STYLE_SET.has(op.name)) return "unknown-property";
      if (op.value === null) continue;
      if (typeof op.value !== "string" || op.value.trim() === "") return "invalid-value";
      if (FORBIDDEN_VALUE.test(op.value)) return "invalid-value";
      if (byteLength(op.value) > EDIT_MAX_STYLE_VALUE_BYTES) return "too-long";
    }
    try {
      if (byteLength(JSON.stringify(patch.ops)) > EDIT_MAX_PATCH_BYTES) return "too-long";
    } catch (error) {
      return "unknown-op";
    }
    return null;
  };
  const stylePartsOf = (raw) => {
    const parts = [];
    let current = "";
    let quote = null;
    let depth = 0;
    for (const character of raw) {
      if (quote !== null) {
        current += character;
        if (character === quote) quote = null;
        continue;
      }
      if (character === '"' || character === "'") {
        quote = character;
        current += character;
        continue;
      }
      if (character === "(") depth += 1;
      if (character === ")") depth = Math.max(0, depth - 1);
      if (character === ";" && depth === 0) {
        parts.push(current);
        current = "";
        continue;
      }
      current += character;
    }
    parts.push(current);
    return parts;
  };
  const DECLARATION = /^(\\s*)([-\\w]+)(\\s*:\\s*)([\\s\\S]*?)(\\s*)$/;
  const mergedStyleOf = (raw, ops) => {
    const pending = new Map();
    for (const op of ops) {
      if (op.kind !== "inline-style") continue;
      pending.set(String(op.name).trim().toLowerCase(), op.value);
    }
    if (pending.size === 0) return raw;
    if (raw.trim() === "") {
      const fresh = [];
      pending.forEach((value, name) => {
        if (value !== null) fresh.push(name + ": " + String(value).trim());
      });
      return fresh.join("; ");
    }
    const parts = stylePartsOf(raw);
    for (let index = 0; index < parts.length; index += 1) {
      const part = parts[index];
      const match = DECLARATION.exec(part);
      if (match === null) continue;
      const name = String(match[2] || "").toLowerCase();
      if (!pending.has(name)) continue;
      const value = pending.get(name);
      pending.delete(name);
      if (value === null) {
        parts[index] = null;
        continue;
      }
      const trimmed = String(value).trim();
      if (trimmed === String(match[4] || "").trim()) continue;
      parts[index] = String(match[1] || "") + String(match[2] || "") + String(match[3] || "") + trimmed + String(match[5] || "");
    }
    const added = [];
    pending.forEach((value, name) => {
      if (value !== null) added.push(name + ": " + String(value).trim());
    });
    if (added.length > 0) {
      const trailing = parts.length > 1 && String(parts[parts.length - 1] || "").trim() === "";
      const anchor = trailing ? parts.length - 1 : parts.length;
      parts.splice(anchor, 0, ...added.map((entry) => " " + entry));
    }
    return parts.filter((part) => part !== null).join(";");
  };
  const applyPatch = (element, ops) => {
    for (const op of ops) {
      if (op.kind === "text") element.textContent = op.value;
    }
    const styleOps = ops.filter((op) => op.kind === "inline-style");
    if (styleOps.length === 0) return;
    const raw = attributeOf(element, "style");
    const next = mergedStyleOf(raw, styleOps);
    if (next === raw) return;
    if (next.trim() === "") {
      if (typeof element.removeAttribute === "function") element.removeAttribute("style");
      return;
    }
    if (typeof element.setAttribute === "function") element.setAttribute("style", next);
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
    if (data.type === "artboard:patch") {
      const patch = { nodeId: data.nodeId, digest: data.digest, ops: data.ops };
      if (patchFailureOf(patch) !== null) {
        post({ type: "artboard:error", requestId: data.requestId, reason: "invalid-edit" });
        return;
      }
      const element = elementAt(patch.nodeId);
      if (element === null) {
        post({ type: "artboard:error", requestId: data.requestId, reason: "missing-node" });
        return;
      }
      const before = digest();
      if (before !== "" && patch.digest !== before) {
        post({ type: "artboard:error", requestId: data.requestId, reason: "stale" });
        return;
      }
      try {
        applyPatch(element, patch.ops);
        const after = digest();
        post({
          type: "artboard:patch:result",
          requestId: data.requestId,
          nodeId: patch.nodeId,
          digest: after,
          changed: before !== after,
        });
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
