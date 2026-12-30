import { ARTBOARD_OP_CONTENT_MAX_BYTES, ARTBOARD_OP_MAX_OPS } from "@artiflow/contracts/scene-vocabulary";
import { interiorEditNodeIdIsValid, interiorPatchFailureOf, type InteriorPatchOp } from "../html/interior-edit.ts";
import {
  interiorInsertKindIsValid,
  interiorInsertPositionIsValid,
  type InteriorInsertKind,
  type InteriorInsertPosition,
} from "../bridge/interior-insert.ts";
import { INTERIOR_GUARDED_PARENT_TAGS, interiorMoveIndexIsValid } from "../html/interior-move.ts";
import { INTERIOR_TEXT_EDITABLE_TAGS } from "../html/interior-text.ts";

export { ARTBOARD_OP_CONTENT_MAX_BYTES, ARTBOARD_OP_MAX_OPS };

export const ARTBOARD_CONTENT_FORBIDDEN_TAGS: readonly string[] = [
  "applet",
  "base",
  "embed",
  "form",
  "frame",
  "frameset",
  "iframe",
  "input",
  "link",
  "math",
  "meta",
  "noscript",
  "object",
  "option",
  "optgroup",
  "script",
  "select",
  "style",
  "svg",
  "template",
  "textarea",
];

export const CONTENT_ATTRIBUTE_NAME = /^[A-Za-z_:][-\w:.]*$/;

export const CONTENT_MAX_ATTRIBUTES = 32;

export const CONTENT_URL_ATTRIBUTES: readonly string[] = [
  "href",
  "src",
  "srcset",
  "action",
  "formaction",
  "poster",
  "cite",
  "background",
];

export const isSafeContentUrl = (value: string): boolean => {
  const trimmed = value.trim();
  if (
    trimmed === "" ||
    trimmed.startsWith("#") ||
    trimmed.startsWith("/") ||
    trimmed.startsWith("./") ||
    trimmed.startsWith("../")
  )
    return true;
  if (/^https?:/i.test(trimmed) || /^mailto:/i.test(trimmed) || /^tel:/i.test(trimmed)) return true;
  return !/^[a-z][a-z0-9+.-]*:/i.test(trimmed);
};

export const FORBIDDEN_CONTENT_TAGS: ReadonlySet<string> = new Set(ARTBOARD_CONTENT_FORBIDDEN_TAGS);
export const CONTENT_URL_ATTRIBUTE_NAMES: ReadonlySet<string> = new Set(CONTENT_URL_ATTRIBUTES);
export const EDITABLE_TAGS: ReadonlySet<string> = new Set<string>(INTERIOR_TEXT_EDITABLE_TAGS);
export const GUARDED_PARENTS: ReadonlySet<string> = new Set<string>(INTERIOR_GUARDED_PARENT_TAGS);
export const LOCKED_TAGS: ReadonlySet<string> = new Set(["html", "head", "body"]);

export type ArtboardRestore = {
  readonly parentId: string;
  readonly index: number;
  readonly offset: number;
  readonly html: string;
};

export type ArtboardOp =
  | { readonly kind: "patch"; readonly nodeId: string; readonly ops: readonly InteriorPatchOp[] }
  | { readonly kind: "content"; readonly nodeId: string; readonly html: string }
  | { readonly kind: "tag"; readonly nodeId: string; readonly tag: string }
  | {
      readonly kind: "insert";
      readonly anchorId: string;
      readonly position: InteriorInsertPosition;
      readonly piece: InteriorInsertKind;
    }
  | { readonly kind: "duplicate"; readonly nodeId: string }
  | { readonly kind: "remove"; readonly nodeId: string }
  | { readonly kind: "move"; readonly nodeId: string; readonly parentId: string; readonly index: number }
  | ({ readonly kind: "restore" } & ArtboardRestore);

export const ARTBOARD_OP_FAILURES = [
  "unknown-op",
  "invalid-node",
  "invalid-value",
  "missing-node",
  "forbidden-markup",
  "invalid-html",
  "structural-order",
  "guarded",
  "invalid-index",
  "cycle",
  "too-deep",
  "too-large",
] as const;

export type ArtboardOpFailure = (typeof ARTBOARD_OP_FAILURES)[number];

export type ArtboardOpRejection = {
  readonly index: number;
  readonly kind: string;
  readonly nodeId: string | null;
  readonly reason: ArtboardOpFailure;
};

export type ArtboardOpsWrite = {
  readonly html: string;
  readonly bytes: number;
  readonly digest: string;
  readonly applied: number;
  readonly rejection: ArtboardOpRejection | null;
};

