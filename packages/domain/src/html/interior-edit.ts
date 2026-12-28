import { INTERIOR_EDIT_MAX_OPS } from "@artiflow/contracts/scene-vocabulary";

export { INTERIOR_EDIT_MAX_OPS };

const encoder = new TextEncoder();

const byteLength = (text: string): number => encoder.encode(text).length;

export const INTERIOR_EDIT_MAX_STYLE_VALUE_BYTES = 120;
export const INTERIOR_EDIT_MAX_TEXT_BYTES = 2000;
export const INTERIOR_EDIT_MAX_PATCH_BYTES = 8192;

export const INTERIOR_EDIT_STYLE_PROPERTIES = [
  "width",
  "height",
  "min-width",
  "max-width",
  "min-height",
  "max-height",
  "flex-direction",
  "flex-wrap",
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
  "color",
  "border-radius",
  "font-size",
  "font-weight",
  "text-align",
  "opacity",
] as const;

export type InteriorEditStyleProperty = (typeof INTERIOR_EDIT_STYLE_PROPERTIES)[number];

export type InteriorPatchOp =
  | { readonly kind: "inline-style"; readonly name: string; readonly value: string | null }
  | { readonly kind: "text"; readonly value: string };

export type InteriorPatchRequest = {
  readonly nodeId: string;
  readonly digest: string;
  readonly ops: readonly InteriorPatchOp[];
};

export type InteriorPatchFailure =
  | "invalid-node"
  | "invalid-digest"
  | "empty-ops"
  | "too-many-ops"
  | "unknown-op"
  | "unknown-property"
  | "invalid-value"
  | "too-long";

const STYLE_PROPERTIES = new Set<string>(INTERIOR_EDIT_STYLE_PROPERTIES);

export const INTERIOR_EDIT_FORBIDDEN_VALUE_SOURCE =
  "[;{}<>\\\\]|url\\s*\\(|expression\\s*\\(|javascript:|@import|behavior\\s*:|\\/\\*";

export const INTERIOR_EDIT_DIGEST_SOURCE = "^[0-9a-f]{16}$";

export const INTERIOR_EDIT_PATH_SOURCE = "^0(\\/\\d+)+$";

const FORBIDDEN_VALUE = new RegExp(INTERIOR_EDIT_FORBIDDEN_VALUE_SOURCE, "i");

const DIGEST = new RegExp(INTERIOR_EDIT_DIGEST_SOURCE);

const PATH = new RegExp(INTERIOR_EDIT_PATH_SOURCE);

export const interiorEditNodeIdIsValid = (value: unknown): value is string =>
  value === "0" || (typeof value === "string" && PATH.test(value));

export const interiorEditDigestIsValid = (value: unknown): value is string =>
  typeof value === "string" && DIGEST.test(value);

export const interiorStyleValueIsAllowed = (name: unknown, value: unknown): boolean =>
  typeof name === "string" &&
  STYLE_PROPERTIES.has(name) &&
  typeof value === "string" &&
  value.trim() !== "" &&
  !FORBIDDEN_VALUE.test(value) &&
  byteLength(value) <= INTERIOR_EDIT_MAX_STYLE_VALUE_BYTES;

export const interiorTextValueIsAllowed = (value: unknown): boolean =>
  typeof value === "string" && byteLength(value) <= INTERIOR_EDIT_MAX_TEXT_BYTES && !value.includes("\u0000");

const opsBytesOf = (ops: readonly InteriorPatchOp[]): number => byteLength(JSON.stringify(ops));

