import {
  INTERIOR_EDIT_DIGEST_SOURCE,
  INTERIOR_EDIT_FORBIDDEN_VALUE_SOURCE,
  INTERIOR_EDIT_MAX_OPS,
  INTERIOR_EDIT_MAX_PATCH_BYTES,
  INTERIOR_EDIT_MAX_STYLE_VALUE_BYTES,
  INTERIOR_EDIT_MAX_TEXT_BYTES,
  INTERIOR_EDIT_PATH_SOURCE,
  INTERIOR_EDIT_STYLE_PROPERTIES,
} from "../html/interior-edit.ts";
import {
  INTERIOR_BUTTON_ROLES,
  INTERIOR_CHANNEL,
  INTERIOR_GRAPHIC_TAGS,
  INTERIOR_LIMITS,
  INTERIOR_MAX_REQUEST_ID,
  INTERIOR_NAMING_MAX_INPUT_TYPE,
  INTERIOR_NAMING_MAX_LENGTH,
  INTERIOR_NAMING_ROLES,
  INTERIOR_NAMING_TEXT_LIMIT,
  INTERIOR_STYLE_PROPERTIES,
  INTERIOR_VERSION,
} from "../html/interior-protocol.ts";
import {
  INTERIOR_TEXT_ALIGNS,
  INTERIOR_TEXT_BLOCKS,
  INTERIOR_TEXT_COMMANDS,
  INTERIOR_TEXT_DEFAULT_COLOR,
  INTERIOR_TEXT_EDITABLE_TAGS,
  INTERIOR_TEXT_LISTS,
  INTERIOR_TEXT_MARKS,
  INTERIOR_TEXT_MAX_HREF,
  INTERIOR_TEXT_MAX_ID,
  INTERIOR_TEXT_MAX_TAG,
  INTERIOR_TEXT_MAX_HTML,
  INTERIOR_TEXT_MAX_TEXT,
} from "../html/interior-text.ts";

import { INTERIOR_GUARDED_PARENT_TAGS, INTERIOR_MOVE_MAX_INDEX } from "../html/interior-move.ts";

export type InteriorBridgeOptions = { nonce: string };

const literal = (value: unknown): string => JSON.stringify(value).replaceAll("<", "\\u003c");

