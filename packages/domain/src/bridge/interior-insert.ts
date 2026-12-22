import { INTERIOR_INSERT_KINDS, INTERIOR_INSERT_POSITIONS } from "@artiflow/contracts/scene-vocabulary";
import { INTERIOR_EDIT_DIGEST_SOURCE, INTERIOR_EDIT_PATH_SOURCE } from "../html/interior-edit.ts";
import { INTERIOR_CHANNEL, INTERIOR_VERSION, interiorPathOf, type InteriorRole } from "../html/interior-protocol.ts";

export { INTERIOR_INSERT_KINDS, INTERIOR_INSERT_POSITIONS };

export type InteriorInsertKind = (typeof INTERIOR_INSERT_KINDS)[number];

export const INTERIOR_STRUCTURE_OPS = ["duplicate", "remove"] as const;

export type InteriorStructureOp = (typeof INTERIOR_STRUCTURE_OPS)[number];

export const INTERIOR_STRUCTURE_LOCKED_TAGS = ["html", "head", "body"] as const;

export type InteriorInsertPosition = (typeof INTERIOR_INSERT_POSITIONS)[number];

export const INTERIOR_INSERT_WRAP_KINDS: readonly InteriorInsertKind[] = ["stack", "grid", "link"];

export const INTERIOR_INSERT_CONTAINER_ROLES: readonly InteriorRole[] = ["row", "column"];

export const INTERIOR_INSERT_LINK_HREF = "#";

export const INTERIOR_INSERT_CHANNEL = INTERIOR_CHANNEL;

export const INTERIOR_INSERT_VERSION = INTERIOR_VERSION;

export const INTERIOR_INSERT_MAX_REQUEST_ID = 128;

export const INTERIOR_INSERT_MAX_DEPTH = 24;

export const INTERIOR_INSERT_DIGEST_SOURCE = INTERIOR_EDIT_DIGEST_SOURCE;

export const INTERIOR_INSERT_PATH_SOURCE = INTERIOR_EDIT_PATH_SOURCE;

export type InteriorInsertPiece = {
  readonly tag: string;
  readonly styles: Readonly<Record<string, string>>;
  readonly text: string;
  readonly href: string | null;
};

export const INTERIOR_INSERT_PIECES: Readonly<Record<InteriorInsertKind, InteriorInsertPiece>> = {
  text: {
    tag: "p",
    styles: { margin: "0px", "font-size": "15px", "line-height": "1.4", color: "#111827" },
    text: "Text",
    href: null,
  },
  stack: {
    tag: "div",
    styles: { display: "flex", "flex-direction": "column", gap: "8px" },
    text: "",
    href: null,
  },
  grid: {
    tag: "div",
    styles: { display: "grid", "grid-template-columns": "repeat(2, minmax(0, 1fr))", gap: "8px" },
    text: "",
    href: null,
  },
  rect: {
    tag: "div",
    styles: { width: "160px", height: "120px", "background-color": "#e5e7eb", "border-radius": "8px" },
    text: "",
    href: null,
  },
  link: {
    tag: "a",
    styles: { color: "#2563eb", "text-decoration": "underline" },
    text: "",
    href: INTERIOR_INSERT_LINK_HREF,
  },
};

export type InteriorInsertCommand = {
  readonly type: "artboard:insert";
  readonly requestId: string;
  readonly kind: InteriorInsertKind;
  readonly anchorNodeId: string;
  readonly position: InteriorInsertPosition;
};

export type InteriorStructureCommand = {
  readonly type: "artboard:structure";
  readonly requestId: string;
  readonly op: InteriorStructureOp;
  readonly nodeId: string;
};

export type InteriorStructureReply = {
  readonly type: "artboard:structure:result";
  readonly requestId: string;
  readonly op: InteriorStructureOp;
  readonly nodeId: string;
  readonly digest: string;
};