export const interiorPatchFailureOf = (patch: unknown): InteriorPatchFailure | null => {
  if (typeof patch !== "object" || patch === null) return "invalid-node";
  const record = patch as Record<string, unknown>;
  if (!interiorEditNodeIdIsValid(record.nodeId)) return "invalid-node";
  if (!interiorEditDigestIsValid(record.digest)) return "invalid-digest";
  if (!Array.isArray(record.ops)) return "unknown-op";
  if (record.ops.length === 0) return "empty-ops";
  if (record.ops.length > INTERIOR_EDIT_MAX_OPS) return "too-many-ops";
  for (const op of record.ops) {
    if (typeof op !== "object" || op === null) return "unknown-op";
    const entry = op as Record<string, unknown>;
    if (entry.kind === "text") {
      if (Object.keys(entry).length !== 2) return "unknown-op";
      if (!interiorTextValueIsAllowed(entry.value)) return "too-long";
      continue;
    }
    if (entry.kind !== "inline-style") return "unknown-op";
    if (Object.keys(entry).length !== 3) return "unknown-op";
    if (typeof entry.name !== "string" || !STYLE_PROPERTIES.has(entry.name)) return "unknown-property";
    if (entry.value === null) continue;
    if (typeof entry.value !== "string") return "invalid-value";
    if (!interiorStyleValueIsAllowed(entry.name, entry.value)) return "invalid-value";
  }
  if (opsBytesOf(record.ops as readonly InteriorPatchOp[]) > INTERIOR_EDIT_MAX_PATCH_BYTES) return "too-long";
  return null;
};

export const interiorDigestOf = (text: string): string => {
  let first = 0x811c9dc5;
  let second = 0x01000193;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    first = Math.imul(first ^ code, 0x01000193) >>> 0;
    second = Math.imul(second ^ code, 0x00000101) >>> 0;
    second = (second + code) >>> 0;
  }
  const hex = (value: number): string => (value >>> 0).toString(16).padStart(8, "0");
  return `${hex(first)}${hex(second)}`;
};

export const interiorStyleDeclarationsOf = (raw: string): string[] => {
  const parts: string[] = [];
  let current = "";
  let quote: string | null = null;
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

const DECLARATION_HEAD = /^\s*([-\w]+)\s*:\s*/;

export const interiorInlineStyleOf = (raw: string, ops: readonly InteriorPatchOp[]): string => {
  const pending = new Map<string, string | null>();
  for (const op of ops) {
    if (op.kind !== "inline-style") continue;
    pending.set(op.name.trim().toLowerCase(), op.value);
  }
  if (pending.size === 0) return raw;
  if (raw.trim() === "") {
    return [...pending.entries()]
      .filter(([, value]) => value !== null)
      .map(([name, value]) => `${name}: ${String(value).trim()}`)
      .join("; ");
  }
  const parts: (string | null)[] = interiorStyleDeclarationsOf(raw);
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index];
    if (part === null || part === undefined) continue;
    const match = DECLARATION_HEAD.exec(part);
    const name = match?.[1]?.toLowerCase();
    if (match === null || name === undefined || !pending.has(name)) continue;
    const value = pending.get(name) ?? null;
    pending.delete(name);
    if (value === null) {
      parts[index] = null;
      continue;
    }
    const trimmed = value.trim();
    const written = part.slice(match[0].length);
    const current = written.trimEnd();
    if (trimmed === current) continue;
    parts[index] = `${match[0]}${trimmed}${written.slice(current.length)}`;
  }
  const added = [...pending.entries()]
    .filter(([, value]) => value !== null)
    .map(([name, value]) => `${name}: ${String(value).trim()}`);
  if (added.length > 0) {
    const trailing = parts.length > 1 && parts[parts.length - 1]?.trim() === "";
    const anchor = trailing ? parts.length - 1 : parts.length;
    parts.splice(anchor, 0, ...added.map((entry) => ` ${entry}`));
  }
  return parts.filter((part): part is string => part !== null).join(";");
};

export const interiorPatchedStylesOf = (
  raw: string,
  ops: readonly InteriorPatchOp[],
): Readonly<Record<string, string | null>> => {
  const declarations: Record<string, string | null> = {};
  for (const op of ops) {
    if (op.kind !== "inline-style") continue;
    declarations[op.name.trim().toLowerCase()] = op.value;
  }
  return declarations;
};
