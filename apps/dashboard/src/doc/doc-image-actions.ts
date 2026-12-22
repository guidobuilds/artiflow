import {
  DOC_FORMAT_VERSION,
  DOC_KIND,
  DOC_SCHEMA_VERSION,
  validateDocState,
  type DocBlockNode,
  type DocImageAlignment,
  type DocImageNode,
  type DocState,
  type DocTextAlignment,
} from "@artiflow/domain/doc";
import { classifyDocumentHref } from "@artiflow/domain/document-links";
import { createDocNodeMint, type BlockActionResult } from "./doc-actions.ts";

export const DOC_IMAGE_MIN_WIDTH = 32;
export const DOC_IMAGE_MAX_WIDTH = 8_192;
export const DOC_IMAGE_MAX_BYTES = 2_097_152;
export const DOC_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;

export type DocImageType = (typeof DOC_IMAGE_TYPES)[number];

type LooseNode = Record<string, unknown> & { type?: string; attrs?: Record<string, unknown>; content?: unknown[] };

export type DocImageInput = {
  sha256: string;
  alt?: string;
  caption?: string | null;
  width?: number | null;
  alignment?: DocImageAlignment | null;
  link?: string | null;
};

export type DocImagePatch = {
  alt?: string;
  caption?: string | null;
  width?: number | null;
  alignment?: DocImageAlignment | null;
  link?: string | null;
};

const HEX_SHA256 = /^[0-9a-f]{64}$/;
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

export function clampImageWidth(width: number): number {
  if (!Number.isFinite(width)) return DOC_IMAGE_MIN_WIDTH;
  return Math.min(DOC_IMAGE_MAX_WIDTH, Math.max(DOC_IMAGE_MIN_WIDTH, Math.round(width)));
}

export function safeImageLink(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (value === "" || value.length > 2048) return null;
  const classified = classifyDocumentHref(value);
  if (classified === null) return null;
  return classified.href;
}

export function safeImageSourceUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (value === "" || value.length > 4096) return null;
  if (/^data:image\/(?:png|jpeg|jpg|gif|webp);base64,[A-Za-z0-9+/=]+$/.test(value)) return value;
  if (/^data:/i.test(value)) return null;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (parsed.username !== "" || parsed.password !== "") return null;
  if (/\s/.test(value)) return null;
  return parsed.toString();
}

export function isAllowedImageType(value: unknown): value is DocImageType {
  return typeof value === "string" && (DOC_IMAGE_TYPES as readonly string[]).includes(value.toLowerCase());
}

export function findDocNode(state: DocState, nodeId: string): DocBlockNode | null {
  const visit = (node: unknown): DocBlockNode | null => {
    if (!record(node)) return null;
    if (record(node.attrs) && node.attrs.nodeId === nodeId && typeof node.type === "string")
      return node as DocBlockNode;
    if (!Array.isArray(node.content)) return null;
    for (const child of node.content) {
      const found = visit(child);
      if (found !== null) return found;
    }
    return null;
  };
  return visit(state.doc);
}

const isEmptyParagraph = (node: unknown): boolean =>
  record(node) && node.type === "paragraph" && (!Array.isArray(node.content) || node.content.length === 0);

const validatedResult = (content: unknown[]): BlockActionResult => {
  const validated = validateDocState({
    formatVersion: DOC_FORMAT_VERSION,
    kind: DOC_KIND,
    doc: { type: "doc", attrs: { schemaVersion: DOC_SCHEMA_VERSION }, content },
  });
  if (!validated.ok) return { ok: false, reason: validated.error.reason };
  return { ok: true, value: validated.value };
};

const normalizedInput = (
  input: DocImageInput,
): { ok: true; attrs: Omit<DocImageNode["attrs"], "nodeId"> } | { ok: false; reason: string } => {
  const sha256 = typeof input.sha256 === "string" ? input.sha256 : "";
  if (!HEX_SHA256.test(sha256)) return { ok: false, reason: "invalid_sha256" };
  const alt = typeof input.alt === "string" ? input.alt : "";
  const caption = typeof input.caption === "string" && input.caption !== "" ? input.caption : null;
  let link: string | undefined;
  if (input.link !== undefined && input.link !== null && input.link !== "") {
    const safe = safeImageLink(input.link);
    if (safe === null) return { ok: false, reason: "invalid_link" };
    link = safe;
  }
  const width = input.width === undefined || input.width === null ? null : clampImageWidth(Number(input.width));
  const alignment = input.alignment ?? null;
  if (alignment !== null && alignment !== "left" && alignment !== "center" && alignment !== "right")
    return { ok: false, reason: "invalid_alignment" };
  const attrs: Omit<DocImageNode["attrs"], "nodeId"> = {
    kind: "asset",
    sha256,
    alt,
    caption,
    width,
    alignment,
  };
  if (link !== undefined) attrs.link = link;
  return { ok: true, attrs };
};