export type InteriorInsertReply = {
  readonly type: "artboard:insert:result";
  readonly requestId: string;
  readonly kind: InteriorInsertKind;
  readonly nodeId: string;
  readonly digest: string;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isString = (value: unknown): value is string => typeof value === "string";

const validRequestId = (value: unknown): value is string =>
  isString(value) && value.length > 0 && value.length <= INTERIOR_INSERT_MAX_REQUEST_ID;

const validNodeId = (value: unknown): value is string => isString(value) && interiorPathOf(value) !== null;

const validDigest = (value: unknown): value is string =>
  isString(value) && new RegExp(INTERIOR_INSERT_DIGEST_SOURCE).test(value);

export const interiorInsertKindIsValid = (value: unknown): value is InteriorInsertKind =>
  INTERIOR_INSERT_KINDS.includes(value as InteriorInsertKind);

export const interiorInsertPositionIsValid = (value: unknown): value is InteriorInsertPosition =>
  INTERIOR_INSERT_POSITIONS.includes(value as InteriorInsertPosition);

export const interiorInsertWraps = (kind: InteriorInsertKind): boolean => INTERIOR_INSERT_WRAP_KINDS.includes(kind);

export const interiorInsertPositionOf = (
  kind: InteriorInsertKind,
  anchorRole: InteriorRole | null,
): InteriorInsertPosition =>
  !interiorInsertWraps(kind) && anchorRole !== null && INTERIOR_INSERT_CONTAINER_ROLES.includes(anchorRole)
    ? "into"
    : "after";

export const interiorInsertCommandOf = (raw: unknown): InteriorInsertCommand | null => {
  if (!isRecord(raw)) return null;
  const { requestId, kind, anchorNodeId, position } = raw;
  if (!validRequestId(requestId)) return null;
  if (!interiorInsertKindIsValid(kind)) return null;
  if (!validNodeId(anchorNodeId)) return null;
  if (!interiorInsertPositionIsValid(position)) return null;
  return { type: "artboard:insert", requestId, kind, anchorNodeId, position };
};

export const interiorInsertReplyIsValid = (raw: unknown): raw is InteriorInsertReply => {
  if (!isRecord(raw)) return false;
  const { requestId, kind, nodeId, digest } = raw;
  if (raw.type !== "artboard:insert:result") return false;
  if (!validRequestId(requestId)) return false;
  if (!interiorInsertKindIsValid(kind)) return false;
  if (!validNodeId(nodeId)) return false;
  return validDigest(digest);
};

export const interiorStructureOpIsValid = (value: unknown): value is InteriorStructureOp =>
  INTERIOR_STRUCTURE_OPS.includes(value as InteriorStructureOp);

export const interiorStructureCommandOf = (raw: unknown): InteriorStructureCommand | null => {
  if (!isRecord(raw)) return null;
  const { requestId, op, nodeId } = raw;
  if (!validRequestId(requestId)) return null;
  if (!interiorStructureOpIsValid(op)) return null;
  if (!validNodeId(nodeId)) return null;
  return { type: "artboard:structure", requestId, op, nodeId };
};

export const interiorStructureReplyIsValid = (raw: unknown): raw is InteriorStructureReply => {
  if (!isRecord(raw)) return false;
  const { requestId, op, nodeId, digest } = raw;
  if (raw.type !== "artboard:structure:result") return false;
  if (!validRequestId(requestId)) return false;
  if (!interiorStructureOpIsValid(op)) return false;
  if (!validNodeId(nodeId)) return false;
  return validDigest(digest);
};

export function encodeInteriorStructureCommand(
  command: InteriorStructureCommand,
  nonce: string,
): Readonly<Record<string, unknown>> {
  return {
    channel: INTERIOR_INSERT_CHANNEL,
    version: INTERIOR_INSERT_VERSION,
    nonce,
    ...command,
  };
}

export function encodeInteriorInsertCommand(
  command: InteriorInsertCommand,
  nonce: string,
): Readonly<Record<string, unknown>> {
  return {
    channel: INTERIOR_INSERT_CHANNEL,
    version: INTERIOR_INSERT_VERSION,
    nonce,
    ...command,
  };
}

const literal = (value: unknown): string => JSON.stringify(value).replaceAll("<", "\\u003c");

const escapeInsertText = (text: string): string =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const escapeInsertAttribute = (value: string): string =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

export const interiorInsertMarkupOf = (kind: InteriorInsertKind): string => {
  const piece = INTERIOR_INSERT_PIECES[kind];
  const declarations = Object.entries(piece.styles)
    .map(([name, value]) => `${name}: ${value};`)
    .join(" ");
  const href = piece.href === null ? "" : ` href="${escapeInsertAttribute(piece.href)}"`;
  const style = declarations === "" ? "" : ` style="${escapeInsertAttribute(declarations)}"`;
  return `<${piece.tag}${href}${style}>${escapeInsertText(piece.text)}</${piece.tag}>`;
};

export const interiorInsertMarkupByKind = (): Readonly<Record<InteriorInsertKind, string>> =>
  Object.fromEntries(INTERIOR_INSERT_KINDS.map((kind) => [kind, interiorInsertMarkupOf(kind)])) as Readonly<
    Record<InteriorInsertKind, string>
  >;

export type InteriorInsertBridgeOptions = { nonce: string };

export function interiorInsertBridgeBody({ nonce }: InteriorInsertBridgeOptions): string {
  return `const CHANNEL = ${literal(INTERIOR_INSERT_CHANNEL)};
  const VERSION = ${literal(INTERIOR_INSERT_VERSION)};
  const NONCE = ${literal(nonce)};
  const PIECES = ${literal(INTERIOR_INSERT_PIECES)};
  const KINDS = ${literal(INTERIOR_INSERT_KINDS)};
  const POSITIONS = ${literal(INTERIOR_INSERT_POSITIONS)};
  const STRUCTURE_OPS = ${literal(INTERIOR_STRUCTURE_OPS)};
  const LOCKED_TAGS = ${literal(INTERIOR_STRUCTURE_LOCKED_TAGS)};
  const WRAP_KINDS = ${literal(INTERIOR_INSERT_WRAP_KINDS)};
  const MAX_DEPTH = ${literal(INTERIOR_INSERT_MAX_DEPTH)};
  const REQUEST_ID_LIMIT = ${literal(INTERIOR_INSERT_MAX_REQUEST_ID)};
  const NODE_PATH = new RegExp(${literal(INTERIOR_INSERT_PATH_SOURCE)});
  const post = (message) => {
    try { window.parent.postMessage({ channel: CHANNEL, version: VERSION, nonce: NONCE, ...message }, "*"); } catch (error) {}
  };
  const slice = (list) => Array.prototype.slice.call(list || []);
  const pathOf = (id) => {
    if (id === "0") return [];
    if (typeof id !== "string" || !NODE_PATH.test(id)) return null;
    const segments = id.slice(2).split("/");
    const path = [];
    for (const segment of segments) {
      const index = Number(segment);
      if (!Number.isSafeInteger(index) || index < 0) return null;
      path.push(index);
    }
    return path.length > MAX_DEPTH ? null : path;
  };
  const elementAt = (id) => {
    const path = pathOf(id);
    if (path === null) return null;
    let current = document.documentElement;
    for (const index of path) {
      const children = slice(current && current.children);
      if (index >= children.length) return null;
      current = children[index];
    }
    return current;
  };
  const idOf = (element) => {
    const path = [];
    let current = element || null;
    while (current && current !== document.documentElement) {
      const parent = current.parentElement || null;
      if (!parent) return null;
      const index = slice(parent.children).indexOf(current);
      if (index < 0) return null;
      path.unshift(index);
      if (path.length > MAX_DEPTH) return null;
      current = parent;
    }
    if (current !== document.documentElement) return null;
    return path.length === 0 ? "0" : "0/" + path.join("/");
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
      const children = element.children ? slice(element.children) : [];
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
  const createPiece = (kind) => {
    const piece = PIECES[kind];
    const element = document.createElement(piece.tag);
    const properties = Object.keys(piece.styles);
    for (const property of properties) {
      const target = element.style;
      if (!target || typeof target.setProperty !== "function") continue;
      target.setProperty(property, piece.styles[property]);
    }
    if (typeof piece.href === "string" && piece.href !== "") element.setAttribute("href", piece.href);
    if (piece.text !== "") element.textContent = piece.text;
    return element;
  };
  const insertPiece = (anchor, kind, position) => {
    const parent = anchor.parentElement || null;
    if (WRAP_KINDS.indexOf(kind) >= 0) {
      if (!parent || typeof parent.insertBefore !== "function") return null;
      const container = createPiece(kind);
      parent.insertBefore(container, anchor);
      container.appendChild(anchor);
      return idOf(container);
    }
    if (position === "into") {
      if (typeof anchor.appendChild !== "function") return null;
      const piece = createPiece(kind);
      anchor.appendChild(piece);
      return idOf(piece);
    }
    if (!parent || typeof parent.insertBefore !== "function") return null;
    const siblings = slice(parent.children);
    const index = siblings.indexOf(anchor);
    if (index < 0) return null;
    const reference = position === "before" ? anchor : siblings[index + 1] || null;
    const piece = createPiece(kind);
    parent.insertBefore(piece, reference);
    return idOf(piece);
  };
  const restructure = (element, op) => {
    const parent = element.parentElement || null;
    if (!parent || parent === document.documentElement) return null;
    if (LOCKED_TAGS.indexOf(String(element.tagName || "").toLowerCase()) >= 0) return null;
    if (op === "duplicate") {
      if (typeof element.cloneNode !== "function" || typeof parent.insertBefore !== "function") return null;
      const copy = element.cloneNode(true);
      parent.insertBefore(copy, element.nextElementSibling || null);
      return idOf(copy);
    }
    if (typeof parent.removeChild !== "function") return null;
    parent.removeChild(element);
    return idOf(parent);
  };
  const structure = (data) => {
    if (STRUCTURE_OPS.indexOf(data.op) < 0) {
      post({ type: "artboard:error", requestId: data.requestId, reason: "unsupported" });
      return;
    }
    const element = elementAt(data.nodeId);
    if (!element) {
      post({ type: "artboard:error", requestId: data.requestId, reason: "out-of-frame" });
      return;
    }
    let nodeId = null;
    try {
      nodeId = restructure(element, data.op);
    } catch (error) {
      nodeId = null;
    }
    if (typeof nodeId !== "string" || !elementAt(nodeId)) {
      post({ type: "artboard:error", requestId: data.requestId, reason: "unsupported" });
      return;
    }
    post({ type: "artboard:structure:result", requestId: data.requestId, op: data.op, nodeId, digest: digest() });
  };
  window.addEventListener("message", (event) => {
    if (event.source !== window.parent) return;
    const data = event.data;
    if (!data || typeof data !== "object") return;
    if (data.channel !== CHANNEL || data.version !== VERSION || data.nonce !== NONCE) return;
    if (typeof data.requestId !== "string" || data.requestId.length === 0) return;
    if (data.requestId.length > REQUEST_ID_LIMIT) return;
    if (data.type === "artboard:structure") {
      structure(data);
      return;
    }
    if (data.type !== "artboard:insert") return;
    if (KINDS.indexOf(data.kind) < 0 || POSITIONS.indexOf(data.position) < 0) {
      post({ type: "artboard:error", requestId: data.requestId, reason: "unsupported" });
      return;
    }
    const anchor = elementAt(data.anchorNodeId);
    if (!anchor) {
      post({ type: "artboard:error", requestId: data.requestId, reason: "out-of-frame" });
      return;
    }
    let nodeId = null;
    try {
      nodeId = insertPiece(anchor, data.kind, data.position);
    } catch (error) {
      nodeId = null;
    }
    if (typeof nodeId !== "string" || !elementAt(nodeId)) {
      post({ type: "artboard:error", requestId: data.requestId, reason: "out-of-frame" });
      return;
    }
    post({ type: "artboard:insert:result", requestId: data.requestId, kind: data.kind, nodeId, digest: digest() });
  });`;
}

export function interiorInsertBridgeScript(options: InteriorInsertBridgeOptions): string {
  const attribute = (value: string): string =>
    value
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  return `<script data-artiflow-insert="${attribute(INTERIOR_INSERT_CHANNEL)}" data-nonce="${attribute(options.nonce)}">
(() => {
  ${interiorInsertBridgeBody(options)}
})();
</script>`;
}
