import {
  artboardDigestOf,
  parseArtboardDocument,
  serializeArtboardLive,
  type ArtboardDigest,
  type ArtboardEdit,
  type ArtboardElement,
} from "./artboard-markup.ts";
import {
  artboardOpsFailureOf,
  byteLength,
  CONTENT_ATTRIBUTE_NAME,
  CONTENT_MAX_ATTRIBUTES,
  CONTENT_URL_ATTRIBUTE_NAMES,
  FORBIDDEN_CONTENT_TAGS,
  FORBIDDEN_STYLE,
  GUARDED_PARENTS,
  isSafeContentUrl,
  LOCKED_TAGS,
  rejection,
  type ArtboardOp,
  type ArtboardOpFailure,
  type ArtboardOpRejection,
  type ArtboardOpsWrite,
} from "./artboard-edits.ts";
import type { InteriorPatchOp } from "../html/interior-edit.ts";
import { interiorInsertMarkupOf, interiorInsertWraps, type InteriorInsertKind } from "../bridge/interior-insert.ts";
import { INTERIOR_MAX_DEPTH, interiorPathOf } from "../html/interior-protocol.ts";

export * from "./artboard-edits.ts";

const outerEnd = (element: ArtboardElement, length: number): number =>
  element.selfClosing ? element.openEnd : (element.closeEnd ?? length);

const innerStart = (element: ArtboardElement): number => element.openEnd;

const innerEnd = (element: ArtboardElement, length: number): number =>
  element.selfClosing ? element.openEnd : (element.closeStart ?? length);

const splice = (source: string, start: number, end: number, text: string): string =>
  `${source.slice(0, start)}${text}${source.slice(end)}`;

export const escapeArtboardText = (text: string): string =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const styleDeclarationsOf = (ops: readonly InteriorPatchOp[]): Record<string, string | null> => {
  const declarations: Record<string, string | null> = {};
  for (const op of ops) if (op.kind === "inline-style") declarations[op.name] = op.value;
  return declarations;
};

const textOf = (ops: readonly InteriorPatchOp[]): string | null => {
  for (const op of ops) if (op.kind === "text") return op.value;
  return null;
};

const applyPatch = (
  source: string,
  op: Extract<ArtboardOp, { kind: "patch" }>,
  index: number,
  digest: ArtboardDigest,
): { source: string; rejection: ArtboardOpRejection | null } => {
  const document = parseArtboardDocument(source);
  const element = document.byPath.get(op.nodeId) ?? null;
  if (element === null) return { source, rejection: rejection(index, "patch", op.nodeId, "missing-node") };
  const declarations = styleDeclarationsOf(op.ops);
  const text = textOf(op.ops);
  let next = source;
  if (Object.keys(declarations).length > 0) {
    const edits: ArtboardEdit[] = [{ kind: "style", path: op.nodeId, declarations }];
    const written = serializeArtboardLive(next, edits, { digest });
    if (written.rejected.length > 0)
      return { source, rejection: rejection(index, "patch", op.nodeId, "invalid-value") };
    next = written.html;
  }
  if (text !== null) {
    const current = parseArtboardDocument(next).byPath.get(op.nodeId) ?? null;
    if (current === null) return { source, rejection: rejection(index, "patch", op.nodeId, "missing-node") };
    next = splice(next, innerStart(current), innerEnd(current, next.length), escapeArtboardText(text));
  }
  return { source: next, rejection: null };
};

type ContentRefusal = "forbidden-markup" | "invalid-html" | null;

const contentElementRefusalOf = (element: ArtboardElement): ContentRefusal => {
  if (FORBIDDEN_CONTENT_TAGS.has(element.tag)) return "forbidden-markup";
  if (element.attributes.length > CONTENT_MAX_ATTRIBUTES) return "invalid-html";
  for (const attribute of element.attributes) {
    if (!CONTENT_ATTRIBUTE_NAME.test(attribute.rawName)) return "forbidden-markup";
    if (attribute.name.startsWith("on")) return "forbidden-markup";
    if (CONTENT_URL_ATTRIBUTE_NAMES.has(attribute.name) && !isSafeContentUrl(attribute.value))
      return "forbidden-markup";
    if (attribute.name === "style" && FORBIDDEN_STYLE.test(attribute.value)) return "forbidden-markup";
  }
  if (!element.selfClosing && element.closeStart === null) return "invalid-html";
  for (const child of element.children) {
    if (child.kind === "markup") return "invalid-html";
    if (child.kind === "element") {
      const refusal = contentElementRefusalOf(child);
      if (refusal !== null) return refusal;
    }
  }
  return null;
};

const contentRefusalOf = (html: string): ContentRefusal => {
  if (html.trim() === "") return null;
  const document = parseArtboardDocument(html);
  for (const item of document.items) {
    if (item.kind === "markup") return "invalid-html";
    if (item.kind === "element") {
      const refusal = contentElementRefusalOf(item);
      if (refusal !== null) return refusal;
    }
  }
  return null;
};

