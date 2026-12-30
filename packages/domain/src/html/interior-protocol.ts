import { ARTBOARD_OP_CONTENT_MAX_BYTES } from "@artiflow/contracts/scene-vocabulary";

import { BRIDGE_CHANNEL, BRIDGE_VERSION, type BridgeNonce } from "../bridge/html-bridge.ts";
import { interiorMoveFailureOf, interiorMoveIndexIsValid } from "./interior-move.ts";
import {
  interiorEditDigestIsValid,
  interiorEditNodeIdIsValid,
  interiorPatchFailureOf,
  type InteriorPatchOp,
} from "./interior-edit.ts";
import {
  INTERIOR_TEXT_ALIGNS,
  INTERIOR_TEXT_BLOCKS,
  INTERIOR_TEXT_LISTS,
  INTERIOR_TEXT_MARKS,
  INTERIOR_TEXT_MAX_ID,
  INTERIOR_TEXT_MAX_TAG,
  INTERIOR_TEXT_MAX_HTML,
  INTERIOR_TEXT_MAX_TEXT,
  INTERIOR_TEXT_OUTCOMES,
  interiorTextColorOf,
  interiorTextFormatIsValid,
  interiorTextHrefOf,
  type InteriorTextAlign,
  type InteriorTextBlock,
  type InteriorTextFormat,
  type InteriorTextList,
  type InteriorTextOutcome,
  type InteriorTextRange,
  type InteriorTextState,
} from "./interior-text.ts";

export const INTERIOR_CHANNEL = BRIDGE_CHANNEL;
export const INTERIOR_VERSION = BRIDGE_VERSION;
export const INTERIOR_MAX_DEPTH = 24;
export const INTERIOR_MAX_NODES = 5000;
export const INTERIOR_MAX_BYTES = 512 * 1024;
export const INTERIOR_TEXT_LIMIT = 400;
export const INTERIOR_MAX_REQUEST_ID = 128;
export const INTERIOR_MAX_COORDINATE = 10_000_000;
export const INTERIOR_STYLE_VALUE_LIMIT = 512;
export const INTERIOR_NAMING_TEXT_LIMIT = 80;
export const INTERIOR_NAMING_MAX_LENGTH = 1024;
export const INTERIOR_NAMING_MAX_INPUT_TYPE = 32;

export const INTERIOR_NAMING_ROLES = [
  "button",
  "link",
  "tab",
  "menuitem",
  "switch",
  "checkbox",
  "navigation",
  "dialog",
  "list",
  "listitem",
  "table",
  "heading",
  "img",
  "image",
] as const;

export type InteriorNamingRole = (typeof INTERIOR_NAMING_ROLES)[number];

export type InteriorNaming = {
  readonly label?: string;
  readonly text?: string;
  readonly role?: InteriorNamingRole;
  readonly name?: string;
  readonly hidden?: boolean;
  readonly inputType?: string;
  readonly hasText?: boolean;
  readonly assistive?: boolean;
};

export type InteriorRole = "row" | "column" | "text" | "button" | "graphic";

export const INTERIOR_ROLES: readonly InteriorRole[] = ["row", "column", "text", "button", "graphic"];

export const INTERIOR_STYLE_PROPERTIES = [
  "width",
  "height",
  "min-width",
  "max-width",
  "min-height",
  "max-height",
  "display",
  "flex-direction",
  "flex-wrap",
  "grid-template-columns",
  "grid-template-rows",
  "grid-auto-flow",
  "gap",
  "row-gap",
  "column-gap",
  "align-items",
  "align-content",
  "justify-content",
  "justify-items",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "margin-top",
  "margin-right",
  "margin-bottom",
  "margin-left",
  "background-color",
  "background-image",
  "color",
  "font-family",
  "font-size",
  "font-weight",
  "text-align",
  "border-width",
  "border-style",
  "border-color",
  "border-radius",
  "box-shadow",
  "opacity",
  "overflow-x",
  "overflow-y",
  "position",
  "cursor",
] as const;

export type InteriorStyleProperty = (typeof INTERIOR_STYLE_PROPERTIES)[number];

