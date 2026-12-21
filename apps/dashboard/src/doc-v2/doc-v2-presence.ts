import { presenceColor } from "../collab.ts";
import {
  agentTargetOf,
  generationPhaseLabel,
  generationPhaseOf,
  type GenerationPhase,
} from "../generation-presence.ts";
import type { GenerationLiveSnapshot } from "../generation-live.ts";

export type DocV2PersonCursor = { readonly nodeId: string; readonly offset: number };

export type DocV2PersonSelection = {
  readonly anchorNodeId: string;
  readonly anchorOffset: number;
  readonly headNodeId: string;
  readonly headOffset: number;
};

export type DocV2PersonPresence = {
  connectionId: string;
  userId: string;
  name: string;
  color: string;
  self: boolean;
  tabId: string;
  cursor?: DocV2PersonCursor | null;
  selection?: DocV2PersonSelection | null;
};

const parseCursor = (value: unknown): DocV2PersonCursor | null => {
  if (!isRecord(value)) return null;
  if (typeof value.nodeId !== "string" || value.nodeId === "") return null;
  if (typeof value.offset !== "number" || !Number.isFinite(value.offset) || value.offset < 0) return null;
  return { nodeId: value.nodeId, offset: Math.floor(value.offset) };
};

const parseSelection = (value: unknown): DocV2PersonSelection | null => {
  if (!isRecord(value)) return null;
  const fields = [value.anchorNodeId, value.headNodeId];
  if (!fields.every((field) => typeof field === "string" && field !== "")) return null;
  const offsets = [value.anchorOffset, value.headOffset];
  if (!offsets.every((offset) => typeof offset === "number" && Number.isFinite(offset) && offset >= 0)) return null;
  return {
    anchorNodeId: value.anchorNodeId as string,
    anchorOffset: Math.floor(value.anchorOffset as number),
    headNodeId: value.headNodeId as string,
    headOffset: Math.floor(value.headOffset as number),
  };
};

export type DocV2McpSessionPresence = {
  sessionId: string;
  status: "active" | "completed" | "cancelled" | "failed";
  phase: GenerationPhase;
  label: string;
  targetId: string | null;
};

export type DocV2PresenceScrollInput = {
  target: { top: number; bottom: number; height: number };
  scroller: { top: number; bottom: number; height: number };
  scrollTop: number;
  margin?: number;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const nonEmptyString = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : null;

export function docV2PeoplePresenceOf(
  states: Iterable<readonly [number, unknown]>,
  input: { artifactId: string; tabId: string; selfConnectionId?: number | null },
): DocV2PersonPresence[] {
  const byUser = new Map<string, DocV2PersonPresence>();
  for (const [clientId, raw] of states) {
    if (!isRecord(raw)) continue;
    const user = isRecord(raw.user) ? raw.user : null;
    if (user === null) continue;
    const userId = nonEmptyString(user.id);
    if (userId === null) continue;
    const meta = isRecord(raw.docV2) ? raw.docV2 : null;
    if (meta !== null) {
      if (meta.kind !== undefined && meta.kind !== "person") continue;
      if (meta.surface !== undefined && meta.surface !== "web") continue;
      const artifactId = nonEmptyString(meta.artifactId);
      if (artifactId !== null && artifactId !== input.artifactId) continue;
      const tabId = nonEmptyString(meta.tabId);
      if (tabId !== null && tabId !== input.tabId) continue;
    }
    const name = typeof user.name === "string" && user.name.trim() !== "" ? user.name.trim() : "Someone";
    const color = meta !== null ? (nonEmptyString(meta.color) ?? presenceColor(userId)) : presenceColor(userId);
    const self =
      input.selfConnectionId !== undefined && input.selfConnectionId !== null && clientId === input.selfConnectionId;
    const cursor = meta !== null ? parseCursor(meta.cursor) : null;
    const selection = meta !== null ? parseSelection(meta.selection) : null;
    const entry: DocV2PersonPresence = {
      connectionId: String(clientId),
      userId,
      name,
      color,
      self,
      tabId: input.tabId,
      ...(cursor === null ? {} : { cursor }),
      ...(selection === null ? {} : { selection }),
    };
    const existing = byUser.get(userId);
    if (existing === undefined) {
      byUser.set(userId, entry);
      continue;
    }
    if (self && !existing.self) byUser.set(userId, entry);
  }
  return [...byUser.values()].sort((left, right) => {
    if (left.self !== right.self) return left.self ? -1 : 1;
    return left.name.localeCompare(right.name) || left.userId.localeCompare(right.userId);
  });
}

export function docV2PresenceTargetId(snapshot: GenerationLiveSnapshot | null): string | null {
  return agentTargetOf(snapshot)?.reservationId ?? null;
}

export function docV2McpSessionPresenceOf(
  snapshot: GenerationLiveSnapshot | null,
  input: { artifactId: string; tabId: string; kind?: "markdown" | "canvas" },
): DocV2McpSessionPresence | null {
  const generation = snapshot?.generation ?? null;
  if (generation === null) return null;
  const kind = input.kind ?? "markdown";
  if (generation.artifactId !== input.artifactId || generation.tabId !== input.tabId) return null;
  if (generation.kind !== kind) return null;
  const phase = generationPhaseOf(snapshot);
  if (phase.kind === "none") return null;
  const target = agentTargetOf(snapshot);
  return {
    sessionId: generation.sessionId,
    status: generation.status,
    phase,
    label: generationPhaseLabel(phase, kind),
    targetId: target?.reservationId ?? null,
  };
}

export function docV2PresenceScrollTopOf(input: DocV2PresenceScrollInput): number | null {
  const scrollerHeight = Math.max(0, input.scroller.bottom - input.scroller.top);
  if (scrollerHeight === 0) return null;
  const margin = Math.max(0, Math.min(input.margin ?? 96, scrollerHeight / 4));
  const visibleTop = input.scroller.top + margin;
  const visibleBottom = input.scroller.bottom - margin;
  if (input.target.top >= visibleTop && input.target.bottom <= visibleBottom) return null;
  const available = Math.max(1, scrollerHeight - margin * 2);
  const raw =
    input.target.height > available
      ? input.scrollTop + input.target.top - input.scroller.top - margin
      : input.scrollTop + input.target.top - input.scroller.top - (scrollerHeight - input.target.height) / 2;
  return Math.max(0, Math.round(raw));
}
