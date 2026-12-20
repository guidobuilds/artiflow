import { validateDocV2State } from "@artiflow/domain/doc-v2";
import { buildAnchorMap, validateAnchors, type DocV2Anchor } from "@artiflow/domain/doc-v2-operations";
import { isDocV2Anchor } from "@artiflow/domain/comment-anchors";
import {
  docV2DocAnchorOf,
  type DocV2CommentAnchor,
  type DocV2CommentReadReceipt,
  type DocV2Reaction,
} from "@artiflow/domain/doc-v2-comments";
import type { AppDb, AppTx } from "../../adapters/postgres/db/client.ts";
import {
  readDocV2CommentDraftRow,
  readDocV2CommentDraftRows,
  writeDocV2CommentDraftAnchors,
  type DocV2CommentDraftRow,
} from "../../adapters/postgres/comments-repo.ts";

type Query = AppDb | AppTx;

export const docV2DraftStateOf = (row: DocV2CommentDraftRow) => {
  if (row.formatVersion !== 2) return null;
  const validation = validateDocV2State(row.state, { tabId: row.tabId });
  return validation.ok ? validation.value : null;
};

export const addDocV2CommentAnchor = async (
  db: Query,
  artifactId: string,
  tabId: string,
  commentId: string,
  anchor: DocV2CommentAnchor,
  resolved = false,
): Promise<boolean> => {
  const row = await readDocV2CommentDraftRow(db, artifactId, tabId, true);
  if (row === null) return false;
  const state = docV2DraftStateOf(row);
  if (state === null) return false;
  const docAnchor = docV2DocAnchorOf({ id: commentId, tabId, anchor, resolved });
  const without = row.anchors.filter((candidate) => candidate.id !== commentId);
  let next: DocV2Anchor[];
  try {
    next = validateAnchors([...without, docAnchor], state, {
      tabId,
      reason: "anchor_unmappable",
      pointerBase: "/anchors",
    });
  } catch {
    return false;
  }
  await writeDocV2CommentDraftAnchors(db, artifactId, tabId, next, buildAnchorMap(next));
  return true;
};

export const retargetDocV2CommentAnchor = (stored: unknown, docAnchor: DocV2Anchor): DocV2CommentAnchor | null => {
  if (!isDocV2Anchor(stored)) return null;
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

export const removeDocV2CommentAnchor = async (db: Query, artifactId: string, commentId: string): Promise<void> => {
  const rows = await readDocV2CommentDraftRows(db, artifactId, true);
  for (const row of rows) {
    if (row.formatVersion !== 2) continue;
    if (!row.anchors.some((anchor) => anchor.id === commentId)) continue;
    const next = row.anchors.filter((anchor) => anchor.id !== commentId);
    await writeDocV2CommentDraftAnchors(db, artifactId, row.tabId, next, buildAnchorMap(next));
  }
};

export const setDocV2CommentAnchorResolved = async (
  db: Query,
  artifactId: string,
  commentId: string,
  resolved: boolean,
): Promise<void> => {
  const rows = await readDocV2CommentDraftRows(db, artifactId, true);
  for (const row of rows) {
    if (row.formatVersion !== 2) continue;
    if (!row.anchors.some((anchor) => anchor.id === commentId)) continue;
    const state = docV2DraftStateOf(row);
    if (state === null) continue;
    const next = row.anchors.map((anchor) => (anchor.id === commentId ? { ...anchor, resolved } : anchor));
    const validated = validateAnchors(next, state, {
      tabId: row.tabId,
      reason: "anchor_unmappable",
      pointerBase: "/anchors",
    });
    await writeDocV2CommentDraftAnchors(db, artifactId, row.tabId, validated, buildAnchorMap(validated));
    return;
  }
};

export const normalizeDocV2Reactions = (value: unknown): DocV2Reaction[] => {
  if (!Array.isArray(value)) return [];
  const valid: DocV2Reaction[] = [];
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

export const normalizeDocV2ReadReceipts = (value: unknown): DocV2CommentReadReceipt[] => {
  if (!Array.isArray(value)) return [];
  const receipts = new Map<string, DocV2CommentReadReceipt>();
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as { userId?: unknown; readAt?: unknown };
    if (typeof record.userId !== "string" || record.userId.length === 0) continue;
    if (typeof record.readAt !== "string" || record.readAt.length === 0) continue;
    receipts.set(record.userId, { userId: record.userId, readAt: record.readAt });
  }
  return [...receipts.values()].sort((left, right) => left.userId.localeCompare(right.userId));
};

export const normalizeDocV2Mentions = (value: unknown): string[] => {
  if (!Array.isArray(value)) return [];
  const ids = value.filter((entry): entry is string => typeof entry === "string" && entry.length > 0);
  return [...new Set(ids)].sort();
};