export const INTERIOR_GRAPHIC_TAGS = [
  "svg",
  "img",
  "canvas",
  "video",
  "iframe",
  "picture",
  "object",
  "embed",
  "use",
  "path",
  "g",
] as const;

export const INTERIOR_BUTTON_ROLES = ["button", "link", "menuitem", "tab", "switch"] as const;

export type InteriorBox = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
};

export type InteriorStyles = Readonly<Record<string, string>>;

export type InteriorNode = {
  readonly id: string;
  readonly tag: string;
  readonly role: InteriorRole;
  readonly box: InteriorBox;
  readonly text: string;
  readonly styles: InteriorStyles;
  readonly inline: string;
  readonly children: readonly InteriorNode[];
  readonly naming?: InteriorNaming;
};

export type InteriorTruncation = "depth" | "nodes" | "bytes";

export type InteriorSnapshot = {
  readonly root: InteriorNode;
  readonly digest: string;
  readonly nodes: number;
  readonly depth: number;
  readonly bytes: number;
  readonly truncated: boolean;
  readonly truncation: readonly InteriorTruncation[];
  readonly devicePixelRatio?: number;
};

export type InteriorLimits = {
  readonly maxDepth: number;
  readonly maxNodes: number;
  readonly maxBytes: number;
  readonly textLimit: number;
};

export type InteriorHitTest = {
  readonly id: string;
  readonly ancestors: readonly string[];
  readonly tag: string;
  readonly box: InteriorBox;
};

export type InteriorCommand =
  | {
      readonly type: "artboard:snapshot";
      readonly requestId: string;
      readonly limits?: Partial<InteriorLimits>;
    }
  | {
      readonly type: "artboard:hit-test";
      readonly requestId: string;
      readonly x: number;
      readonly y: number;
    }
  | {
      readonly type: "artboard:patch";
      readonly requestId: string;
      readonly nodeId: string;
      readonly digest: string;
      readonly ops: readonly InteriorPatchOp[];
    }
  | {
      readonly type: "artboard:content";
      readonly requestId: string;
      readonly nodeId: string;
      readonly digest: string;
      readonly html: string;
    }
  | {
      readonly type: "artboard:move";
      readonly requestId: string;
      readonly nodeId: string;
      readonly parentId: string;
      readonly index: number;
    }
  | {
      readonly type: "artboard:edit-text:start";
      readonly requestId: string;
      readonly id: string;
      readonly x?: number;
      readonly y?: number;
    }
  | { readonly type: "artboard:edit-text:stop"; readonly requestId: string }
  | { readonly type: "artboard:format"; readonly requestId: string; readonly format: InteriorTextFormat };

export type InteriorReply =
  | { readonly type: "artboard:ready"; readonly requestId: string }
  | { readonly type: "artboard:escape"; readonly requestId: string }
  | { readonly type: "artboard:snapshot:result"; readonly requestId: string; readonly snapshot: InteriorSnapshot }
  | {
      readonly type: "artboard:hit-test:result";
      readonly requestId: string;
      readonly hit: InteriorHitTest | null;
    }
  | {
      readonly type: "artboard:patch:result";
      readonly requestId: string;
      readonly nodeId: string;
      readonly digest: string;
      readonly changed: boolean;
    }
  | {
      readonly type: "artboard:move:result";
      readonly requestId: string;
      readonly nodeId: string;
      readonly parentId: string;
      readonly index: number;
      readonly digest: string;
      readonly changed: boolean;
    }
  | { readonly type: "artboard:edit-text:state"; readonly requestId: string; readonly state: InteriorTextState }
  | { readonly type: "artboard:set-text"; readonly requestId: string; readonly id: string; readonly text: string }
  | { readonly type: "artboard:format:result"; readonly requestId: string; readonly outcome: InteriorTextOutcome }
  | { readonly type: "artboard:error"; readonly requestId: string; readonly reason: InteriorFailure };

export type InteriorFailure = "unsupported" | "out-of-frame" | "too-large" | "stale" | "missing-node" | "invalid-edit";

export const INTERIOR_FAILURES: readonly InteriorFailure[] = [
  "unsupported",
  "out-of-frame",
  "too-large",
  "stale",
  "missing-node",
  "invalid-edit",
];