const applyContent = (
  source: string,
  op: Extract<ArtboardOp, { kind: "content" }>,
  index: number,
): { source: string; rejection: ArtboardOpRejection | null } => {
  const document = parseArtboardDocument(source);
  const element = document.byPath.get(op.nodeId) ?? null;
  if (element === null) return { source, rejection: rejection(index, "content", op.nodeId, "missing-node") };
  if (element.selfClosing) return { source, rejection: rejection(index, "content", op.nodeId, "invalid-value") };
  const refusal = contentRefusalOf(op.html);
  if (refusal !== null) return { source, rejection: rejection(index, "content", op.nodeId, refusal) };
  const next = splice(source, innerStart(element), innerEnd(element, source.length), op.html);
  return { source: next, rejection: null };
};

const applyTag = (
  source: string,
  op: Extract<ArtboardOp, { kind: "tag" }>,
  index: number,
): { source: string; rejection: ArtboardOpRejection | null } => {
  const document = parseArtboardDocument(source);
  const element = document.byPath.get(op.nodeId) ?? null;
  if (element === null) return { source, rejection: rejection(index, "tag", op.nodeId, "missing-node") };
  if (element.selfClosing || element.closeStart === null)
    return { source, rejection: rejection(index, "tag", op.nodeId, "invalid-value") };
  const tag = op.tag.toLowerCase();
  if (tag === element.tag) return { source, rejection: null };
  const closing = splice(source, element.closeStart + 2, element.closeStart + 2 + element.rawName.length, tag);
  const opening = splice(closing, element.openStart + 1, element.openStart + 1 + element.rawName.length, tag);
  return { source: opening, rejection: null };
};

const splitPieceMarkup = (kind: InteriorInsertKind): { readonly open: string; readonly close: string } => {
  const markup = interiorInsertMarkupOf(kind);
  const openEnd = markup.indexOf(">") + 1;
  const closeStart = markup.lastIndexOf("</");
  return { open: markup.slice(0, openEnd), close: markup.slice(closeStart) };
};

const applyInsert = (
  source: string,
  op: Extract<ArtboardOp, { kind: "insert" }>,
  index: number,
): { source: string; rejection: ArtboardOpRejection | null } => {
  const document = parseArtboardDocument(source);
  const anchor = document.byPath.get(op.anchorId) ?? null;
  if (anchor === null) return { source, rejection: rejection(index, "insert", op.anchorId, "missing-node") };
  if (interiorInsertWraps(op.piece)) {
    const { open, close } = splitPieceMarkup(op.piece);
    const inner = source.slice(anchor.openStart, outerEnd(anchor, source.length));
    const next = splice(source, anchor.openStart, outerEnd(anchor, source.length), `${open}${inner}${close}`);
    return { source: next, rejection: null };
  }
  const markup = interiorInsertMarkupOf(op.piece);
  if (op.position === "into") {
    if (anchor.selfClosing) return { source, rejection: rejection(index, "insert", op.anchorId, "invalid-value") };
    const at = innerEnd(anchor, source.length);
    return { source: splice(source, at, at, markup), rejection: null };
  }
  const at = op.position === "before" ? anchor.openStart : outerEnd(anchor, source.length);
  return { source: splice(source, at, at, markup), rejection: null };
};

const structuralGuard = (element: ArtboardElement): ArtboardOpFailure | null => {
  if (LOCKED_TAGS.has(element.tag)) return "guarded";
  const path = interiorPathOf(element.path);
  if (path === null || path.length <= 1) return "guarded";
  return null;
};

const applyDuplicate = (
  source: string,
  op: Extract<ArtboardOp, { kind: "duplicate" }>,
  index: number,
): { source: string; rejection: ArtboardOpRejection | null } => {
  const document = parseArtboardDocument(source);
  const element = document.byPath.get(op.nodeId) ?? null;
  if (element === null) return { source, rejection: rejection(index, "duplicate", op.nodeId, "missing-node") };
  const guard = structuralGuard(element);
  if (guard !== null) return { source, rejection: rejection(index, "duplicate", op.nodeId, guard) };
  const end = outerEnd(element, source.length);
  const markup = source.slice(element.openStart, end);
  return { source: splice(source, end, end, markup), rejection: null };
};

const applyRemove = (
  source: string,
  op: Extract<ArtboardOp, { kind: "remove" }>,
  index: number,
): { source: string; rejection: ArtboardOpRejection | null } => {
  const document = parseArtboardDocument(source);
  const element = document.byPath.get(op.nodeId) ?? null;
  if (element === null) return { source, rejection: rejection(index, "remove", op.nodeId, "missing-node") };
  const guard = structuralGuard(element);
  if (guard !== null) return { source, rejection: rejection(index, "remove", op.nodeId, guard) };
  const next = splice(source, element.openStart, outerEnd(element, source.length), "");
  if (next.trim() === "") return { source, rejection: rejection(index, "remove", op.nodeId, "invalid-value") };
  return { source: next, rejection: null };
};

