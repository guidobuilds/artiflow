import { randomBytes } from "node:crypto";

import { blockMarkdown } from "./document-block-resolve.ts";
import {
  contentHash,
  documentBlocks,
  type BlockKind,
  type DocumentBlock,
  type DocumentOperation,
} from "./document-operations.ts";

export type IndexedBlockKind = BlockKind | typeof PENDING_KIND;

export type StableBlock = {
  id: string;
  kind: IndexedBlockKind;
  ordinal: number;
  line: number;
  endLine: number;
  hash: string;
  content: string;
  intent?: string;
};

export type BlockReconciliation = {
  blocks: StableBlock[];
  minted: string[];
  deleted: string[];
};

export type BlockHints = {
  keepAtLine: ReadonlyMap<string, number>;
  removed: ReadonlySet<string>;
};

export const PENDING_KIND = "pending";
export const PENDING_MARKER = "> [!pending]";

const NEAR_LINE_DISTANCE = 2;
const MINIMUM_SIMILARITY = 0.5;
const MINTED_PREFIX = "b_";

export function blockHash(content: string): string {
  return contentHash(content);
}

const normalize = (content: string): string => content.replace(/\s+/g, " ").trim();

function similarity(left: string, right: string): number {
  const first = normalize(left);
  const second = normalize(right);
  const longest = Math.max(first.length, second.length);
  if (longest === 0) return 0;
  const shortest = Math.min(first.length, second.length);
  let common = 0;
  while (common < shortest && first[common] === second[common]) common += 1;
  return common / longest;
}

const mint = (taken: ReadonlySet<string>): string => {
  let candidate = `${MINTED_PREFIX}${randomBytes(4).toString("hex")}`;
  while (taken.has(candidate)) candidate = `${MINTED_PREFIX}${randomBytes(4).toString("hex")}`;
  return candidate;
};

const QUOTE_LINE = /^\s*>\s?/;

export type ReservationRequest =
  { op: "complete"; reservationId: string; markdown: string } | { op: "withdraw"; reservationId: string };

export type ReservationUnavailableReason = "not_in_plan" | "already_delivered" | "withdrawn";

export type ReservationUnavailable = { reservationId: string; reason: ReservationUnavailableReason };

export type ReservationRefusalReason =
  | "empty_requests"
  | "invalid_request"
  | "duplicate_reservation"
  | "empty_content"
  | "reusable_content"
  | "reservation_unavailable";

export type ReservationsRefused = {
  ok: false;
  reason: ReservationRefusalReason;
  reservationId: string | null;
  unavailable: ReservationUnavailable[];
};

export type ReservationsResolved = {
  ok: true;
  operations: DocumentOperation[];
  remaining: string[];
};

export type ReservationResolution = ReservationsResolved | ReservationsRefused;

export type ReservationLedgerRow = Pick<StableBlock, "id" | "kind" | "hash"> & { deleted?: boolean };

const refused = (
  reason: ReservationRefusalReason,
  reservationId: string | null,
  unavailable: ReservationUnavailable[],
): ReservationsRefused => ({ ok: false, reason, reservationId, unavailable });

const reservationIdOf = (request: unknown): string | null => {
  if (typeof request !== "object" || request === null) return null;
  const candidate = (request as { reservationId?: unknown }).reservationId;
  return typeof candidate === "string" && candidate.length > 0 ? candidate : null;
};

export const isReservationRequest = (request: unknown): request is ReservationRequest => {
  if (typeof request !== "object" || request === null) return false;
  const candidate = request as { op?: unknown; markdown?: unknown };
  if (candidate.op === "withdraw") return true;
  if (candidate.op !== "complete") return false;
  return typeof candidate.markdown === "string";
};