export type InteriorMessage = InteriorCommand | InteriorReply;

export type InteriorEnvelope = {
  readonly channel: string;
  readonly version: number;
  readonly nonce: string;
};

export type InteriorValidationFailure =
  "not-an-object" | "wrong-channel" | "wrong-version" | "wrong-source" | "wrong-nonce" | "budget" | "schema";

export type InteriorValidation =
  | { readonly ok: true; readonly message: InteriorEnvelope & InteriorMessage }
  | { readonly ok: false; readonly reason: InteriorValidationFailure };

export const INTERIOR_LIMITS: InteriorLimits = {
  maxDepth: INTERIOR_MAX_DEPTH,
  maxNodes: INTERIOR_MAX_NODES,
  maxBytes: INTERIOR_MAX_BYTES,
  textLimit: INTERIOR_TEXT_LIMIT,
};

const clampCount = (value: unknown, ceiling: number): number => {
  const parsed = typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : ceiling;
  return Math.min(ceiling, Math.max(1, parsed));
};

export const interiorLimitsOf = (request?: Partial<InteriorLimits> | null): InteriorLimits => ({
  maxDepth: clampCount(request?.maxDepth, INTERIOR_LIMITS.maxDepth),
  maxNodes: clampCount(request?.maxNodes, INTERIOR_LIMITS.maxNodes),
  maxBytes: clampCount(request?.maxBytes, INTERIOR_LIMITS.maxBytes),
  textLimit: clampCount(request?.textLimit, INTERIOR_LIMITS.textLimit),
});

const encoder = new TextEncoder();

export const interiorByteLength = (text: string): number => encoder.encode(text).length;

export const interiorTextOf = (text: string, limit = INTERIOR_TEXT_LIMIT): string =>
  text.replace(/\s+/g, " ").trim().slice(0, Math.max(0, limit));

const graphemeSegmenter =
  typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : null;

export const interiorGraphemesOf = (text: string): string[] => {
  if (graphemeSegmenter === null) return Array.from(text);
  const graphemes: string[] = [];
  for (const part of graphemeSegmenter.segment(text)) graphemes.push(part.segment);
  return graphemes;
};

export const interiorGraphemeCountOf = (text: string): number => interiorGraphemesOf(text).length;

export const interiorNamingTextOf = (raw: string, limit = INTERIOR_NAMING_TEXT_LIMIT): string => {
  const collapsed = raw.replace(/\s+/g, " ").trim();
  if (collapsed === "") return "";
  const units = interiorGraphemesOf(collapsed);
  const capped = units.length > limit || collapsed.length > INTERIOR_NAMING_MAX_LENGTH;
  const kept = units.slice(0, Math.max(0, limit));
  let result = kept.join("") + (capped ? "…" : "");
  while (result.length > INTERIOR_NAMING_MAX_LENGTH && kept.length > 0) {
    kept.pop();
    result = kept.join("") + (capped ? "…" : "");
  }
  if (result.length <= INTERIOR_NAMING_MAX_LENGTH) return result;
  let sliced = "";
  for (const character of result) {
    if (sliced.length + character.length > INTERIOR_NAMING_MAX_LENGTH) break;
    sliced += character;
  }
  return sliced;
};

const round = (value: number): number => Math.round(value * 100) / 100;

export const interiorBoxOf = (
  rect: { readonly left: number; readonly top: number; readonly width: number; readonly height: number },
  scroll: { readonly x: number; readonly y: number } = { x: 0, y: 0 },
): InteriorBox => ({
  x: round(rect.left + scroll.x),
  y: round(rect.top + scroll.y),
  width: round(rect.width),
  height: round(rect.height),
});

export type InteriorFacts = {
  readonly tag: string;
  readonly display?: string;
  readonly flexDirection?: string;
  readonly declaredRole?: string;
  readonly href?: string | null;
  readonly hasElementChildren?: boolean;
};

const GRAPHIC = new Set<string>(INTERIOR_GRAPHIC_TAGS);
const BUTTON_ROLES = new Set<string>(INTERIOR_BUTTON_ROLES);

const inlineDisplay = (display: string): boolean =>
  display === "inline" || display === "inline-block" || display === "inline-flex" || display === "inline-grid";