const depthOf = (path: string): number => (interiorPathOf(path) ?? []).length;

const subtreeDepthOf = (element: ArtboardElement): number => {
  let deepest = 0;
  const walk = (item: ArtboardElement, depth: number): void => {
    deepest = Math.max(deepest, depth);
    for (const child of item.children) if (child.kind === "element") walk(child, depth + 1);
  };
  walk(element, 0);
  return deepest;
};

const insideOf = (parentPath: string, childPath: string): boolean =>
  childPath === parentPath || childPath.startsWith(`${parentPath}/`);

const applyMove = (
  source: string,
  op: Extract<ArtboardOp, { kind: "move" }>,
  index: number,
): { source: string; rejection: ArtboardOpRejection | null } => {
  const document = parseArtboardDocument(source);
  const element = document.byPath.get(op.nodeId) ?? null;
  const parent = document.byPath.get(op.parentId) ?? null;
  if (element === null) return { source, rejection: rejection(index, "move", op.nodeId, "missing-node") };
  if (parent === null) return { source, rejection: rejection(index, "move", op.nodeId, "missing-node") };
  if (element === parent || insideOf(element.path, parent.path))
    return { source, rejection: rejection(index, "move", op.nodeId, "cycle") };
  if (GUARDED_PARENTS.has(parent.tag)) return { source, rejection: rejection(index, "move", op.nodeId, "guarded") };
  if (parent.selfClosing) return { source, rejection: rejection(index, "move", op.nodeId, "invalid-value") };
  if (depthOf(parent.path) + 1 + subtreeDepthOf(element) > INTERIOR_MAX_DEPTH)
    return { source, rejection: rejection(index, "move", op.nodeId, "too-deep") };
  const rest = parent.children.filter(
    (child): child is ArtboardElement => child.kind === "element" && child.path !== element.path,
  ).length;
  if (op.index > rest) return { source, rejection: rejection(index, "move", op.nodeId, "invalid-index") };
  const markup = source.slice(element.openStart, outerEnd(element, source.length));
  const without = splice(source, element.openStart, outerEnd(element, source.length), "");
  const reparsed = parseArtboardDocument(without);
  const target = reparsed.byPath.get(op.parentId) ?? null;
  if (target === null) return { source, rejection: rejection(index, "move", op.nodeId, "missing-node") };
  const children = target.children.filter((child): child is ArtboardElement => child.kind === "element");
  const reference = children[op.index] ?? null;
  const at = reference === null ? innerEnd(target, without.length) : reference.openStart;
  return { source: splice(without, at, at, markup), rejection: null };
};

type StepResult = { source: string; rejection: ArtboardOpRejection | null };

const applyOne = (source: string, op: ArtboardOp, index: number, digest: ArtboardDigest): StepResult => {
  switch (op.kind) {
    case "patch":
      return applyPatch(source, op, index, digest);
    case "content":
      return applyContent(source, op, index);
    case "tag":
      return applyTag(source, op, index);
    case "insert":
      return applyInsert(source, op, index);
    case "duplicate":
      return applyDuplicate(source, op, index);
    case "remove":
      return applyRemove(source, op, index);
    case "move":
      return applyMove(source, op, index);
    default:
      return { source, rejection: rejection(index, "unknown", null, "unknown-op") };
  }
};

export function applyArtboardOps(
  source: string,
  ops: readonly ArtboardOp[],
  options: { readonly maxBytes?: number; readonly digest?: ArtboardDigest } = {},
): ArtboardOpsWrite {
  const digest = options.digest ?? artboardDigestOf;
  const structural = artboardOpsFailureOf(ops);
  const originalDigest = digest(source);
  const original: ArtboardOpsWrite = {
    html: source,
    bytes: byteLength(source),
    digest: originalDigest,
    applied: 0,
    rejection: structural,
  };
  if (structural !== null) return original;
  let current = source;
  let applied = 0;
  for (let index = 0; index < ops.length; index += 1) {
    const step = applyOne(current, ops[index] as ArtboardOp, index, digest);
    if (step.rejection !== null) return { ...original, rejection: step.rejection };
    if (step.source === current) continue;
    current = step.source;
    applied += 1;
  }
  const bytes = byteLength(current);
  const limit = options.maxBytes;
  if (limit !== undefined && bytes > limit)
    return { ...original, rejection: rejection(0, "result", null, "too-large") };
  return { html: current, bytes, digest: digest(current), applied, rejection: null };
}