const encoder = new TextEncoder();

export const byteLength = (text: string): number => encoder.encode(text).length;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const rejection = (
  index: number,
  kind: string,
  nodeId: string | null,
  reason: ArtboardOpFailure,
): ArtboardOpRejection => ({
  index,
  kind,
  nodeId,
  reason,
});

export const FORBIDDEN_URL = /^\s*(javascript|vbscript|data):/i;

export const FORBIDDEN_STYLE = /url\s*\(|expression\s*\(|@import|behavior\s*:/i;

export const artboardOpFailureOf = (op: unknown, index: number): ArtboardOpRejection | null => {
  if (!isRecord(op)) return rejection(index, "unknown", null, "unknown-op");
  if (typeof op.kind !== "string") return rejection(index, "unknown", null, "unknown-op");
  switch (op.kind) {
    case "patch": {
      if (!interiorEditNodeIdIsValid(op.nodeId)) return rejection(index, "patch", null, "invalid-node");
      const failure = interiorPatchFailureOf({ nodeId: op.nodeId, digest: "0000000000000000", ops: op.ops });
      if (failure === "invalid-node") return rejection(index, "patch", op.nodeId, "invalid-node");
      if (failure !== null) return rejection(index, "patch", op.nodeId, "invalid-value");
      return null;
    }
    case "content": {
      if (!interiorEditNodeIdIsValid(op.nodeId)) return rejection(index, "content", null, "invalid-node");
      if (typeof op.html !== "string") return rejection(index, "content", op.nodeId, "invalid-value");
      if (byteLength(op.html) > ARTBOARD_OP_CONTENT_MAX_BYTES)
        return rejection(index, "content", op.nodeId, "too-large");
      return null;
    }
    case "tag": {
      if (!interiorEditNodeIdIsValid(op.nodeId)) return rejection(index, "tag", null, "invalid-node");
      if (typeof op.tag !== "string" || !EDITABLE_TAGS.has(op.tag.toLowerCase()))
        return rejection(index, "tag", op.nodeId, "invalid-value");
      return null;
    }
    case "insert": {
      if (!interiorEditNodeIdIsValid(op.anchorId)) return rejection(index, "insert", null, "invalid-node");
      if (!interiorInsertKindIsValid(op.piece)) return rejection(index, "insert", op.anchorId, "invalid-value");
      if (!interiorInsertPositionIsValid(op.position)) return rejection(index, "insert", op.anchorId, "invalid-value");
      return null;
    }
    case "duplicate":
    case "remove": {
      if (!interiorEditNodeIdIsValid(op.nodeId)) return rejection(index, op.kind, null, "invalid-node");
      return null;
    }
    case "move": {
      if (!interiorEditNodeIdIsValid(op.nodeId)) return rejection(index, "move", null, "invalid-node");
      if (!interiorEditNodeIdIsValid(op.parentId)) return rejection(index, "move", op.nodeId, "invalid-node");
      if (!interiorMoveIndexIsValid(op.index)) return rejection(index, "move", op.nodeId, "invalid-index");
      return null;
    }
    case "restore": {
      if (!interiorEditNodeIdIsValid(op.parentId)) return rejection(index, "restore", null, "invalid-node");
      if (!interiorMoveIndexIsValid(op.index)) return rejection(index, "restore", op.parentId, "invalid-index");
      if (typeof op.offset !== "number" || !Number.isSafeInteger(op.offset) || op.offset < 0)
        return rejection(index, "restore", op.parentId, "invalid-value");
      if (typeof op.html !== "string" || op.html === "")
        return rejection(index, "restore", op.parentId, "invalid-value");
      return null;
    }
    default:
      return rejection(index, op.kind, null, "unknown-op");
  }
};

export const ARTBOARD_STRUCTURAL_OPS: readonly string[] = ["insert", "duplicate", "remove", "move", "restore"];

export const artboardOpsFailureOf = (ops: unknown): ArtboardOpRejection | null => {
  if (!Array.isArray(ops) || ops.length === 0) return rejection(0, "unknown", null, "unknown-op");
  if (ops.length > ARTBOARD_OP_MAX_OPS) return rejection(0, "unknown", null, "too-large");
  let structural = false;
  for (let index = 0; index < ops.length; index += 1) {
    const failure = artboardOpFailureOf(ops[index], index);
    if (failure !== null) return failure;
    const kind = (ops[index] as { kind: string }).kind;
    const isStructural = ARTBOARD_STRUCTURAL_OPS.includes(kind);
    if (structural) return rejection(index, kind, null, "structural-order");
    if (isStructural) structural = true;
  }
  return null;
};