export function interiorBridgeBody({ nonce }: InteriorBridgeOptions): string {
  return `const CHANNEL = ${literal(INTERIOR_CHANNEL)};
  const VERSION = ${literal(INTERIOR_VERSION)};
  const NONCE = ${literal(nonce)};
  const STYLE_PROPERTIES = ${literal(INTERIOR_STYLE_PROPERTIES)};
  const GRAPHIC_TAGS = ${literal(INTERIOR_GRAPHIC_TAGS)};
  const BUTTON_ROLES = ${literal(INTERIOR_BUTTON_ROLES)};
  const NAMING_TEXT_LIMIT = ${literal(INTERIOR_NAMING_TEXT_LIMIT)};
  const NAMING_MAX_LENGTH = ${literal(INTERIOR_NAMING_MAX_LENGTH)};
  const NAMING_INPUT_TYPE_LIMIT = ${literal(INTERIOR_NAMING_MAX_INPUT_TYPE)};
  const NAMING_ROLES = ${literal(INTERIOR_NAMING_ROLES)};
  const NAMING_ROLE_SET = new Set(NAMING_ROLES);
  const NAMING_SKIP_TAGS = new Set(["html", "head", "body", "script", "style", "template", "noscript", "meta", "link", "title", "base", "br", "wbr", "source", "track", "param", "option", "optgroup", "datalist"]);
  const TEXT_SKIP_TAGS = new Set(["script", "style", "template", "noscript", "title", "option", "optgroup", "select", "textarea", "input", "meta", "link", "base", "canvas", "datalist"]);
  const LABELABLE_TAGS = new Set(["input", "select", "textarea", "button", "meter", "output", "progress"]);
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
  const TEXT_BLOCKS = ${literal(INTERIOR_TEXT_BLOCKS)};
  const TEXT_MARKS = ${literal(INTERIOR_TEXT_MARKS)};
  const TEXT_ALIGNS = ${literal(INTERIOR_TEXT_ALIGNS)};
  const TEXT_LISTS = ${literal(INTERIOR_TEXT_LISTS)};
  const TEXT_EDITABLE_TAGS = ${literal(INTERIOR_TEXT_EDITABLE_TAGS)};
  const TEXT_COMMANDS = ${literal(INTERIOR_TEXT_COMMANDS)};
  const TEXT_DEFAULT_COLOR = ${literal(INTERIOR_TEXT_DEFAULT_COLOR)};
  const TEXT_MAX_TEXT = ${literal(INTERIOR_TEXT_MAX_TEXT)};
  const TEXT_MAX_HTML = ${literal(INTERIOR_TEXT_MAX_HTML)};
  const TEXT_MAX_HREF = ${literal(INTERIOR_TEXT_MAX_HREF)};
  const TEXT_MAX_ID = ${literal(INTERIOR_TEXT_MAX_ID)};
  const TEXT_MAX_TAG = ${literal(INTERIOR_TEXT_MAX_TAG)};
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
  let namingReadCache = new WeakMap();
  let namingDirectCache = new WeakMap();
  let namingAggregateCache = new WeakMap();
  let namingAccessibleCache = new WeakMap();
  const resetNamingCaches = () => {
    namingReadCache = new WeakMap();
    namingDirectCache = new WeakMap();
    namingAggregateCache = new WeakMap();
    namingAccessibleCache = new WeakMap();
  };
  const readOf = (element) => {
    const cached = namingReadCache.get(element);
    if (cached) return cached;
    const read = computedOf(element);
    namingReadCache.set(element, read);
    return read;
  };
  const hasAttr = (element, name) => {
    try { return element && element.getAttribute ? element.getAttribute(name) !== null : false; } catch (error) { return false; }
  };
  const lowerTagOf = (element) => String((element && element.tagName) || "").toLowerCase();
  const isArtiflowElement = (element) => {
    if (!element) return false;
    const names = attributeNamesOf(element);
    for (let index = 0; index < names.length; index += 1) {
      const name = String(names[index] || "").toLowerCase();
      if (name.indexOf("data-artiflow-") === 0 && name !== "data-artiflow-name" && name !== "data-artiflow-overridden") return true;
    }
    return false;
  };
  const editableOf = (element) => {
    try {
      if (!element || !element.getAttribute) return false;
      const raw = element.getAttribute("contenteditable");
      if (raw === null) return false;
      return String(raw).trim().toLowerCase() !== "false";
    } catch (error) { return false; }
  };
  const isAuthorEditable = (element) => {
    let current = element;
    let steps = 0;
    while (current && steps < 512) {
      if (editableOf(current) && !(edit && edit.element === current)) return true;
      current = current.parentElement || null;
      steps += 1;
    }
    return false;
  };
  const childNodesOf = (element) => {
    try {
      if (element && element.childNodes && typeof element.childNodes.length === "number") return Array.prototype.slice.call(element.childNodes);
    } catch (error) {}
    return [];
  };
  const displayHiddenOf = (element) => {
    let current = element;
    let steps = 0;
    while (current && steps < 512) {
      if (hasAttr(current, "hidden")) return true;
      const display = String(readOf(current)("display") || "").trim().toLowerCase();
      if (display === "none") return true;
      current = current.parentElement || null;
      steps += 1;
    }
    return false;
  };
  const visibilityHiddenOf = (element) => {
    const visibility = String(readOf(element)("visibility") || "").trim().toLowerCase();
    return visibility === "hidden" || visibility === "collapse";
  };
  const visuallyHiddenOf = (element) => {
    const read = readOf(element);
    const clipPath = String(read("clip-path") || "").trim().toLowerCase();
    if (clipPath !== "" && clipPath !== "none") {
      if (clipPath.indexOf("inset(") === 0 && (clipPath.indexOf("50%") !== -1 || clipPath.indexOf("100%") !== -1)) return true;
      if (/^circle\\(\\s*0(?:px)?\\s*\\)$/.test(clipPath)) return true;
    }
    const clip = String(read("clip") || "").trim().toLowerCase();
    if (clip === "rect(0, 0, 0, 0)" || clip === "rect(0px, 0px, 0px, 0px)" || clip === "rect(0px,0px,0px,0px)" || clip.indexOf("rect(1px") === 0) return true;
    const position = String(read("position") || "").trim().toLowerCase();
    const overflow = (String(read("overflow") || "") + " " + String(read("overflow-x") || "") + " " + String(read("overflow-y") || "")).toLowerCase();
    const width = Number.parseFloat(String(read("width") || ""));
    const height = Number.parseFloat(String(read("height") || ""));
    return (position === "absolute" || position === "fixed") && overflow.indexOf("hidden") !== -1 && Number.isFinite(width) && Number.isFinite(height) && width <= 1 && height <= 1;
  };
  const segmenter = typeof Intl !== "undefined" && Intl && typeof Intl.Segmenter === "function" ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;
  const graphemesOf = (text) => {
    if (!segmenter) return Array.from(text);
    const out = [];
    for (const part of segmenter.segment(text)) out.push(part.segment);
    return out;
  };
  const clampName = (raw) => {
    const text = String(raw === null || raw === undefined ? "" : raw).replace(/\\s+/g, " ").trim();
    if (text === "") return "";
    const units = graphemesOf(text);
    const capped = units.length > NAMING_TEXT_LIMIT || text.length > NAMING_MAX_LENGTH;
    const kept = units.slice(0, NAMING_TEXT_LIMIT);
    let result = kept.join("") + (capped ? "…" : "");
    while (result.length > NAMING_MAX_LENGTH && kept.length > 0) {
      kept.pop();
      result = kept.join("") + (capped ? "…" : "");
    }
    if (result.length <= NAMING_MAX_LENGTH) return result;
    let sliced = "";
    for (const character of Array.from(result)) {
      if (sliced.length + character.length > NAMING_MAX_LENGTH) break;
      sliced += character;
    }
    return sliced;
  };
  const pushText = (state, text) => {
    if (state.done || text === "") return;
    if (state.raw.length >= NAMING_MAX_LENGTH + 1) { state.done = true; return; }
    const remaining = NAMING_MAX_LENGTH + 1 - state.raw.length;
    if (text.length > remaining) {
      state.raw += text.slice(0, remaining);
      state.done = true;
      return;
    }
    state.raw += text;
    if (state.raw.length > NAMING_TEXT_LIMIT && graphemesOf(state.raw).length > NAMING_TEXT_LIMIT + 1) state.done = true;
  };
  const collectTextOf = (rootElement, aggregate, includeAssistive) => {
    const state = { raw: "", done: false };
    const visit = (element) => {
      if (state.done || !element) return;
      const tag = lowerTagOf(element);
      if (TEXT_SKIP_TAGS.has(tag)) return;
      if (isArtiflowElement(element) || isAuthorEditable(element)) return;
      if (displayHiddenOf(element)) return;
      if (!includeAssistive && visuallyHiddenOf(element)) return;
      const visibleHere = !visibilityHiddenOf(element);
      const nodes = childNodesOf(element);
      for (let index = 0; index < nodes.length; index += 1) {
        if (state.done) return;
        const node = nodes[index];
        if (!node) continue;
        if (node.nodeType === 3) {
          if (visibleHere) pushText(state, String(node.textContent || ""));
        } else if (node.nodeType === 1) {
          if (aggregate) visit(node);
        }
      }
    };
    visit(rootElement);
    return clampName(state.raw);
  };
  const directVisibleTextOf = (element) => {
    const tag = lowerTagOf(element);
    if (TEXT_SKIP_TAGS.has(tag) || isArtiflowElement(element) || isAuthorEditable(element) || displayHiddenOf(element) || visibilityHiddenOf(element) || visuallyHiddenOf(element)) return "";
    const cached = namingDirectCache.get(element);
    if (cached !== undefined) return cached;
    const value = collectTextOf(element, false, false);
    namingDirectCache.set(element, value);
    return value;
  };
  const hasRawDirectText = (element) => {
    const tag = lowerTagOf(element);
    if (TEXT_SKIP_TAGS.has(tag) || isArtiflowElement(element) || isAuthorEditable(element)) return false;
    const nodes = childNodesOf(element);
    for (let index = 0; index < nodes.length; index += 1) {
      const node = nodes[index];
      if (node && node.nodeType === 3 && String(node.textContent || "").replace(/\\s+/g, "") !== "") return true;
    }
    return false;
  };
  const aggregateVisibleTextOf = (element) => {
    const cached = namingAggregateCache.get(element);
    if (cached !== undefined) return cached;
    const value = collectTextOf(element, true, false);
    namingAggregateCache.set(element, value);
    return value;
  };
  const accessibleTextOf = (element) => {
    const cached = namingAccessibleCache.get(element);
    if (cached !== undefined) return cached;
    const value = collectTextOf(element, true, true);
    namingAccessibleCache.set(element, value);
    return value;
  };
  const findDirectChildTagOf = (element, tagName) => {
    const children = element && element.children ? Array.prototype.slice.call(element.children) : [];
    for (let index = 0; index < children.length; index += 1) {
      if (lowerTagOf(children[index]) === tagName) return children[index];
    }
    return null;
  };
  const INLINE_TAGS = new Set(["a", "abbr", "b", "bdi", "bdo", "br", "cite", "code", "data", "del", "dfn", "em", "i", "ins", "kbd", "label", "mark", "q", "s", "samp", "small", "span", "strong", "sub", "sup", "time", "u", "var", "wbr"]);
  const OWN_TEXT_ROLES = new Set(["button", "link", "tab", "menuitem", "heading"]);
  const NATIVE_CONTAINER_TAGS = new Set(["nav", "header", "footer", "main", "form", "ul", "ol", "li", "table", "fieldset", "details", "dialog", "img", "picture", "svg", "video", "canvas", "iframe", "input", "textarea", "select"]);
  const TEXT_CONTENT_TAGS = new Set(["p", "span", "a", "abbr", "b", "bdi", "bdo", "cite", "code", "data", "del", "dfn", "em", "i", "ins", "kbd", "label", "mark", "q", "s", "samp", "small", "strong", "sub", "sup", "time", "u", "var", "figcaption", "legend", "caption", "summary", "dt", "dd"]);
  const NO_ROW_TAGS = new Set(["script", "style", "template", "noscript", "meta", "link", "title", "base", "source", "track", "param", "option", "optgroup", "datalist", "canvas"]);
  const isInlineElement = (element) => {
    const display = String(readOf(element)("display") || "").trim().toLowerCase();
    if (display === "inline" || display === "inline-block" || display === "inline-flex" || display === "inline-grid") return true;
    if (display !== "") return false;
    return INLINE_TAGS.has(lowerTagOf(element));
  };
  const orderedVisibleTextOf = (element) => {
    const state = { raw: "", done: false };
    const rootTag = lowerTagOf(element);
    if (TEXT_SKIP_TAGS.has(rootTag) || isArtiflowElement(element) || isAuthorEditable(element) || displayHiddenOf(element) || visuallyHiddenOf(element)) return "";
    const rootVisible = !visibilityHiddenOf(element);
    const visitChild = (node, visible) => {
      if (state.done || !node) return;
      if (node.nodeType === 3) {
        if (visible) pushText(state, String(node.textContent || ""));
        return;
      }
      if (node.nodeType !== 1) return;
      const tag = lowerTagOf(node);
      if (tag === "br") { pushText(state, " "); return; }
      if (TEXT_SKIP_TAGS.has(tag) || isArtiflowElement(node) || isAuthorEditable(node) || displayHiddenOf(node) || visuallyHiddenOf(node)) return;
      const here = !visibilityHiddenOf(node);
      const nonInline = !isInlineElement(node);
      if (nonInline) pushText(state, " ");
      const nodes = childNodesOf(node);
      for (let index = 0; index < nodes.length; index += 1) visitChild(nodes[index], here);
      if (nonInline) pushText(state, " ");
    };
    const nodes = childNodesOf(element);
    for (let index = 0; index < nodes.length; index += 1) visitChild(nodes[index], rootVisible);
    return clampName(state.raw);
  };
  const hasVisibleTextContent = (element) => {
    const rootVisible = !visibilityHiddenOf(element);
    const visitChild = (node, visible) => {
      if (!node) return false;
      if (node.nodeType === 3) return visible && String(node.textContent || "").replace(/\\s+/g, "") !== "";
      if (node.nodeType !== 1) return false;
      const tag = lowerTagOf(node);
      if (TEXT_SKIP_TAGS.has(tag) || isArtiflowElement(node) || displayHiddenOf(node) || visuallyHiddenOf(node)) return false;
      const here = !visibilityHiddenOf(node);
      const nodes = childNodesOf(node);
      for (let index = 0; index < nodes.length; index += 1) if (visitChild(nodes[index], here)) return true;
      return false;
    };
    const nodes = childNodesOf(element);
    for (let index = 0; index < nodes.length; index += 1) if (visitChild(nodes[index], rootVisible)) return true;
    return false;
  };
  const ownTextElementOf = (element, tag, roleRaw) => {
    if (roleRaw !== "" && NAMING_ROLE_SET.has(roleRaw)) return OWN_TEXT_ROLES.has(roleRaw);
    if (tag === "button") return true;
    if (tag === "a" && String(attributeOf(element, "href") || "") !== "") return true;
    if (/^h[1-6]$/.test(tag)) return true;
    if (NATIVE_CONTAINER_TAGS.has(tag)) return false;
    const children = element.children ? Array.prototype.slice.call(element.children) : [];
    let allInline = true;
    for (let index = 0; index < children.length; index += 1) {
      const child = children[index];
      const childTag = lowerTagOf(child);
      if (NO_ROW_TAGS.has(childTag)) continue;
      if (!isInlineElement(child)) { allInline = false; break; }
    }
    if (!allInline) return false;
    if (aggregateVisibleTextOf(element) === "") return false;
    if (hasRawDirectText(element)) return true;
    return TEXT_CONTENT_TAGS.has(tag);
  };
  const ariaLabelledByTextOf = (element) => {
    const raw = String(attributeOf(element, "aria-labelledby") || "").trim();
    if (raw === "") return "";
    const ids = raw.split(/\\s+/).slice(0, 32);
    const parts = [];
    for (let index = 0; index < ids.length; index += 1) {
      const id = ids[index];
      if (!id) continue;
      let target = null;
      try { target = typeof document.getElementById === "function" ? document.getElementById(id) : null; } catch (error) { target = null; }
      if (!target || isArtiflowElement(target)) continue;
      if (displayHiddenOf(target) || visibilityHiddenOf(target)) continue;
      const text = accessibleTextOf(target);
      if (text !== "") parts.push(text);
    }
    return clampName(parts.join(" "));
  };
  const nativeLabelOf = (element, tag) => {
    if (LABELABLE_TAGS.has(tag)) {
      let labels = null;
      try { labels = element.labels ? Array.prototype.slice.call(element.labels) : null; } catch (error) { labels = null; }
      if (labels && labels.length > 0) {
        const parts = [];
        for (let index = 0; index < labels.length; index += 1) {
          const text = accessibleTextOf(labels[index]);
          if (text !== "") parts.push(text);
        }
        const joined = clampName(parts.join(" "));
        if (joined !== "") return joined;
      }
    }
    const inputType = tag === "input" ? String(attributeOf(element, "type") || "").trim().toLowerCase() : "";
    if ((tag === "img" || (tag === "input" && inputType === "image")) && hasAttr(element, "alt")) {
      return clampName(attributeOf(element, "alt"));
    }
    if (tag === "svg") {
      const title = findDirectChildTagOf(element, "title");
      if (title) {
        const text = clampName(String(title.textContent || ""));
        if (text !== "") return text;
      }
    }
    if (tag === "fieldset") {
      const legend = findDirectChildTagOf(element, "legend");
      if (legend) {
        const text = accessibleTextOf(legend);
        if (text !== "") return text;
      }
    }
    if (tag === "table") {
      const caption = findDirectChildTagOf(element, "caption");
      if (caption) {
        const text = accessibleTextOf(caption);
        if (text !== "") return text;
      }
    }
    if (tag === "figure") {
      const figcaption = findDirectChildTagOf(element, "figcaption");
      if (figcaption) {
        const text = accessibleTextOf(figcaption);
        if (text !== "") return text;
      }
    }
    return "";
  };
  const iconLabelOf = (element, tag) => {
    const roleRaw = String(attributeOf(element, "role") || "").trim().toLowerCase().split(/\\s+/)[0] || "";
    const roleIcon = (roleRaw === "button" || roleRaw === "link") && NAMING_ROLE_SET.has(roleRaw);
    if (tag !== "button" && !(tag === "a" && String(attributeOf(element, "href") || "") !== "") && !roleIcon) return "";
    if (aggregateVisibleTextOf(element) !== "") return "";
    const parts = [];
    const visit = (node) => {
      if (!node || parts.length >= 16) return;
      const nodeTag = lowerTagOf(node);
      if (TEXT_SKIP_TAGS.has(nodeTag) || isArtiflowElement(node) || isAuthorEditable(node) || displayHiddenOf(node)) return;
      if (visuallyHiddenOf(node)) {
        const text = collectTextOf(node, true, true);
        if (text !== "") parts.push(text);
        return;
      }
      const children = node.children ? Array.prototype.slice.call(node.children) : [];
      for (let index = 0; index < children.length; index += 1) visit(children[index]);
    };
    visit(element);
    return clampName(parts.join(" "));
  };
  const placeholderLabelOf = (element, tag) => {
    if (tag !== "input" && tag !== "textarea") return "";
    if (!hasAttr(element, "placeholder")) return "";
    return clampName(attributeOf(element, "placeholder"));
  };
  const accessibleLabelOf = (element, tag) => {
    const labelledBy = ariaLabelledByTextOf(element);
    if (labelledBy !== "") return labelledBy;
    const ariaLabel = clampName(attributeOf(element, "aria-label"));
    if (ariaLabel !== "") return ariaLabel;
    const native = nativeLabelOf(element, tag);
    if (native !== "") return native;
    const icon = iconLabelOf(element, tag);
    if (icon !== "") return icon;
    return placeholderLabelOf(element, tag);
  };
  const namingOf = (element, info) => {
    const tag = info.tag;
    if (info.inputType === "hidden") return { inputType: "hidden" };
    const explicit = clampName(attributeOf(element, "data-artiflow-name"));
    const roleRaw = String(attributeOf(element, "role") || "").trim().toLowerCase().split(/\\s+/)[0] || "";
    const role = NAMING_ROLE_SET.has(roleRaw) ? roleRaw : "";
    const naming = {};
    if (info.hidden) {
      if (explicit !== "") naming.name = explicit;
      if (role !== "") naming.role = role;
      if (info.inputType !== "") naming.inputType = info.inputType;
      if (hasRawDirectText(element)) naming.hasText = true;
      if (info.assistive) naming.assistive = true;
      naming.hidden = true;
      return naming;
    }
    if (info.assistive) {
      if (explicit !== "") naming.name = explicit;
      if (role !== "") naming.role = role;
      if (info.inputType !== "") naming.inputType = info.inputType;
      if (hasRawDirectText(element)) naming.hasText = true;
      naming.assistive = true;
      return naming;
    }
    if (explicit !== "") naming.name = explicit;
    const label = accessibleLabelOf(element, tag);
    if (label !== "") naming.label = label;
    const authorEditableSelf = editableOf(element) && !(edit && edit.element === element) && !displayHiddenOf(element) && !visibilityHiddenOf(element) && !visuallyHiddenOf(element);
    const ordered = !authorEditableSelf && ownTextElementOf(element, tag, roleRaw);
    const text = ordered ? orderedVisibleTextOf(element) : directVisibleTextOf(element);
    if (text !== "") {
      naming.text = text;
      naming.hasText = true;
    } else if (authorEditableSelf && hasVisibleTextContent(element)) {
      naming.hasText = true;
    }
    if (role !== "") naming.role = role;
    if (info.inputType !== "") naming.inputType = info.inputType;
    return Object.keys(naming).length === 0 ? undefined : naming;
  };
  const inspectElement = (element, state) => {
    const tag = lowerTagOf(element);
    const read = readOf(element);
    const styles = {};
    for (const property of STYLE_PROPERTIES) {
      const value = String(read(property) || "").trim();
      if (value !== "") styles[property] = value;
    }
    const blockHidden = state.hiddenAncestor || hasAttr(element, "hidden") || String(styles.display || "").trim().toLowerCase() === "none";
    const visibility = String(read("visibility") || "").trim().toLowerCase();
    const hidden = blockHidden || visibility === "hidden" || visibility === "collapse";
    const assistive = !hidden && visuallyHiddenOf(element);
    const artiflow = state.inArtiflow || isArtiflowElement(element);
    const inputType = tag === "input" ? String(attributeOf(element, "type") || "").trim().toLowerCase().slice(0, NAMING_INPUT_TYPE_LIMIT) : "";
    const skipNaming = state.skipNaming || state.insideSvg || NAMING_SKIP_TAGS.has(tag) || artiflow;
    const childState = {
      hiddenAncestor: blockHidden,
      skipNaming: state.skipNaming || tag === "head" || tag === "template" || tag === "noscript" || tag === "script" || tag === "style" || tag === "title" || tag === "datalist" || artiflow,
      insideSvg: state.insideSvg || tag === "svg",
      inArtiflow: artiflow,
    };
    return { tag, styles, hidden, assistive, inputType, skipNaming, childState };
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
    ...(node.naming === undefined ? {} : { naming: node.naming }),
  }));
  const describe = (element, path, limits, state) => {
    const info = inspectElement(element, state);
    const node = {
      id: idOf(path),
      tag: info.tag,
      role: roleOf(info.tag, info.styles, element),
      box: boxOf(element),
      text: textOf(element, limits.textLimit),
      styles: info.styles,
      inline: inlineOf(element),
      children: [],
    };
    if (!info.skipNaming) {
      const naming = namingOf(element, info);
      if (naming !== undefined) node.naming = naming;
    }
    return { node, childState: info.childState };
  };
  const indexOfElement = (parent, child) => {
    const children = parent.children ? Array.prototype.slice.call(parent.children) : [];
    for (let index = 0; index < children.length; index += 1) if (children[index] === child) return index;
    return -1;
  };
  const pathOfElement = (target) => {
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
    return current === root ? path : null;
  };
  const pathOfId = (id) => {
    if (typeof id !== "string" || id.length === 0 || id.length > TEXT_MAX_ID) return null;
    if (id === "0") return [];
    if (id.indexOf("0/") !== 0) return null;
    const segments = id.slice(2).split("/");
    const path = [];
    for (let index = 0; index < segments.length; index += 1) {
      const segment = segments[index];
      if (!/^[0-9]+$/.test(segment)) return null;
      const value = Number(segment);
      if (!Number.isSafeInteger(value)) return null;
      path.push(value);
    }
    return path;
  };
  const elementOfPath = (path) => {
    let current = document.documentElement;
    for (let index = 0; index < path.length; index += 1) {
      const children = current && current.children ? Array.prototype.slice.call(current.children) : [];
      current = children[path[index]] || null;
      if (!current) return null;
    }
    return current || null;
  };
  const snapshot = (request) => {
    resetNamingCaches();
    const limits = limitsOf(request);
    const root = document.documentElement;
    const reasons = new Set();
    const budget = { nodes: 0, bytes: 0 };
    const build = (element, path, level, state) => {
      if (level > limits.maxDepth) {
        reasons.add("depth");
        return null;
      }
      if (budget.nodes >= limits.maxNodes) {
        reasons.add("nodes");
        return null;
      }
      const described = describe(element, path, limits, state);
      const node = described.node;
      const measured = nodeBytesOf(node);
      if (budget.bytes + measured > limits.maxBytes) {
        reasons.add("bytes");
        return null;
      }
      budget.nodes += 1;
      budget.bytes += measured;
      const children = element.children ? Array.prototype.slice.call(element.children) : [];
      for (let index = 0; index < children.length; index += 1) {
        const child = build(children[index], path.concat([index]), level + 1, described.childState);
        if (child === null) break;
        node.children.push(child);
      }
      return node;
    };
    const tree = build(root, [], 1, { hiddenAncestor: false, skipNaming: false, insideSvg: false, inArtiflow: false });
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
  const textTargetIs = (element) =>
    element !== null && element !== undefined && TEXT_EDITABLE_TAGS.indexOf(String(element.tagName || "").toLowerCase()) !== -1;
  const holdsPoint = (element, x, y) => {
    const box = element && element.getBoundingClientRect ? element.getBoundingClientRect() : null;
    if (!box) return false;
    const right = typeof box.right === "number" ? box.right : box.left + (box.width || 0);
    const bottom = typeof box.bottom === "number" ? box.bottom : box.top + (box.height || 0);
    return x >= box.left && x <= right && y >= box.top && y <= bottom;
  };
  const textTargetAt = (element, x, y) => {
    let up = element.parentElement;
    let steps = 0;
    while (up && steps < 4) {
      if (textTargetIs(up)) return up;
      up = up.parentElement;
      steps += 1;
    }
    let found = null;
    const walk = (node) => {
      if (found) return;
      const children = node && node.children ? Array.prototype.slice.call(node.children) : [];
      for (const child of children) {
        if (found) return;
        if (textTargetIs(child) && holdsPoint(child, x, y)) {
          found = child;
          return;
        }
        walk(child);
      }
    };
    walk(element);
    return found;
  };
  const hitTest = (x, y) => {
    const target = typeof document.elementFromPoint === "function" ? document.elementFromPoint(x, y) : null;
    if (!target) return null;
    const path = pathOfElement(target);
    if (path === null) return null;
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
  const oneOf = (values, raw) => typeof raw === "string" && values.indexOf(raw) !== -1;
  const colorOf = (raw) => {
    if (typeof raw !== "string") return null;
    const trimmed = raw.trim();
    if (/^#[0-9a-f]{6}$/i.test(trimmed)) return trimmed.toLowerCase();
    const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(trimmed);
    if (!short) return null;
    return ("#" + short[1] + short[1] + short[2] + short[2] + short[3] + short[3]).toLowerCase();
  };
  const rgbColorOf = (raw) => {
    const text = String(raw || "").trim().toLowerCase();
    if (text.indexOf("rgb(") !== 0 && text.indexOf("rgba(") !== 0) return null;
    if (text.charAt(text.length - 1) !== ")") return null;
    const inner = text.slice(text.indexOf("(") + 1, -1).trim();
    if (inner.indexOf("/") !== -1) return null;
    const parts = inner.split(/[ ,]+/);
    if (parts.length === 4 && Number(parts[3]) !== 1) return null;
    if (parts.length !== 3 && parts.length !== 4) return null;
    const channels = [];
    for (const part of parts.slice(0, 3)) {
      const value = Number(part);
      if (!Number.isFinite(value) || value < 0 || value > 255) return null;
      channels.push(Math.round(value).toString(16).padStart(2, "0"));
    }
    return "#" + channels.join("");
  };
  const hrefOf = (raw) => {
    if (typeof raw !== "string") return null;
    const trimmed = raw.trim();
    if (trimmed === "") return "";
    if (trimmed.length > TEXT_MAX_HREF) return null;
    if (/[\\u0000-\\u0020\\u007f]/.test(trimmed)) return null;
    const scheme = /^[a-z][a-z0-9+.-]*:/i.exec(trimmed);
    if (!scheme) return trimmed;
    const name = scheme[0].slice(0, -1).toLowerCase();
    if (name === "http" || name === "https" || name === "mailto" || name === "tel") return trimmed;
    return null;
  };
  const formatOf = (raw) => {
    if (!raw || typeof raw !== "object") return null;
    const keys = Object.keys(raw);
    if (raw.kind === "block") {
      return keys.length === 2 && keys.indexOf("block") !== -1 && oneOf(TEXT_BLOCKS, raw.block)
        ? { kind: "block", block: raw.block }
        : null;
    }
    if (raw.kind === "mark") {
      if (keys.length !== 3 || keys.indexOf("mark") === -1 || keys.indexOf("on") === -1) return null;
      if (!oneOf(TEXT_MARKS, raw.mark) || typeof raw.on !== "boolean") return null;
      return { kind: "mark", mark: raw.mark, on: raw.on };
    }
    if (raw.kind === "color") {
      if (keys.length !== 2 || keys.indexOf("color") === -1) return null;
      const color = colorOf(raw.color);
      return color === null ? null : { kind: "color", color: color };
    }
    if (raw.kind === "link") {
      if (keys.length !== 2 || keys.indexOf("href") === -1) return null;
      const href = hrefOf(raw.href);
      return href === null ? null : { kind: "link", href: href };
    }
    if (raw.kind === "list") {
      if (keys.length !== 2 || keys.indexOf("list") === -1) return null;
      if (raw.list === null) return { kind: "list", list: null };
      return oneOf(TEXT_LISTS, raw.list) ? { kind: "list", list: raw.list } : null;
    }
    if (raw.kind === "align") {
      return keys.length === 2 && keys.indexOf("align") !== -1 && oneOf(TEXT_ALIGNS, raw.align)
        ? { kind: "align", align: raw.align }
        : null;
    }
    return null;
  };
  const rawHtmlOf = (element, limit) => {
    try {
      const raw = element && typeof element.innerHTML === "string" ? element.innerHTML : "";
      const bytes = typeof TextEncoder === "function" ? new TextEncoder().encode(raw).length : raw.length;
      return bytes > limit ? { html: "", omitted: true } : { html: raw, omitted: false };
    } catch (error) { return { html: "", omitted: true }; }
  };
  const rawTextOf = (element, limit) => {
    const raw = element && typeof element.textContent === "string" ? element.textContent : "";
    const flat = raw.replace(/[\\u0000-\\u001f]+/g, " ").replace(/\\s+/g, " ").trim();
    return flat.slice(0, limit);
  };
  let edit = null;
  let last = null;
  let remembered = { color: null, href: null };
  const selectionOf = () => {
    try { return typeof window.getSelection === "function" ? window.getSelection() : null; } catch (error) { return null; }
  };
  const containsNode = (root, node) => {
    let current = node || null;
    while (current) {
      if (current === root) return true;
      current = current.parentElement || null;
    }
    return false;
  };
  const caretElementOf = (fallback) => {
    const selection = selectionOf();
    if (!selection || !selection.rangeCount || typeof selection.getRangeAt !== "function") return fallback;
    let range = null;
    try { range = selection.getRangeAt(0); } catch (error) { return fallback; }
    let node = range && range.startContainer ? range.startContainer : null;
    if (node && node.nodeType === 3) node = node.parentElement || null;
    if (!node || !edit || !containsNode(edit.element, node)) return fallback;
    return node;
  };
  const effectiveColorOf = (element) => {
    let current = element || null;
    let steps = 0;
    while (current && steps < 256) {
      const read = String(computedOf(current)("color") || "");
      const color = colorOf(read);
      if (color !== null) return color;
      const computed = rgbColorOf(read);
      if (computed !== null) return computed;
      current = current.parentElement || null;
      steps += 1;
    }
    return null;
  };
  const selectionInside = () => {
    if (!edit) return false;
    const selection = selectionOf();
    if (!selection || !selection.rangeCount || typeof selection.getRangeAt !== "function") return false;
    let range = null;
    try { range = selection.getRangeAt(0); } catch (error) { return false; }
    if (!range) return false;
    return containsNode(edit.element, range.startContainer) && containsNode(edit.element, range.endContainer);
  };
  const selectContentsOf = (element) => {
    const selection = selectionOf();
    if (!selection || typeof document.createRange !== "function") return;
    try {
      const range = document.createRange();
      range.selectNodeContents(element);
      selection.removeAllRanges();
      selection.addRange(range);
    } catch (error) {}
  };
  const exec = (name, value) => {
    if (typeof document.execCommand !== "function") return false;
    try { return document.execCommand(name, false, value) !== false; } catch (error) { return false; }
  };
  const commandState = (name) => {
    try { return typeof document.queryCommandState === "function" && document.queryCommandState(name) === true; } catch (error) { return false; }
  };
  const commandValue = (name) => {
    try { return typeof document.queryCommandValue === "function" ? String(document.queryCommandValue(name) || "") : ""; } catch (error) { return ""; }
  };
  const stateOf = () => {
    const target = edit || last;
    if (!target) {
      return {
        editing: false,
        id: null,
        tag: "p",
        block: null,
        marks: [],
        align: "left",
        list: null,
        color: TEXT_DEFAULT_COLOR,
        href: "",
        text: "",
        html: "",
        htmlOmitted: false,
        range: { start: 0, end: 0 },
      };
    }
    const element = target.element;
    const tag = String((element && element.tagName) || "").toLowerCase().slice(0, TEXT_MAX_TAG);
    const text = rawTextOf(element, TEXT_MAX_TEXT);
    const marks = [];
    for (const mark of TEXT_MARKS) if (commandState(TEXT_COMMANDS[mark])) marks.push(mark);
    let align = "left";
    if (commandState(TEXT_COMMANDS.center)) align = "center";
    else if (commandState(TEXT_COMMANDS.right)) align = "right";
    else if (commandState(TEXT_COMMANDS.justify)) align = "justify";
    let list = null;
    if (commandState(TEXT_COMMANDS.bullets)) list = "ul";
    else if (commandState(TEXT_COMMANDS.numbers)) list = "ol";
    let block = null;
    if (tag === "h1") block = "h1";
    else if (tag === "h2") block = "h2";
    else if (tag === "h3") block = "h3";
    else if (tag === "p") block = "p";
    const inner = rawHtmlOf(element, TEXT_MAX_HTML);
    const readColor = colorOf(commandValue(TEXT_COMMANDS.color));
    const ownColor = readColor !== null ? readColor : remembered.color;
    const inheritedColor = ownColor === null ? effectiveColorOf(caretElementOf(element)) : null;
    const readHref = hrefOf(commandValue(TEXT_COMMANDS.link));
    return {
      editing: edit !== null,
      id: target.id,
      tag: tag === "" ? "p" : tag,
      block: block,
      marks: marks,
      align: align,
      list: list,
      color: ownColor !== null ? ownColor : inheritedColor !== null ? inheritedColor : TEXT_DEFAULT_COLOR,
      href: readHref !== null && readHref !== "" ? readHref : remembered.href !== null ? remembered.href : "",
      text: text,
      html: inner.html,
      htmlOmitted: inner.omitted,
      range: { start: 0, end: text.length },
    };
  };
  const postStateWith = (requestId) => post({ type: "artboard:edit-text:state", requestId: requestId, state: stateOf() });
  const applyFormat = (format) => {
    if (!edit) return "not-editing";
    if (!selectionInside()) return "no-selection";
    if (format.kind === "block") return exec(TEXT_COMMANDS.block, format.block) ? "applied" : "unsupported";
    if (format.kind === "mark") {
      const name = TEXT_COMMANDS[format.mark];
      if (!name) return "unsupported";
      if (commandState(name) === format.on) return "applied";
      return exec(name, null) ? "applied" : "unsupported";
    }
    if (format.kind === "color") {
      if (!exec(TEXT_COMMANDS.color, format.color)) return "unsupported";
      remembered.color = format.color;
      return "applied";
    }
    if (format.kind === "link") {
      if (format.href === "") {
        if (!exec(TEXT_COMMANDS.unlink, null)) return "unsupported";
        remembered.href = "";
        return "applied";
      }
      if (!exec(TEXT_COMMANDS.link, format.href)) return "unsupported";
      remembered.href = format.href;
      return "applied";
    }
    if (format.kind === "list") {
      if (format.list === "ol") return exec(TEXT_COMMANDS.numbers, null) ? "applied" : "unsupported";
      if (format.list === "ul") return exec(TEXT_COMMANDS.bullets, null) ? "applied" : "unsupported";
      if (commandState(TEXT_COMMANDS.bullets)) return exec(TEXT_COMMANDS.bullets, null) ? "applied" : "unsupported";
      if (commandState(TEXT_COMMANDS.numbers)) return exec(TEXT_COMMANDS.numbers, null) ? "applied" : "unsupported";
      return "applied";
    }
    if (format.kind === "align") {
      const name = TEXT_COMMANDS[format.align];
      return name && exec(name, null) ? "applied" : "unsupported";
    }
    return "unsupported";
  };
  const handleKeyDown = (event) => {
    if (!edit) return;
    const key = String((event && (event.key || event.code)) || "");
    if (key === "Escape" || key === "Esc") {
      if (event && typeof event.preventDefault === "function") event.preventDefault();
      const previous = stopEdit();
      if (previous) postStateWith(previous.requestId);
      return;
    }
    if (key === "Enter") {
      if (event && typeof event.preventDefault === "function") event.preventDefault();
      const tag = String((edit.element && edit.element.tagName) || "").toLowerCase();
      const name = tag === "li" || tag === "ul" || tag === "ol" ? TEXT_COMMANDS.paragraph : TEXT_COMMANDS.lineBreak;
      exec(name, null);
      postStateWith(edit.requestId);
    }
  };
  const handleInput = () => {
    if (!edit) return;
    post({ type: "artboard:set-text", requestId: edit.requestId, id: edit.id, text: rawTextOf(edit.element, TEXT_MAX_TEXT) });
    postStateWith(edit.requestId);
  };
  const handleSelectionChange = () => {
    if (!edit) return;
    if (!selectionInside()) return;
    postStateWith(edit.requestId);
  };
  const stopEdit = () => {
    const previous = edit;
    if (!previous) return null;
    edit = null;
    last = previous;
    try {
      if (previous.element) {
        previous.element.removeEventListener("keydown", handleKeyDown);
        previous.element.removeEventListener("input", handleInput);
        previous.element.removeAttribute("contenteditable");
        if (typeof previous.element.blur === "function") previous.element.blur();
      }
      if (typeof document.removeEventListener === "function") {
        document.removeEventListener("selectionchange", handleSelectionChange);
      }
    } catch (error) {}
    const selection = selectionOf();
    try {
      if (selection && typeof selection.removeAllRanges === "function") selection.removeAllRanges();
    } catch (error) {}
    return previous;
  };
  const startEdit = (id, requestId, x, y) => {
    if (edit) stopEdit();
    const path = pathOfId(id);
    let element = path === null ? null : elementOfPath(path);
    if (!element) return null;
    if (!textTargetIs(element) && typeof x === "number" && typeof y === "number") {
      const resolved = textTargetAt(element, x, y);
      if (resolved) {
        element = resolved;
        id = idOf(pathOfElement(element));
      }
    }
    const tag = String(element.tagName || "").toLowerCase();
    if (TEXT_EDITABLE_TAGS.indexOf(tag) === -1) return null;
    remembered = { color: null, href: null };
    last = null;
    edit = { id: id, element: element, requestId: requestId };
    try {
      element.setAttribute("contenteditable", "true");
      if (typeof element.focus === "function") element.focus();
      if (typeof window.focus === "function") window.focus();
      element.addEventListener("keydown", handleKeyDown);
      element.addEventListener("input", handleInput);
      if (typeof document.addEventListener === "function") {
        document.addEventListener("selectionchange", handleSelectionChange);
      }
    } catch (error) {}
    exec(TEXT_COMMANDS.styleWithCss, "false");
    selectContentsOf(element);
    return edit;
  };
  const validRequestId = (value) =>
    typeof value === "string" && value.length > 0 && value.length <= REQUEST_ID_LIMIT;
  const MOVE_GUARDED = new Set(${literal(INTERIOR_GUARDED_PARENT_TAGS)});
  const MOVE_MAX_INDEX = ${literal(INTERIOR_MOVE_MAX_INDEX)};
  const moveDepthOf = (element) => {
    let depth = 0;
    let current = element;
    while (current) {
      depth += 1;
      current = current === document.documentElement ? null : current.parentElement;
    }
    return depth;
  };
  const moveSubtreeHeightOf = (element) => {
    const children = element.children ? Array.prototype.slice.call(element.children) : [];
    let height = 0;
    for (let index = 0; index < children.length; index += 1) {
      const candidate = moveSubtreeHeightOf(children[index]);
      if (candidate > height) height = candidate;
    }
    return height + 1;
  };
  const moveGuardedOf = (element) => {
    let current = element;
    while (current) {
      if (MOVE_GUARDED.has(String(current.tagName || "").toLowerCase())) return true;
      const editable = attributeOf(current, "contenteditable").trim().toLowerCase();
      if (editable !== "" && editable !== "false") return true;
      current = current === document.documentElement ? null : current.parentElement;
    }
    return false;
  };
  const moveInsideOf = (element, candidate) => {
    let current = candidate;
    while (current) {
      if (current === element) return true;
      current = current.parentElement;
    }
    return false;
  };
  const moveFailureOf = (move) => {
    if (!move || typeof move !== "object") return "invalid-node";
    if (typeof move.nodeId !== "string" || !NODE_PATH.test(move.nodeId)) return "invalid-node";
    if (typeof move.parentId !== "string") return "invalid-parent";
    if (move.parentId !== "0" && !NODE_PATH.test(move.parentId)) return "invalid-parent";
    if (typeof move.index !== "number" || !Number.isSafeInteger(move.index)) return "invalid-index";
    if (move.index < 0 || move.index > MOVE_MAX_INDEX) return "invalid-index";
    if (move.nodeId === move.parentId) return "same-node";
    return null;
  };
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
      if (data.nodeId === undefined && data.style !== undefined) return;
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
      return;
    }
    if (data.type === "artboard:move") {
      const move = { nodeId: data.nodeId, parentId: data.parentId, index: data.index };
      if (moveFailureOf(move) !== null) {
        post({ type: "artboard:error", requestId: data.requestId, reason: "invalid-edit" });
        return;
      }
      const element = elementAt(move.nodeId);
      const parent = elementAt(move.parentId);
      if (element === null || parent === null) {
        post({ type: "artboard:error", requestId: data.requestId, reason: "missing-node" });
        return;
      }
      if (parent === element || moveInsideOf(element, parent) || moveGuardedOf(parent)) {
        post({ type: "artboard:error", requestId: data.requestId, reason: "invalid-edit" });
        return;
      }
      if (moveDepthOf(parent) + moveSubtreeHeightOf(element) > DEFAULT_LIMITS.maxDepth) {
        post({ type: "artboard:error", requestId: data.requestId, reason: "invalid-edit" });
        return;
      }
      const children = parent.children ? Array.prototype.slice.call(parent.children) : [];
      const rest = children.filter((entry) => entry !== element);
      if (move.index > rest.length) {
        post({ type: "artboard:error", requestId: data.requestId, reason: "invalid-edit" });
        return;
      }
      const before = digest();
      if (element.parentElement === parent && children.indexOf(element) === move.index) {
        post({
          type: "artboard:move:result",
          requestId: data.requestId,
          nodeId: move.nodeId,
          parentId: move.parentId,
          index: move.index,
          digest: before,
          changed: false,
        });
        return;
      }
      try {
        parent.insertBefore(element, rest[move.index] === undefined ? null : rest[move.index]);
      } catch (error) {
        post({ type: "artboard:error", requestId: data.requestId, reason: "unsupported" });
        return;
      }
      const landed = indexOfElement(parent, element);
      const landedPath = pathOfElement(element);
      const parentPath = pathOfElement(parent);
      post({
        type: "artboard:move:result",
        requestId: data.requestId,
        nodeId: landedPath === null ? move.nodeId : idOf(landedPath),
        parentId: parentPath === null ? move.parentId : idOf(parentPath),
        index: landed < 0 ? move.index : landed,
        digest: digest(),
        changed: before !== digest(),
      });
      return;
    }
    if (data.type === "artboard:edit-text:start") {
      try {
        if (typeof data.id !== "string" || !startEdit(data.id, data.requestId, data.x, data.y)) {
          post({ type: "artboard:error", requestId: data.requestId, reason: "unsupported" });
          return;
        }
        postStateWith(data.requestId);
      } catch (error) {
        post({ type: "artboard:error", requestId: data.requestId, reason: "unsupported" });
      }
      return;
    }
    if (data.type === "artboard:edit-text:stop") {
      stopEdit();
      postStateWith(data.requestId);
      return;
    }
    if (data.type === "artboard:format") {
      try {
        const format = formatOf(data.format);
        const outcome = format === null ? "unsupported" : applyFormat(format);
        post({ type: "artboard:format:result", requestId: data.requestId, outcome: outcome });
        if (outcome === "applied") postStateWith(data.requestId);
      } catch (error) {
        post({ type: "artboard:format:result", requestId: data.requestId, outcome: "unsupported" });
      }
    }
  });
  if (typeof document.addEventListener === "function") {
    document.addEventListener("keydown", (event) => {
      if (!event || event.defaultPrevented || event.isComposing || edit) return;
      const key = String(event.key || "");
      if (key !== "Escape" && key !== "Esc") return;
      post({ type: "artboard:escape", requestId: "artboard:escape" });
    });
  }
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