export const interiorRoleOf = (facts: InteriorFacts): InteriorRole => {
  const tag = facts.tag.toLowerCase();
  const display = (facts.display ?? "").toLowerCase();
  const direction = (facts.flexDirection ?? "").toLowerCase();
  const declared = (facts.declaredRole ?? "").toLowerCase();
  if (GRAPHIC.has(tag)) return "graphic";
  if (tag === "button" || tag === "a" || BUTTON_ROLES.has(declared)) {
    if (tag === "a") return facts.href !== null && facts.href !== undefined && facts.href !== "" ? "button" : "text";
    return "button";
  }
  if (display === "flex" || display === "inline-flex") return direction.startsWith("column") ? "column" : "row";
  if (display === "grid" || display === "inline-grid") return "row";
  if (inlineDisplay(display)) return "text";
  return facts.hasElementChildren === true ? "column" : "text";
};

export const interiorStylesOf = (read: (property: InteriorStyleProperty) => string | undefined): InteriorStyles => {
  const styles: Record<string, string> = {};
  for (const property of INTERIOR_STYLE_PROPERTIES) {
    const value = (read(property) ?? "").trim();
    if (value !== "") styles[property] = value;
  }
  return styles;
};

export const interiorPathIdOf = (path: readonly number[]): string => (path.length === 0 ? "0" : `0/${path.join("/")}`);

export const interiorPathOf = (id: string): number[] | null => {
  if (id === "0") return [];
  if (!id.startsWith("0/")) return null;
  const segments = id.slice(2).split("/");
  if (segments.length === 0) return null;
  const path: number[] = [];
  for (const segment of segments) {
    if (!/^\d+$/.test(segment)) return null;
    const value = Number(segment);
    if (!Number.isSafeInteger(value)) return null;
    path.push(value);
  }
  return path;
};

export const interiorAncestorsOf = (id: string): string[] => {
  const path = interiorPathOf(id);
  if (path === null) return [];
  const ancestors: string[] = [];
  for (let index = path.length - 1; index >= 0; index -= 1) ancestors.unshift(interiorPathIdOf(path.slice(0, index)));
  return ancestors;
};

export const interiorNodeBytesOf = (node: Omit<InteriorNode, "children">): number =>
  interiorByteLength(
    JSON.stringify({
      id: node.id,
      tag: node.tag,
      role: node.role,
      box: node.box,
      text: node.text,
      styles: node.styles,
      inline: node.inline,
      ...(node.naming === undefined ? {} : { naming: node.naming }),
    }),
  );

export type InteriorMeasurement = {
  readonly nodes: number;
  readonly depth: number;
  readonly bytes: number;
};

export const interiorMeasureOf = (root: InteriorNode): InteriorMeasurement => {
  let nodes = 0;
  let depth = 0;
  let bytes = 0;
  const walk = (node: InteriorNode, level: number): void => {
    nodes += 1;
    depth = Math.max(depth, level);
    bytes += interiorNodeBytesOf(node);
    for (const child of node.children) walk(child, level + 1);
  };
  walk(root, 1);
  return { nodes, depth, bytes };
};

export const interiorSnapshotBytesOf = (snapshot: InteriorSnapshot): number => interiorMeasureOf(snapshot.root).bytes;

export type InteriorClamp = {
  readonly snapshot: InteriorSnapshot;
  readonly truncation: readonly InteriorTruncation[];
};

export const interiorNamingClampOf = (naming: InteriorNaming | undefined): InteriorNaming | undefined => {
  if (typeof naming !== "object" || naming === null) return undefined;
  const record = naming as Record<string, unknown>;
  const next: Record<string, unknown> = {};
  for (const key of ["label", "text", "name"]) {
    const value = record[key];
    if (typeof value !== "string") continue;
    const clamped = interiorNamingTextOf(value);
    if (clamped !== "") next[key] = clamped;
  }
  if (typeof record.role === "string" && (INTERIOR_NAMING_ROLES as readonly string[]).includes(record.role)) {
    next.role = record.role;
  }
  if (typeof record.inputType === "string") {
    const inputType = record.inputType.slice(0, INTERIOR_NAMING_MAX_INPUT_TYPE);
    if (inputType !== "") next.inputType = inputType;
  }
  if (record.hidden === true) next.hidden = true;
  if (record.hasText === true) next.hasText = true;
  if (record.assistive === true) next.assistive = true;
  return Object.keys(next).length === 0 ? undefined : (next as InteriorNaming);
};

