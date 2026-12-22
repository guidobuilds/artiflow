import { createHash } from "node:crypto";

import { canonicalDocBytes, validateDocState, type DocBlockNode, type DocState } from "@artiflow/domain/doc";
import type { VersionedDocumentContent } from "@artiflow/domain/doc-readers";

import { docProvenanceRootsOf, type DocProvenance } from "../documents/doc-provenance.ts";
import { projectDocShareable } from "../generation/doc.ts";
import type { GenerationReservation } from "../generation/model.ts";
import { isRecord } from "./link.ts";

const normalizeDocForPublic = (doc: unknown, reservations: readonly GenerationReservation[]): DocState | null => {
  const validated = validateDocState({ formatVersion: 2, kind: "doc", doc });
  if (!validated.ok) return null;
  const projected = projectDocShareable({ state: validated.value, reservations });
  if (!projected.ok) return null;
  const stripped = stripPendingDoc(projected.value.doc);
  const checked = validateDocState({ formatVersion: 2, kind: "doc", doc: stripped });
  return checked.ok ? checked.value : null;
};

export const textOfNode = (node: unknown): string => {
  if (!isRecord(node)) return "";
  if (typeof node.text === "string") return node.text;
  if (!Array.isArray(node.content)) return "";
  return node.content.map(textOfNode).join("");
};

const stripPendingDoc = (doc: { content?: readonly DocBlockNode[] }): Record<string, unknown> => {
  const walk = (node: Record<string, unknown>): Record<string, unknown> => {
    const copy: Record<string, unknown> = { ...node };
    if (Array.isArray(node.content)) {
      const next: unknown[] = [];
      for (const child of node.content) {
        if (isRecord(child) && typeof child.type === "string" && child.type !== "doc") {
          if (textOfNode(child).trimStart().startsWith("[!pending]")) continue;
          next.push(walk(child));
        } else next.push(child);
      }
      copy.content = next;
    }
    return copy;
  };
  return walk({ ...doc, type: "doc", attrs: { schemaVersion: 1 } });
};

export const publicDocumentOf = (
  content: DocState,
  reservations: readonly GenerationReservation[],
): DocState | null => {
  const projected = normalizeDocForPublic(content.doc, reservations);
  return projected === null ? null : projected;
};

export type PublicGenerationPublishedContent = {
  identities: ReadonlyMap<string, DocBlockNode>;
};

export type PublicGenerationProjectionContext = {
  reservations: readonly GenerationReservation[];
  shareable: unknown;
  provenance?: DocProvenance;
  published?: PublicGenerationPublishedContent | null;
};

const collectBlockNodeIds = (node: unknown, into: Set<string>): void => {
  if (!isRecord(node)) return;
  const attrs = isRecord(node.attrs) ? node.attrs : null;
  if (attrs !== null && typeof attrs.nodeId === "string") into.add(attrs.nodeId);
  if (Array.isArray(node.content)) for (const child of node.content) collectBlockNodeIds(child, into);
};

export const topLevelNodeIdOf = (node: unknown): string | null => {
  if (!isRecord(node) || !isRecord(node.attrs) || typeof node.attrs.nodeId !== "string") return null;
  return node.attrs.nodeId;
};

const projectPublicGenerationDoc = (draft: DocState, context: PublicGenerationProjectionContext): DocState | null => {
  const shareable = context.shareable;
  if (!isRecord(shareable) || shareable.formatVersion !== 2 || !isRecord(shareable.doc)) return null;
  const manifest = validateDocState({ formatVersion: 2, kind: "doc", doc: shareable.doc });
  if (!manifest.ok) return null;
  const authorized = new Set<string>();
  collectBlockNodeIds(manifest.value.doc, authorized);
  const blocked = new Set<string>();
  for (const reservation of context.reservations) {
    if (reservation.state === "completed") authorized.add(reservation.id);
    else blocked.add(reservation.id);
  }
  const published = context.published?.identities ?? null;
  const content: DocBlockNode[] = [];
  for (const node of draft.doc.content) {
    const nodeId = topLevelNodeIdOf(node);
    if (nodeId === null) return null;
    const roots = docProvenanceRootsOf(context.provenance, nodeId);
    if (!blocked.has(nodeId) && roots.every((root) => authorized.has(root) && !blocked.has(root))) {
      content.push(node);
      continue;
    }
    const publishedNode = published?.get(nodeId);
    if (publishedNode !== undefined) content.push(publishedNode);
  }
  const stripped = stripPendingDoc({ content });
  const checked = validateDocState({ formatVersion: 2, kind: "doc", doc: stripped });
  return checked.ok ? checked.value : null;
};

export const publicGenerationDocumentOf = (
  content: DocState,
  context: PublicGenerationProjectionContext,
): DocState | null => projectPublicGenerationDoc(content, context);

export const publicContentBytesOf = (content: DocState): Uint8Array => canonicalDocBytes(content);

export const publicContentDigestOf = (content: VersionedDocumentContent): { sha256: string; sizeBytes: number } => {
  const bytes = publicContentBytesOf(content);
  return { sha256: createHash("sha256").update(bytes).digest("hex"), sizeBytes: bytes.length };
};
