import {
  DOC_V2_FORMAT_VERSION,
  DOC_V2_KIND,
  DOC_V2_SCHEMA_VERSION,
  validateDocV2State,
  type DocV2BlockNode,
  type DocV2ImageAlignment,
  type DocV2ImageNode,
  type DocV2State,
  type DocV2TextAlignment,
} from "@artiflow/domain/doc-v2";
import { classifyDocumentHref } from "@artiflow/domain/document-links";
import { createDocV2NodeMint, type BlockActionResult } from "./doc-v2-actions.ts";

export const DOC_V2_IMAGE_MIN_WIDTH = 32;
export const DOC_V2_IMAGE_MAX_WIDTH = 8_192;
export const DOC_V2_IMAGE_MAX_BYTES = 2_097_152;
export const DOC_V2_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;

export type DocV2ImageType = (typeof DOC_V2_IMAGE_TYPES)[number];

type LooseNode = Record<string, unknown> & { type?: string; attrs?: Record<string, unknown>; content?: unknown[] };

export type DocV2ImageInput = {
  sha256: string;
  alt?: string;
  caption?: string | null;
  width?: number | null;
  alignment?: DocV2ImageAlignment | null;
  link?: string | null;
};

export type DocV2ImagePatch = {
  alt?: string;
  caption?: string | null;
  width?: number | null;
  alignment?: DocV2ImageAlignment | null;
  link?: string | null;
};

const HEX_SHA256 = /^[0-9a-f]{64}$/;
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