export const interiorClampSnapshot = (snapshot: InteriorSnapshot, limits?: Partial<InteriorLimits>): InteriorClamp => {
  const bounds = interiorLimitsOf(limits);
  const reasons = new Set<InteriorTruncation>();
  let nodes = 0;
  let bytes = 0;
  const walk = (node: InteriorNode, level: number): InteriorNode | null => {
    if (level > bounds.maxDepth) {
      reasons.add("depth");
      return null;
    }
    if (nodes >= bounds.maxNodes) {
      reasons.add("nodes");
      return null;
    }
    const naming = interiorNamingClampOf(node.naming);
    const clampedNode = {
      id: node.id,
      tag: node.tag,
      role: node.role,
      box: node.box,
      text: node.text.slice(0, bounds.textLimit),
      styles: node.styles,
      inline: node.inline,
      ...(naming === undefined ? {} : { naming }),
    };
    const measured = interiorNodeBytesOf(clampedNode);
    if (bytes + measured > bounds.maxBytes) {
      reasons.add("bytes");
      return null;
    }
    nodes += 1;
    bytes += measured;
    const children: InteriorNode[] = [];
    for (const child of node.children) {
      const kept = walk(child, level + 1);
      if (kept !== null) children.push(kept);
    }
    return { ...clampedNode, children };
  };
  const root = walk(snapshot.root, 1);
  const rootNaming = interiorNamingClampOf(snapshot.root.naming);
  return {
    snapshot: {
      root:
        root ??
        ({
          id: "0",
          tag: snapshot.root.tag,
          role: snapshot.root.role,
          box: snapshot.root.box,
          text: "",
          styles: {},
          inline: "",
          children: [],
          ...(rootNaming === undefined ? {} : { naming: rootNaming }),
        } as InteriorNode),
      digest: snapshot.digest,
      nodes,
      depth: interiorMeasureOf(root ?? snapshot.root).depth,
      bytes,
      truncated: reasons.size > 0,
      truncation: [...reasons],
      ...(snapshot.devicePixelRatio !== undefined ? { devicePixelRatio: snapshot.devicePixelRatio } : {}),
    },
    truncation: [...reasons],
  };
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const isString = (value: unknown): value is string => typeof value === "string";
const isFiniteNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const isCount = (value: unknown): value is number => isFiniteNumber(value) && Number.isSafeInteger(value) && value >= 0;

const validRequestId = (value: unknown): value is string =>
  isString(value) && value.length > 0 && value.length <= INTERIOR_MAX_REQUEST_ID;

const validCoordinate = (value: unknown): value is number =>
  isFiniteNumber(value) && Math.abs(value) <= INTERIOR_MAX_COORDINATE;

const LIMIT_KEYS = new Set(["maxDepth", "maxNodes", "maxBytes", "textLimit"]);

const validLimits = (value: unknown): boolean => {
  if (value === undefined) return true;
  if (!isRecord(value)) return false;
  return (
    Object.keys(value).every((key) => LIMIT_KEYS.has(key)) &&
    [...LIMIT_KEYS].every((key) => value[key] === undefined || isCount(value[key]))
  );
};

const COMMAND_KEYS = new Set([
  "channel",
  "version",
  "nonce",
  "type",
  "requestId",
  "limits",
  "x",
  "y",
  "nodeId",
  "digest",
  "ops",
  "html",
  "id",
  "format",
  "parentId",
  "index",
]);

const validNodeId = (value: unknown): value is string =>
  isString(value) && value.length <= INTERIOR_TEXT_MAX_ID && interiorPathOf(value) !== null;

const validCommand = (raw: Record<string, unknown>): boolean => {
  if (!Object.keys(raw).every((key) => COMMAND_KEYS.has(key))) return false;
  if (!validRequestId(raw.requestId)) return false;
  const idle =
    raw.limits === undefined &&
    raw.x === undefined &&
    raw.y === undefined &&
    raw.parentId === undefined &&
    raw.index === undefined;
  switch (raw.type) {
    case "artboard:snapshot":
      return (
        validLimits(raw.limits) &&
        raw.x === undefined &&
        raw.y === undefined &&
        raw.id === undefined &&
        raw.format === undefined &&
        raw.html === undefined
      );
    case "artboard:hit-test":
      return (
        validCoordinate(raw.x) &&
        validCoordinate(raw.y) &&
        raw.limits === undefined &&
        raw.id === undefined &&
        raw.format === undefined &&
        raw.html === undefined
      );
    case "artboard:patch":
      return (
        raw.limits === undefined &&
        raw.x === undefined &&
        raw.y === undefined &&
        raw.id === undefined &&
        raw.format === undefined &&
        raw.html === undefined &&
        interiorPatchFailureOf({ nodeId: raw.nodeId, digest: raw.digest, ops: raw.ops }) === null
      );
    case "artboard:content":
      return (
        raw.limits === undefined &&
        raw.x === undefined &&
        raw.y === undefined &&
        raw.id === undefined &&
        raw.format === undefined &&
        raw.ops === undefined &&
        raw.parentId === undefined &&
        raw.index === undefined &&
        validNodeId(raw.nodeId) &&
        interiorEditDigestIsValid(raw.digest) &&
        typeof raw.html === "string" &&
        interiorByteLength(raw.html) <= ARTBOARD_OP_CONTENT_MAX_BYTES
      );
    case "artboard:move":
      return (
        raw.limits === undefined &&
        raw.x === undefined &&
        raw.y === undefined &&
        raw.id === undefined &&
        raw.format === undefined &&
        raw.html === undefined &&
        raw.digest === undefined &&
        raw.ops === undefined &&
        interiorMoveFailureOf({ nodeId: raw.nodeId, parentId: raw.parentId, index: raw.index }) === null
      );
    case "artboard:edit-text:start":
      return (
        idle &&
        raw.format === undefined &&
        raw.html === undefined &&
        validNodeId(raw.id) &&
        (raw.x === undefined || typeof raw.x === "number") &&
        (raw.y === undefined || typeof raw.y === "number")
      );
    case "artboard:edit-text:stop":
      return idle && raw.format === undefined && raw.html === undefined && raw.id === undefined;
    case "artboard:format":
      return idle && raw.html === undefined && raw.id === undefined && interiorTextFormatIsValid(raw.format);
    default:
      return false;
  }
};

export function encodeInteriorCommand(
  command: InteriorCommand,
  nonce: BridgeNonce,
): InteriorEnvelope & InteriorMessage {
  return { channel: INTERIOR_CHANNEL, version: INTERIOR_VERSION, nonce, ...command };
}

export function parseInteriorMessage(
  raw: unknown,
  context: { nonce: BridgeNonce; source?: unknown; frame?: unknown; budget?: { take(): boolean } },
): InteriorValidation {
  if (!isRecord(raw)) return { ok: false, reason: "not-an-object" };
  if (context.budget !== undefined && !context.budget.take()) return { ok: false, reason: "budget" };
  if (context.frame !== undefined && context.source !== context.frame) return { ok: false, reason: "wrong-source" };
  if (raw.channel !== INTERIOR_CHANNEL) return { ok: false, reason: "wrong-channel" };
  if (raw.version !== INTERIOR_VERSION) return { ok: false, reason: "wrong-version" };
  if (raw.nonce !== context.nonce) return { ok: false, reason: "wrong-nonce" };
  if (!validCommand(raw)) return { ok: false, reason: "schema" };
  return { ok: true, message: raw as unknown as InteriorEnvelope & InteriorMessage };
}

const NODE_KEYS = new Set(["id", "tag", "role", "box", "text", "styles", "inline", "children", "naming"]);

const NAMING_KEYS = new Set(["label", "text", "role", "name", "hidden", "inputType", "hasText", "assistive"]);

const validNamingString = (value: unknown): boolean =>
  isString(value) &&
  value.length <= INTERIOR_NAMING_MAX_LENGTH &&
  interiorGraphemeCountOf(value) <= INTERIOR_NAMING_TEXT_LIMIT + 1;

const validNaming = (value: unknown): boolean => {
  if (!isRecord(value)) return false;
  if (!Object.keys(value).every((key) => NAMING_KEYS.has(key))) return false;
  for (const key of ["label", "text", "name"]) {
    if (value[key] !== undefined && !validNamingString(value[key])) return false;
  }
  if (
    value.role !== undefined &&
    (typeof value.role !== "string" || !(INTERIOR_NAMING_ROLES as readonly string[]).includes(value.role))
  ) {
    return false;
  }
  if (value.hidden !== undefined && typeof value.hidden !== "boolean") return false;
  if (value.hasText !== undefined && typeof value.hasText !== "boolean") return false;
  if (value.assistive !== undefined && typeof value.assistive !== "boolean") return false;
  if (
    value.inputType !== undefined &&
    (!isString(value.inputType) || value.inputType.length > INTERIOR_NAMING_MAX_INPUT_TYPE)
  ) {
    return false;
  }
  return true;
};

const validBox = (value: unknown): boolean =>
  isRecord(value) &&
  Object.keys(value).length === 4 &&
  ["x", "y", "width", "height"].every((key) => isFiniteNumber(value[key])) &&
  (value.width as number) >= 0 &&
  (value.height as number) >= 0;

const validStyles = (value: unknown): boolean =>
  isRecord(value) &&
  Object.keys(value).every((key) => key.length <= 64) &&
  Object.values(value).every((entry) => isString(entry) && entry.length <= INTERIOR_STYLE_VALUE_LIMIT);

const validNode = (value: unknown, level: number, budget: { nodes: number }): boolean => {
  if (!isRecord(value)) return false;
  if (!Object.keys(value).every((key) => NODE_KEYS.has(key))) return false;
  if (level > INTERIOR_MAX_DEPTH) return false;
  if (!isString(value.id) || interiorPathOf(value.id) === null) return false;
  if (!isString(value.tag) || value.tag.length === 0 || value.tag.length > 64) return false;
  if (!INTERIOR_ROLES.includes(value.role as InteriorRole)) return false;
  if (!validBox(value.box)) return false;
  if (!isString(value.text) || value.text.length > INTERIOR_TEXT_LIMIT) return false;
  if (!validStyles(value.styles)) return false;
  if (!isString(value.inline) || value.inline.length > 2048) return false;
  if (value.naming !== undefined && !validNaming(value.naming)) return false;
  if (!Array.isArray(value.children)) return false;
  budget.nodes += 1;
  if (budget.nodes > INTERIOR_MAX_NODES) return false;
  return value.children.every((child) => validNode(child, level + 1, budget));
};

const SNAPSHOT_KEYS = new Set([
  "root",
  "digest",
  "nodes",
  "depth",
  "bytes",
  "truncated",
  "truncation",
  "devicePixelRatio",
]);

export const interiorSnapshotIsValid = (value: unknown): boolean =>
  isRecord(value) &&
  Object.keys(value).every((key) => SNAPSHOT_KEYS.has(key)) &&
  (Object.keys(value).length === 7 || (Object.keys(value).length === 8 && value.devicePixelRatio !== undefined)) &&
  (value.devicePixelRatio === undefined || (isFiniteNumber(value.devicePixelRatio) && value.devicePixelRatio > 0)) &&
  interiorEditDigestIsValid(value.digest) &&
  ["nodes", "depth", "bytes"].every((key) => isCount(value[key]) && (value[key] as number) <= INTERIOR_MAX_BYTES) &&
  typeof value.truncated === "boolean" &&
  Array.isArray(value.truncation) &&
  value.truncation.every((reason) => reason === "depth" || reason === "nodes" || reason === "bytes") &&
  validNode(value.root, 1, { nodes: 0 });

export const interiorHitTestIsValid = (value: unknown): boolean =>
  isRecord(value) &&
  isString(value.id) &&
  interiorPathOf(value.id) !== null &&
  isString(value.tag) &&
  value.tag.length > 0 &&
  value.tag.length <= 64 &&
  validBox(value.box) &&
  Array.isArray(value.ancestors) &&
  value.ancestors.every((ancestor) => isString(ancestor) && interiorPathOf(ancestor) !== null) &&
  (value.ancestors as readonly string[]).length <= INTERIOR_MAX_DEPTH + 1;

const STATE_KEYS = new Set([
  "editing",
  "id",
  "tag",
  "block",
  "marks",
  "align",
  "list",
  "color",
  "href",
  "text",
  "html",
  "htmlOmitted",
  "range",
]);

const validTextRange = (value: unknown, length: number): value is InteriorTextRange =>
  isRecord(value) &&
  Object.keys(value).length === 2 &&
  isCount(value.start) &&
  isCount(value.end) &&
  value.start <= value.end &&
  value.end <= length;

const validTextBlock = (value: unknown): value is InteriorTextBlock =>
  (INTERIOR_TEXT_BLOCKS as readonly string[]).includes(value as string);

const validTextAlign = (value: unknown): value is InteriorTextAlign =>
  (INTERIOR_TEXT_ALIGNS as readonly string[]).includes(value as string);

const validTextList = (value: unknown): value is InteriorTextList =>
  (INTERIOR_TEXT_LISTS as readonly string[]).includes(value as string);

export const interiorTextStateIsValid = (value: unknown): boolean => {
  if (!isRecord(value)) return false;
  if (Object.keys(value).length !== STATE_KEYS.size) return false;
  if (!Object.keys(value).every((key) => STATE_KEYS.has(key))) return false;
  if (typeof value.editing !== "boolean") return false;
  if (!(value.id === null || validNodeId(value.id))) return false;
  if (!isString(value.tag) || value.tag.length === 0 || value.tag.length > INTERIOR_TEXT_MAX_TAG) return false;
  if (!(value.block === null || validTextBlock(value.block))) return false;
  if (!Array.isArray(value.marks) || value.marks.length > INTERIOR_TEXT_MARKS.length) return false;
  if (!value.marks.every((mark) => (INTERIOR_TEXT_MARKS as readonly unknown[]).includes(mark))) return false;
  if (new Set(value.marks).size !== value.marks.length) return false;
  if (!validTextAlign(value.align)) return false;
  if (!(value.list === null || validTextList(value.list))) return false;
  if (interiorTextColorOf(value.color) !== value.color) return false;
  if (interiorTextHrefOf(value.href) !== value.href) return false;
  if (!isString(value.text) || value.text.length > INTERIOR_TEXT_MAX_TEXT) return false;
  if (!isString(value.html) || value.html.length > INTERIOR_TEXT_MAX_HTML) return false;
  if (typeof value.htmlOmitted !== "boolean") return false;
  return validTextRange(value.range, value.text.length);
};

export const interiorReplyIsValid = (raw: unknown): boolean => {
  if (!isRecord(raw)) return false;
  if (!validRequestId(raw.requestId)) return false;
  switch (raw.type) {
    case "artboard:ready":
    case "artboard:escape":
      return true;
    case "artboard:snapshot:result":
      return interiorSnapshotIsValid(raw.snapshot);
    case "artboard:hit-test:result":
      return raw.hit === null || interiorHitTestIsValid(raw.hit);
    case "artboard:patch:result":
      return (
        interiorEditNodeIdIsValid(raw.nodeId) &&
        interiorEditDigestIsValid(raw.digest) &&
        typeof raw.changed === "boolean"
      );
    case "artboard:move:result":
      return (
        interiorEditNodeIdIsValid(raw.nodeId) &&
        interiorEditNodeIdIsValid(raw.parentId) &&
        interiorMoveIndexIsValid(raw.index) &&
        interiorEditDigestIsValid(raw.digest) &&
        typeof raw.changed === "boolean"
      );
    case "artboard:edit-text:state":
      return interiorTextStateIsValid(raw.state);
    case "artboard:set-text":
      return validNodeId(raw.id) && isString(raw.text) && raw.text.length <= INTERIOR_TEXT_MAX_TEXT;
    case "artboard:format:result":
      return (INTERIOR_TEXT_OUTCOMES as readonly unknown[]).includes(raw.outcome);
    case "artboard:error":
      return INTERIOR_FAILURES.includes(raw.reason as InteriorFailure);
    default:
      return false;
  }
};
