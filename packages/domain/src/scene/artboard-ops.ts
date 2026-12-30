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
  type ArtboardRestore,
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

const ILL_FORMED_TEXT = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

const entityBefore = (text: string, index: number): number | null => {
  const amp = text.lastIndexOf("&", index - 1);
  if (amp === -1 || index - amp > 12) return null;
  const body = text.slice(amp + 1, index);
  if (/\s/.test(body)) return null;
  const semi = text.indexOf(";", index);
  if (semi === -1 || semi - amp > 12) return null;
  return /^(?:#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*)$/.test(text.slice(amp + 1, semi)) ? semi + 1 : null;
};

const safeGapOffset = (source: string, gapStart: number, gapEnd: number, desired: number): number => {
  let offset = Math.min(Math.max(desired, 0), gapEnd - gapStart);
  if (offset === gapEnd - gapStart) return offset;
  const gap = source.slice(gapStart, gapEnd);
  let comment = gap.indexOf("<!--");
  while (comment !== -1) {
    const close = gap.indexOf("-->", comment + 4);
    const end = close === -1 ? gap.length : close + 3;
    if (offset > comment && offset < end) {
      offset = end;
      break;
    }
    comment = gap.indexOf("<!--", end);
  }
  if (offset < gap.length) offset = entityBefore(gap, offset) ?? offset;
  return Math.min(offset, gap.length);
};

type RestorePoint = {
  readonly at: number;
  readonly offset: number;
  readonly parent: ArtboardElement;
  readonly index: number;
  readonly children: readonly ArtboardElement[];
};

const restorePointIn = (source: string, location: ArtboardRestore): RestorePoint | null => {
  const document = parseArtboardDocument(source);
  const parent = document.byPath.get(location.parentId) ?? null;
  if (parent === null || parent.selfClosing) return null;
  const children = parent.children.filter((child): child is ArtboardElement => child.kind === "element");
  if (location.index > children.length) return null;
  const previous = children[location.index - 1] ?? null;
  const next = children[location.index] ?? null;
  const gapStart = previous === null ? parent.openEnd : outerEnd(previous, source.length);
  const gapEnd = next === null ? innerEnd(parent, source.length) : next.openStart;
  if (gapStart > gapEnd) return null;
  const offset = safeGapOffset(source, gapStart, gapEnd, location.offset);
  return { at: gapStart + offset, offset, parent, index: location.index, children };
};

const elementIsComplete = (element: ArtboardElement): boolean => {
  if (!element.selfClosing && element.closeStart === null) return false;
  for (const child of element.children) {
    if (child.kind === "element" && !elementIsComplete(child)) return false;
  }
  return true;
};

const restoredElementOf = (html: string): ArtboardElement | null => {
  if (html === "" || ILL_FORMED_TEXT.test(html)) return null;
  const document = parseArtboardDocument(html);
  if (document.items.length !== 1) return null;
  const root = document.items[0];
  if (root === undefined || root.kind !== "element") return null;
  if (root.openStart !== 0 || outerEnd(root, html.length) !== html.length) return null;
  return elementIsComplete(root) ? root : null;
};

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

const elementLocationOf = (source: string, element: ArtboardElement): ArtboardRestore | null => {
  const slash = element.path.lastIndexOf("/");
  if (slash === -1) return null;
  const parentId = element.path.slice(0, slash);
  const parent = parseArtboardDocument(source).byPath.get(parentId) ?? null;
  if (parent === null) return null;
  const index = Number(element.path.slice(slash + 1));
  const siblings = parent.children.filter((child): child is ArtboardElement => child.kind === "element");
  const previous = siblings[index - 1] ?? null;
  const gapStart = previous === null ? parent.openEnd : outerEnd(previous, source.length);
  return {
    parentId,
    index,
    offset: Math.max(0, element.openStart - gapStart),
    html: source.slice(element.openStart, outerEnd(element, source.length)),
  };
};

export const artboardElementLocationOf = (source: string, nodeId: string): ArtboardRestore | null => {
  const element = parseArtboardDocument(source).byPath.get(nodeId) ?? null;
  return element === null ? null : elementLocationOf(source, element);
};

export const artboardRemovedElementOf = (
  source: string,
  op: Extract<ArtboardOp, { kind: "remove" }>,
): ArtboardRestore | null => {
  const element = parseArtboardDocument(source).byPath.get(op.nodeId) ?? null;
  return element === null ? null : elementLocationOf(source, element);
};

export const artboardElementLocationAfter = (
  source: string,
  nodeId: string,
  op: ArtboardOp,
): ArtboardRestore | null => {
  const document = parseArtboardDocument(source);
  const target = document.byPath.get(nodeId) ?? null;
  if (target === null) return null;
  const written = applyArtboardOps(source, [op]);
  if (written.rejection !== null) return elementLocationOf(source, target);
  if (op.kind === "patch" || op.kind === "content" || op.kind === "tag") {
    if (op.kind === "patch") {
      const hasText = op.ops.some((entry) => entry.kind === "text");
      if (hasText && nodeId.startsWith(`${op.nodeId}/`)) return null;
    }
    if (op.kind === "content" && op.nodeId !== nodeId && nodeId.startsWith(`${op.nodeId}/`)) return null;
    const found = parseArtboardDocument(written.html).byPath.get(nodeId) ?? null;
    return found === null ? null : elementLocationOf(written.html, found);
  }
  let at = target.openStart;
  if (op.kind === "insert") {
    const anchor = document.byPath.get(op.anchorId) ?? null;
    if (anchor === null) return null;
    const markup = interiorInsertMarkupOf(op.piece);
    if (interiorInsertWraps(op.piece)) {
      const { open, close } = splitPieceMarkup(op.piece);
      const start = anchor.openStart;
      const end = outerEnd(anchor, source.length);
      if (at >= end) at += open.length + close.length;
      else if (at >= start) at += open.length;
    } else {
      const insertAt =
        op.position === "into"
          ? innerEnd(anchor, source.length)
          : op.position === "before"
            ? anchor.openStart
            : outerEnd(anchor, source.length);
      if (insertAt <= at) at += markup.length;
    }
  } else if (op.kind === "duplicate") {
    const element = document.byPath.get(op.nodeId) ?? null;
    if (element === null) return null;
    const end = outerEnd(element, source.length);
    if (end <= at) at += end - element.openStart;
  } else if (op.kind === "restore") {
    const point = restorePointIn(source, op);
    if (point === null) return null;
    if (point.at <= at) at += op.html.length;
  } else if (op.kind === "remove") {
    const element = document.byPath.get(op.nodeId) ?? null;
    if (element === null) return null;
    const start = element.openStart;
    const end = outerEnd(element, source.length);
    if (start <= at && at < end) return null;
    if (end <= at) at -= end - start;
  } else if (op.kind === "move") {
    const element = document.byPath.get(op.nodeId) ?? null;
    if (element === null) return null;
    const start = element.openStart;
    const end = outerEnd(element, source.length);
    const markup = source.slice(start, end);
    const without = splice(source, start, end, "");
    const reparsed = parseArtboardDocument(without);
    const parent = reparsed.byPath.get(op.parentId) ?? null;
    if (parent === null) return null;
    const children = parent.children.filter((child): child is ArtboardElement => child.kind === "element");
    const reference = children[op.index] ?? null;
    const targetAt = reference === null ? innerEnd(parent, without.length) : reference.openStart;
    if (start <= at && at < end) at = targetAt + (at - start);
    else {
      if (end <= at) at -= end - start;
      if (targetAt <= at) at += markup.length;
    }
  }
  const found = parseArtboardDocument(written.html).elements.find((element) => element.openStart === at) ?? null;
  return found === null ? null : elementLocationOf(written.html, found);
};

const locationAtPoint = (source: string, at: number, html: string): ArtboardRestore | null => {
  const document = parseArtboardDocument(source);
  let parent: ArtboardElement | null = null;
  for (const element of document.elements) {
    if (element.selfClosing) continue;
    const end = innerEnd(element, source.length);
    if (at < element.openEnd || at > end) continue;
    if (parent === null || element.openStart >= parent.openStart) parent = element;
  }
  if (parent === null) return null;
  const children = parent.children.filter((child): child is ArtboardElement => child.kind === "element");
  const holder = children.find((child) => child.openStart < at && at < outerEnd(child, source.length));
  if (holder !== undefined) return null;
  let index = 0;
  let previous: ArtboardElement | null = null;
  for (const child of children) {
    if (outerEnd(child, source.length) <= at) {
      index += 1;
      previous = child;
    }
  }
  const next = children[index] ?? null;
  const gapStart = previous === null ? parent.openEnd : outerEnd(previous, source.length);
  const gapEnd = next === null ? innerEnd(parent, source.length) : next.openStart;
  if (at < gapStart || at > gapEnd) return null;
  return { parentId: parent.path, index, offset: at - gapStart, html };
};

const restoreAfter = (source: string, location: ArtboardRestore, op: ArtboardOp): ArtboardRestore | null => {
  const point = restorePointIn(source, location);
  if (point === null) return null;
  if (op.kind === "patch" || op.kind === "content" || op.kind === "tag") {
    if (op.kind === "patch") {
      const hasText = op.ops.some((entry) => entry.kind === "text");
      if (hasText && (op.nodeId === location.parentId || location.parentId.startsWith(`${op.nodeId}/`))) return null;
    }
    if (op.kind === "content" && (op.nodeId === location.parentId || location.parentId.startsWith(`${op.nodeId}/`)))
      return null;
    return { ...location };
  }
  const written = applyArtboardOps(source, [op]);
  if (written.rejection !== null) return { ...location };
  const document = parseArtboardDocument(source);
  let at = point.at;
  if (op.kind === "insert") {
    const anchor = document.byPath.get(op.anchorId) ?? null;
    if (anchor === null) return { ...location };
    const markup = interiorInsertMarkupOf(op.piece);
    if (interiorInsertWraps(op.piece)) {
      const { open, close } = splitPieceMarkup(op.piece);
      const start = anchor.openStart;
      const end = outerEnd(anchor, source.length);
      if (at >= end) at += open.length + close.length;
      else if (at > start) at += open.length;
    } else {
      const insertAt =
        op.position === "into"
          ? innerEnd(anchor, source.length)
          : op.position === "before"
            ? anchor.openStart
            : outerEnd(anchor, source.length);
      if (insertAt <= at) at += markup.length;
    }
  } else if (op.kind === "duplicate") {
    const element = document.byPath.get(op.nodeId) ?? null;
    if (element === null) return { ...location };
    const end = outerEnd(element, source.length);
    if (end <= at) at += end - element.openStart;
  } else if (op.kind === "restore") {
    const target = restorePointIn(source, op);
    if (target === null) return { ...location };
    if (target.at <= at) at += op.html.length;
  } else if (op.kind === "remove") {
    const element = document.byPath.get(op.nodeId) ?? null;
    if (element === null) return { ...location };
    const start = element.openStart;
    const end = outerEnd(element, source.length);
    if (start < at && at < end) return null;
    if (end <= at) at -= end - start;
  } else if (op.kind === "move") {
    const element = document.byPath.get(op.nodeId) ?? null;
    if (element === null) return { ...location };
    const start = element.openStart;
    const end = outerEnd(element, source.length);
    const markup = source.slice(start, end);
    const without = splice(source, start, end, "");
    const reparsed = parseArtboardDocument(without);
    const target = reparsed.byPath.get(op.parentId) ?? null;
    if (target === null) return { ...location };
    const children = target.children.filter((child): child is ArtboardElement => child.kind === "element");
    const reference = children[op.index] ?? null;
    const targetAt = reference === null ? innerEnd(target, without.length) : reference.openStart;
    if (start < at && at < end) {
      at = targetAt + (at - start);
    } else {
      if (end <= at) at -= end - start;
      if (targetAt <= at) at += markup.length;
    }
  }
  return locationAtPoint(written.html, at, location.html);
};

export const artboardRestoreLocationAfter = (
  source: string,
  location: ArtboardRestore,
  op: ArtboardOp,
): ArtboardRestore | null => restoreAfter(source, location, op);

const applyRestore = (
  source: string,
  op: Extract<ArtboardOp, { kind: "restore" }>,
  index: number,
): { source: string; rejection: ArtboardOpRejection | null } => {
  const document = parseArtboardDocument(source);
  const parent = document.byPath.get(op.parentId) ?? null;
  if (parent === null) return { source, rejection: rejection(index, "restore", op.parentId, "missing-node") };
  if (GUARDED_PARENTS.has(parent.tag))
    return { source, rejection: rejection(index, "restore", op.parentId, "guarded") };
  if (parent.selfClosing) return { source, rejection: rejection(index, "restore", op.parentId, "invalid-value") };
  const children = parent.children.filter((child): child is ArtboardElement => child.kind === "element");
  if (op.index > children.length)
    return { source, rejection: rejection(index, "restore", op.parentId, "invalid-index") };
  const restored = restoredElementOf(op.html);
  if (restored === null) return { source, rejection: rejection(index, "restore", op.parentId, "invalid-html") };
  if (depthOf(parent.path) + 1 + subtreeDepthOf(restored) > INTERIOR_MAX_DEPTH)
    return { source, rejection: rejection(index, "restore", op.parentId, "too-deep") };
  const point = restorePointIn(source, op);
  if (point === null) return { source, rejection: rejection(index, "restore", op.parentId, "invalid-index") };
  const next = splice(source, point.at, point.at, op.html);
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
    case "restore":
      return applyRestore(source, op, index);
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