export function clampImageWidth(width: number): number {
  if (!Number.isFinite(width)) return DOC_V2_IMAGE_MIN_WIDTH;
  return Math.min(DOC_V2_IMAGE_MAX_WIDTH, Math.max(DOC_V2_IMAGE_MIN_WIDTH, Math.round(width)));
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

export function isAllowedImageType(value: unknown): value is DocV2ImageType {
  return typeof value === "string" && (DOC_V2_IMAGE_TYPES as readonly string[]).includes(value.toLowerCase());
}

export function findDocV2Node(state: DocV2State, nodeId: string): DocV2BlockNode | null {
  const visit = (node: unknown): DocV2BlockNode | null => {
    if (!record(node)) return null;
    if (record(node.attrs) && node.attrs.nodeId === nodeId && typeof node.type === "string")
      // SAFETY: findDocV2Node only returns nodes reached from a validated DocV2State document.
      return node as unknown as DocV2BlockNode;
    if (!Array.isArray(node.content)) return null;
    for (const child of node.content) {
      const found = visit(child);
      if (found !== null) return found;
    }
    return null;
  };
  return visit(state.doc);
}

const topById = (state: DocV2State, nodeId: string): { index: number; node: LooseNode } | null => {
  // SAFETY: DocV2 block nodes are plain JSON objects with optional attrs and content.
  const blocks = state.doc.content as unknown as LooseNode[];
  for (let index = 0; index < blocks.length; index += 1) {
    const node = blocks[index];
    if (node !== undefined && record(node.attrs) && node.attrs.nodeId === nodeId) return { index, node };
  }
  return null;
};

const isEmptyParagraph = (node: LooseNode | undefined): boolean =>
  node !== undefined &&
  node.type === "paragraph" &&
  (node.content?.length ?? 0) === 0 &&
  (!Array.isArray(node.content) || node.content.length === 0);

const validatedResult = (content: unknown[]): BlockActionResult => {
  const validated = validateDocV2State({
    formatVersion: DOC_V2_FORMAT_VERSION,
    kind: DOC_V2_KIND,
    doc: { type: "doc", attrs: { schemaVersion: DOC_V2_SCHEMA_VERSION }, content },
  });
  if (!validated.ok) return { ok: false, reason: validated.error.reason };
  return { ok: true, value: validated.value };
};

const normalizedInput = (
  input: DocV2ImageInput,
):
  | {
      ok: true;
      attrs: Omit<DocV2ImageNode["attrs"], "nodeId">;
    }
  | { ok: false; reason: string } => {
  const sha256 = typeof input.sha256 === "string" ? input.sha256 : "";
  if (!HEX_SHA256.test(sha256)) return { ok: false, reason: "invalid_sha256" };
  const alt = typeof input.alt === "string" ? input.alt : "";
  const caption = typeof input.caption === "string" && input.caption !== "" ? input.caption : null;
  const rawLink = input.link;
  let link: string | undefined;
  if (rawLink !== undefined && rawLink !== null && rawLink !== "") {
    const safe = safeImageLink(rawLink);
    if (safe === null) return { ok: false, reason: "invalid_link" };
    link = safe;
  }
  const width = input.width === undefined || input.width === null ? null : clampImageWidth(Number(input.width));
  const alignment = input.alignment ?? null;
  if (alignment !== null && alignment !== "left" && alignment !== "center" && alignment !== "right")
    return { ok: false, reason: "invalid_alignment" };
  const attrs: Omit<DocV2ImageNode["attrs"], "nodeId"> = {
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
  state: DocV2State,
  afterNodeId: string | null,
  input: DocV2ImageInput,
  options: { replaceEmpty?: boolean } = {},
): BlockActionResult {
  const normalized = normalizedInput(input);
  if (!normalized.ok) return { ok: false, reason: normalized.reason };
  const mint = createDocV2NodeMint(state);
  const nodeId = mint();
  const node: DocV2ImageNode = { type: "image", attrs: { nodeId, ...normalized.attrs } };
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

const locateParent = (
  node: LooseNode,
  nodeId: string,
): { content: unknown[]; index: number; node: LooseNode } | null => {
  if (!Array.isArray(node.content)) return null;
  for (let index = 0; index < node.content.length; index += 1) {
    const child = node.content[index];
    if (!record(child)) continue;
    if (record(child.attrs) && child.attrs.nodeId === nodeId)
      return { content: node.content, index, node: child as LooseNode };
    const nested = locateParent(child as LooseNode, nodeId);
    if (nested !== null) return nested;
  }
  return null;
};

export function updateImageBlock(state: DocV2State, nodeId: string, patch: DocV2ImagePatch): BlockActionResult {
  // SAFETY: clone(state) keeps the validated document shape and is edited then revalidated.
  const copy = clone(state) as unknown as LooseNode;
  const located = locateParent(copy.doc as LooseNode, nodeId);
  if (located === null) return { ok: false, reason: "selection_missing" };
  if (located.node.type !== "image") return { ok: false, reason: "unsupported_type" };
  const attrs = { ...located.node.attrs };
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
  const validated = validateDocV2State(copy);
  if (!validated.ok) return { ok: false, reason: validated.error.reason };
  return { ok: true, value: validated.value };
}

export function replaceImageBlockAsset(state: DocV2State, nodeId: string, sha256: string): BlockActionResult {
  if (!HEX_SHA256.test(sha256)) return { ok: false, reason: "invalid_sha256" };
  // SAFETY: clone(state) keeps the validated document shape and is edited then revalidated.
  const copy = clone(state) as unknown as LooseNode;
  const located = locateParent(copy.doc as LooseNode, nodeId);
  if (located === null) return { ok: false, reason: "selection_missing" };
  if (located.node.type !== "image") return { ok: false, reason: "unsupported_type" };
  located.node.attrs = { ...located.node.attrs, sha256 };
  const validated = validateDocV2State(copy);
  if (!validated.ok) return { ok: false, reason: validated.error.reason };
  return { ok: true, value: validated.value };
}

export function setTextAlignment(
  state: DocV2State,
  nodeIds: readonly string[],
  alignment: DocV2TextAlignment,
): BlockActionResult {
  if (alignment !== "left" && alignment !== "center" && alignment !== "right")
    return { ok: false, reason: "invalid_alignment" };
  if (nodeIds.length === 0) return { ok: false, reason: "selection_required" };
  const wanted = new Set(nodeIds);
  // SAFETY: clone(state) keeps the validated document shape and is edited then revalidated.
  const copy = clone(state) as unknown as LooseNode;
  let changed = 0;
  const visit = (node: LooseNode): void => {
    if (record(node.attrs)) {
      const nodeId = node.attrs.nodeId;
      if (typeof nodeId === "string" && wanted.has(nodeId) && (node.type === "paragraph" || node.type === "heading")) {
        if (alignment === "left") delete node.attrs.alignment;
        else node.attrs.alignment = alignment;
        changed += 1;
      }
    }
    if (Array.isArray(node.content)) {
      for (const child of node.content) if (record(child)) visit(child as LooseNode);
    }
  };
  // SAFETY: DocV2 document nodes are plain JSON objects with optional attrs and content arrays.
  visit(copy.doc as LooseNode);
  if (changed === 0) return { ok: false, reason: "selection_missing" };
  const validated = validateDocV2State(copy);
  if (!validated.ok) return { ok: false, reason: validated.error.reason };
  return { ok: true, value: validated.value };
}

export const docV2ImageAlignmentOf = (value: unknown): DocV2TextAlignment | null =>
  value === "center" || value === "right" || value === "left" ? value : null;

export const docV2ImageNodeOf = (state: DocV2State, nodeId: string | null): DocV2ImageNode | null => {
  if (nodeId === null) return null;
  const node = findDocV2Node(state, nodeId);
  return node !== null && node.type === "image" ? node : null;
};

export const docV2TopBlockIndex = (state: DocV2State, nodeId: string): number | null =>
  topById(state, nodeId)?.index ?? null;