export function resolveReservations(input: {
  blocks: readonly ReservationLedgerRow[];
  plan: readonly string[];
  requests: readonly ReservationRequest[];
}): ReservationResolution {
  if (!Array.isArray(input.requests) || input.requests.length === 0) return refused("empty_requests", null, []);
  const plan = new Set(input.plan);
  const rows = new Map(input.blocks.map((row) => [row.id, row] as const));
  const unavailable: ReservationUnavailable[] = [];
  const targeted = new Set<string>();
  const operations: DocumentOperation[] = [];
  for (const request of input.requests) {
    if (!isReservationRequest(request)) return refused("invalid_request", reservationIdOf(request), unavailable);
    const reservationId = request.reservationId;
    if (targeted.has(reservationId)) return refused("duplicate_reservation", reservationId, unavailable);
    targeted.add(reservationId);
    if (!plan.has(reservationId)) {
      unavailable.push({ reservationId, reason: "not_in_plan" });
      continue;
    }
    const row = rows.get(reservationId);
    if (row === undefined || row.deleted === true) {
      unavailable.push({ reservationId, reason: "withdrawn" });
      continue;
    }
    if (row.kind !== PENDING_KIND) {
      unavailable.push({ reservationId, reason: "already_delivered" });
      continue;
    }
    if (request.op === "withdraw") {
      operations.push({ op: "delete_block", blockId: reservationId, ifHash: row.hash });
      continue;
    }
    if (request.markdown.trim().length === 0) return refused("empty_content", reservationId, unavailable);
    const delivered = documentBlocks(blockMarkdown(request.markdown));
    if (delivered.some((block) => pendingIntent(block.content) !== undefined))
      return refused("reusable_content", reservationId, unavailable);
    operations.push({ op: "replace_block", blockId: reservationId, markdown: request.markdown, ifHash: row.hash });
  }
  if (unavailable.length > 0) return refused("reservation_unavailable", null, unavailable);
  const remaining = [...new Set(input.plan)].filter((reservationId) => {
    if (targeted.has(reservationId)) return false;
    const row = rows.get(reservationId);
    return row !== undefined && row.deleted !== true && row.kind === PENDING_KIND;
  });
  return { ok: true, operations, remaining };
}

export function pendingIntent(content: string): string | undefined {
  const [head = "", ...rest] = content.split("\n");
  const opening = head.trimStart();
  if (!opening.startsWith(PENDING_MARKER)) return undefined;
  const parts = [opening.slice(PENDING_MARKER.length).trim()];
  for (const line of rest) {
    if (!QUOTE_LINE.test(line)) break;
    parts.push(line.replace(QUOTE_LINE, "").trim());
  }
  return parts.filter((part) => part.length > 0).join(" ");
}

const stableOf = (id: string, block: DocumentBlock, ordinal: number, hash: string): StableBlock => {
  const intent = pendingIntent(block.content);
  return {
    id,
    kind: intent === undefined ? block.kind : PENDING_KIND,
    ordinal,
    line: block.line,
    endLine: block.endLine,
    hash,
    content: block.content,
    ...(intent === undefined ? {} : { intent }),
  };
};

export function reconcileBlocks(
  previous: readonly StableBlock[],
  next: readonly DocumentBlock[],
  hints?: BlockHints,
): BlockReconciliation {
  const hashes = next.map((block) => blockHash(block.content));
  const claimed = new Set<number>();
  const carried = new Map<number, string>();
  const excluded = new Set<number>();
  for (const [probe, candidate] of previous.entries()) if (hints?.removed.has(candidate.id)) excluded.add(probe);

  if (hints) {
    const byId = new Map(previous.map((block, probe) => [block.id, probe] as const));
    for (const [id, line] of hints.keepAtLine) {
      const probe = byId.get(id);
      if (probe === undefined || excluded.has(probe) || claimed.has(probe)) continue;
      const target = next.findIndex((block, index) => !carried.has(index) && block.line === line);
      if (target === -1) continue;
      claimed.add(probe);
      carried.set(target, id);
    }
  }

  for (const index of next.keys()) {
    if (carried.has(index)) continue;
    const hash = hashes[index];
    for (const [probe, candidate] of previous.entries()) {
      if (claimed.has(probe) || excluded.has(probe) || candidate.hash !== hash) continue;
      claimed.add(probe);
      carried.set(index, candidate.id);
      break;
    }
  }

  for (const [index, block] of next.entries()) {
    if (carried.has(index)) continue;
    let match = -1;
    let matchedScore = 0;
    let matchedDistance = Number.POSITIVE_INFINITY;
    for (const [probe, candidate] of previous.entries()) {
      if (claimed.has(probe) || excluded.has(probe) || candidate.kind !== block.kind) continue;
      const distance = Math.abs(candidate.line - block.line);
      if (distance > NEAR_LINE_DISTANCE) continue;
      const score = similarity(candidate.content, block.content);
      if (score < MINIMUM_SIMILARITY) continue;
      if (score < matchedScore || (score === matchedScore && distance >= matchedDistance)) continue;
      match = probe;
      matchedScore = score;
      matchedDistance = distance;
    }
    if (match === -1) continue;
    claimed.add(match);
    carried.set(index, previous[match]?.id as string);
  }

  const taken = new Set(previous.map((block) => block.id));
  const minted: string[] = [];
  const blocks = next.map((block, index) => {
    const hash = hashes[index] as string;
    const existing = carried.get(index);
    if (existing !== undefined) return stableOf(existing, block, index, hash);
    const id = mint(taken);
    taken.add(id);
    minted.push(id);
    return stableOf(id, block, index, hash);
  });
  const deleted = previous.filter((_, probe) => !claimed.has(probe)).map((block) => block.id);
  return { blocks, minted, deleted };
}