export function insertImageBlockAfter(
  state: DocState,
  afterNodeId: string | null,
  input: DocImageInput,
  options: { replaceEmpty?: boolean } = {},
): BlockActionResult {
  const normalized = normalizedInput(input);
  if (!normalized.ok) return { ok: false, reason: normalized.reason };
  const mint = createDocNodeMint(state);
  const nodeId = mint();
  const node: DocImageNode = { type: "image", attrs: { nodeId, ...normalized.attrs } };
  const blocks = clone(state.doc.content) as unknown[];
  let insertAt = blocks.length;
  let replace = false;
  if (afterNodeId !== null) {
    const index = blocks.findIndex(
      (block) => record(block) && record(block.attrs) && block.attrs.nodeId === afterNodeId,
    );
    if (index === -1) insertAt = blocks.length;
    else if (options.replaceEmpty === true && isEmptyParagraph(blocks[index] as LooseNode)) {
      insertAt = index;
      replace = true;
    } else insertAt = index + 1;
  }
  if (replace) blocks.splice(insertAt, 1, node);
  else blocks.splice(insertAt, 0, node);
  const result = validatedResult(blocks);
  return result.ok ? { ...result, newNodeId: nodeId } : result;
}

type MutableNode = { type?: unknown; attrs?: unknown; content?: unknown };

const locateParent = (
  node: unknown,
  nodeId: string,
): { content: unknown[]; index: number; node: MutableNode } | null => {
  if (!record(node) || !Array.isArray(node.content)) return null;
  for (let index = 0; index < node.content.length; index += 1) {
    const child = node.content[index];
    if (!record(child)) continue;
    if (record(child.attrs) && child.attrs.nodeId === nodeId) return { content: node.content, index, node: child };
    const nested = locateParent(child, nodeId);
    if (nested !== null) return nested;
  }
  return null;
};

export function updateImageBlock(state: DocState, nodeId: string, patch: DocImagePatch): BlockActionResult {
  const copy: DocState = clone(state);
  const located = locateParent(copy.doc, nodeId);
  if (located === null) return { ok: false, reason: "selection_missing" };
  if (located.node.type !== "image") return { ok: false, reason: "unsupported_type" };
  const attrs = { ...(record(located.node.attrs) ? located.node.attrs : {}) };
  if (patch.alt !== undefined) attrs.alt = patch.alt;
  if (patch.caption !== undefined)
    attrs.caption = patch.caption === null || patch.caption === "" ? null : patch.caption;
  if (patch.width !== undefined) attrs.width = patch.width === null ? null : clampImageWidth(patch.width);
  if (patch.alignment !== undefined) attrs.alignment = patch.alignment;
  if (patch.link !== undefined) {
    if (patch.link === null || patch.link === "") delete attrs.link;
    else {
      const safe = safeImageLink(patch.link);
      if (safe === null) return { ok: false, reason: "invalid_link" };
      attrs.link = safe;
    }
  }
  located.node.attrs = attrs;
  const validated = validateDocState(copy);
  if (!validated.ok) return { ok: false, reason: validated.error.reason };
  return { ok: true, value: validated.value };
}

export function replaceImageBlockAsset(state: DocState, nodeId: string, sha256: string): BlockActionResult {
  if (!HEX_SHA256.test(sha256)) return { ok: false, reason: "invalid_sha256" };
  const copy: DocState = clone(state);
  const located = locateParent(copy.doc, nodeId);
  if (located === null) return { ok: false, reason: "selection_missing" };
  if (located.node.type !== "image") return { ok: false, reason: "unsupported_type" };
  located.node.attrs = { ...(record(located.node.attrs) ? located.node.attrs : {}), sha256 };
  const validated = validateDocState(copy);
  if (!validated.ok) return { ok: false, reason: validated.error.reason };
  return { ok: true, value: validated.value };
}

export function setTextAlignment(
  state: DocState,
  nodeIds: readonly string[],
  alignment: DocTextAlignment,
): BlockActionResult {
  if (alignment !== "left" && alignment !== "center" && alignment !== "right")
    return { ok: false, reason: "invalid_alignment" };
  if (nodeIds.length === 0) return { ok: false, reason: "selection_required" };
  const wanted = new Set(nodeIds);
  const copy: DocState = clone(state);
  let changed = 0;
  const visit = (node: unknown): void => {
    if (!record(node)) return;
    if (record(node.attrs)) {
      const nodeId = node.attrs.nodeId;
      if (typeof nodeId === "string" && wanted.has(nodeId) && (node.type === "paragraph" || node.type === "heading")) {
        if (alignment === "left") delete node.attrs.alignment;
        else node.attrs.alignment = alignment;
        changed += 1;
      }
    }
    if (Array.isArray(node.content)) {
      for (const child of node.content) visit(child);
    }
  };
  visit(copy.doc);
  if (changed === 0) return { ok: false, reason: "selection_missing" };
  const validated = validateDocState(copy);
  if (!validated.ok) return { ok: false, reason: validated.error.reason };
  return { ok: true, value: validated.value };
}

export const docImageAlignmentOf = (value: unknown): DocTextAlignment | null =>
  value === "center" || value === "right" || value === "left" ? value : null;

export const docImageNodeOf = (state: DocState, nodeId: string | null): DocImageNode | null => {
  if (nodeId === null) return null;
  const node = findDocNode(state, nodeId);
  return node !== null && node.type === "image" ? node : null;
};

export const docTopBlockIndex = (state: DocState, nodeId: string): number | null => {
  const index = state.doc.content.findIndex((node) => record(node.attrs) && node.attrs.nodeId === nodeId);
  return index === -1 ? null : index;
};
