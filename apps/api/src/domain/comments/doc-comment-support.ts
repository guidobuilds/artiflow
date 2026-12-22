import { validateDocState } from "@artiflow/domain/doc";
import { buildAnchorMap, validateAnchors, type DocAnchor } from "@artiflow/domain/doc-operations";
import { isDocAnchor } from "@artiflow/domain/comment-anchors";
import {
  docDocAnchorOf,
  type DocCommentAnchor,
  type DocCommentReadReceipt,
  type DocReaction,
} from "@artiflow/domain/doc-comments";
import type { AppDb, AppTx } from "../../adapters/postgres/db/client.ts";
import {
  readDocCommentDraftRow,
  readDocCommentDraftRows,
  writeDocCommentDraftAnchors,
  type DocCommentDraftRow,
} from "../../adapters/postgres/comments-repo.ts";

type Query = AppDb | AppTx;

export const docDraftStateOf = (row: DocCommentDraftRow) => {
  if (row.formatVersion !== 2) return null;
  const validation = validateDocState(row.state, { tabId: row.tabId });
  return validation.ok ? validation.value : null;
};

export const addDocCommentAnchor = async (
  db: Query,
  artifactId: string,
  tabId: string,
  commentId: string,
  anchor: DocCommentAnchor,
  resolved = false,
): Promise<boolean> => {
  const row = await readDocCommentDraftRow(db, artifactId, tabId, true);
  if (row === null) return false;
  const state = docDraftStateOf(row);
  if (state === null) return false;
  const docAnchor = docDocAnchorOf({ id: commentId, tabId, anchor, resolved });
  const without = row.anchors.filter((candidate) => candidate.id !== commentId);
  let next: DocAnchor[];
  try {
    next = validateAnchors([...without, docAnchor], state, {
      tabId,
      reason: "anchor_unmappable",
      pointerBase: "/anchors",
    });
  } catch {
    return false;
  }
  await writeDocCommentDraftAnchors(db, artifactId, tabId, next, buildAnchorMap(next));
  return true;
};

export const retargetDocCommentAnchor = (stored: unknown, docAnchor: DocAnchor): DocCommentAnchor | null => {
  if (!isDocAnchor(stored)) return null;
  const base = { ...stored, tabId: docAnchor.tabId, nodeId: docAnchor.target.nodeId };
  if (stored.targetKind === "text" && docAnchor.target.kind === "text") {
    return {
      ...base,
      targetKind: "text",
      start: docAnchor.target.start,
      end: docAnchor.target.end,
    };
  }
  return base;
};

export const removeDocCommentAnchor = async (db: Query, artifactId: string, commentId: string): Promise<void> => {
  const rows = await readDocCommentDraftRows(db, artifactId, true);
  for (const row of rows) {
    if (row.formatVersion !== 2) continue;
    if (!row.anchors.some((anchor) => anchor.id === commentId)) continue;
    const next = row.anchors.filter((anchor) => anchor.id !== commentId);
    await writeDocCommentDraftAnchors(db, artifactId, row.tabId, next, buildAnchorMap(next));
  }
};

export const setDocCommentAnchorResolved = async (
  db: Query,
  artifactId: string,
  commentId: string,
  resolved: boolean,
): Promise<void> => {
  const rows = await readDocCommentDraftRows(db, artifactId, true);
  for (const row of rows) {
    if (row.formatVersion !== 2) continue;
    if (!row.anchors.some((anchor) => anchor.id === commentId)) continue;
    const state = docDraftStateOf(row);
    if (state === null) continue;
    const next = row.anchors.map((anchor) => (anchor.id === commentId ? { ...anchor, resolved } : anchor));
    const validated = validateAnchors(next, state, {
      tabId: row.tabId,
      reason: "anchor_unmappable",
      pointerBase: "/anchors",
    });
    await writeDocCommentDraftAnchors(db, artifactId, row.tabId, validated, buildAnchorMap(validated));
    return;
  }
};

export const normalizeDocReactions = (value: unknown): DocReaction[] => {
  if (!Array.isArray(value)) return [];
  const valid: DocReaction[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as { emoji?: unknown; userId?: unknown; createdAt?: unknown };
    if (typeof record.emoji !== "string" || record.emoji.length === 0) continue;
    if (typeof record.userId !== "string" || record.userId.length === 0) continue;
    const key = `${record.userId}\u0000${record.emoji}`;
    if (seen.has(key)) continue;
    seen.add(key);
    valid.push({
      emoji: record.emoji,
      userId: record.userId,
      ...(typeof record.createdAt === "string" ? { createdAt: record.createdAt } : {}),
    });
  }
  return valid;
};

export const normalizeDocReadReceipts = (value: unknown): DocCommentReadReceipt[] => {
  if (!Array.isArray(value)) return [];
  const receipts = new Map<string, DocCommentReadReceipt>();
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as { userId?: unknown; readAt?: unknown };
    if (typeof record.userId !== "string" || record.userId.length === 0) continue;
    if (typeof record.readAt !== "string" || record.readAt.length === 0) continue;
    receipts.set(record.userId, { userId: record.userId, readAt: record.readAt });
  }
  return [...receipts.values()].sort((left, right) => left.userId.localeCompare(right.userId));
};

export const normalizeDocMentions = (value: unknown): string[] => {
  if (!Array.isArray(value)) return [];
  const ids = value.filter((entry): entry is string => typeof entry === "string" && entry.length > 0);
  return [...new Set(ids)].sort();
};
