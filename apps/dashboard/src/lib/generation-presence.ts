import type { GenerationLiveAnnouncement, GenerationLiveShareable, GenerationLiveSnapshot } from "./generation-live.ts";

export const EDIT_ANNOUNCEMENT_TTL_MS = 30_000;

export function activeAnnouncementOf(
  snapshot: GenerationLiveSnapshot | null,
  nowMs: number = Date.now(),
): GenerationLiveAnnouncement | null {
  const announcement = snapshot?.announcement ?? null;
  if (announcement === null) return null;
  const expiresAt = Date.parse(announcement.expiresAt);
  if (Number.isFinite(expiresAt) && expiresAt <= nowMs) return null;
  return announcement;
}

export function editAnnouncementOf(
  snapshot: GenerationLiveSnapshot | null,
  input: { readonly kind: "doc" | "canvas"; readonly tabId?: string; readonly nowMs?: number },
): GenerationLiveAnnouncement | null {
  const announcement = activeAnnouncementOf(snapshot, input.nowMs);
  if (announcement === null || announcement.kind !== input.kind) return null;
  if (input.tabId !== undefined && announcement.tabId !== input.tabId) return null;
  return announcement;
}

export type GenerationPhase =
  | { kind: "none" }
  | { kind: "preparing" }
  | { kind: "writing"; reservationId: string; label: string }
  | { kind: "working"; label: string | null }
  | { kind: "waiting" }
  | { kind: "completed" }
  | { kind: "cancelled" }
  | { kind: "failed" };

export type AgentPresence = { reservationId: string; label: string };

export function agentTargetOf(snapshot: GenerationLiveSnapshot | null): AgentPresence | null {
  if (snapshot === null) return null;
  const generation = snapshot.generation;
  if (generation === null || generation.status !== "active") return null;
  const intent = generation.currentIntent;
  if (intent === null || intent.reservationId === undefined || intent.reservationId === "") return null;
  const reservation = generation.reservations.find((entry) => entry.id === intent.reservationId);
  if (reservation === undefined || reservation.state !== "pending") return null;
  return { reservationId: reservation.id, label: intent.label.trim() || reservation.label };
}

export function generationPhaseOf(snapshot: GenerationLiveSnapshot | null): GenerationPhase {
  if (snapshot === null) return { kind: "none" };
  const generation = snapshot.generation;
  if (generation === null) return { kind: "none" };
  if (generation.status === "completed") return { kind: "completed" };
  if (generation.status === "cancelled") return { kind: "cancelled" };
  if (generation.status === "failed") return { kind: "failed" };
  const target = agentTargetOf(snapshot);
  if (target !== null) return { kind: "writing", reservationId: target.reservationId, label: target.label };
  const intent = generation.currentIntent;
  const label = intent === null ? null : intent.label.trim() || null;
  if (generation.activity === "idle") return { kind: "waiting" };
  const delivered = generation.reservations.some((entry) => entry.state !== "pending");
  if (label === null && !delivered && snapshot.shareableSeq === 0) return { kind: "preparing" };
  return { kind: "working", label };
}

export function generationPhaseLabel(phase: GenerationPhase, medium: "doc" | "canvas" = "doc"): string {
  const verb = medium === "canvas" ? "designing" : "writing";
  switch (phase.kind) {
    case "none":
      return "";
    case "preparing":
      return "Agent is preparing…";
    case "writing":
      return phase.label === "" ? `Agent is ${verb}` : `Agent is ${verb} ${phase.label}`;
    case "working":
      return phase.label === null ? "Agent is working" : `Agent is working: ${phase.label}`;
    case "waiting":
      return "Agent is waiting";
    case "completed":
      return "Agent finished";
    case "cancelled":
      return "Agent stopped";
    case "failed":
      return "Agent could not finish";
  }
}

export const isPhaseLive = (phase: GenerationPhase): boolean =>
  phase.kind === "preparing" || phase.kind === "writing" || phase.kind === "working" || phase.kind === "waiting";

export type FollowMode = "following" | "paused";

export type FollowState = { mode: FollowMode; target: string | null; scrolledTo: string | null };

export type FollowDecision = { state: FollowState; scrollTo: string | null };

export const initialFollow = (): FollowState => ({ mode: "paused", target: null, scrolledTo: null });

export function followTarget(state: FollowState, target: string | null): FollowDecision {
  const next: FollowState = { ...state, target };
  if (state.mode !== "following" || target === null || target === state.scrolledTo)
    return { state: next, scrollTo: null };
  return { state: { ...next, scrolledTo: target }, scrollTo: target };
}

export function followKeep(state: FollowState): FollowDecision {
  if (state.mode !== "following" || state.target === null) return { state, scrollTo: null };
  return { state: { ...state, scrolledTo: state.target }, scrollTo: state.target };
}

export function followManual(state: FollowState): FollowDecision {
  if (state.mode === "paused") return { state, scrollTo: null };
  return { state: { ...state, mode: "paused" }, scrollTo: null };
}

export function followResume(state: FollowState): FollowDecision {
  const resumed: FollowState = { ...state, mode: "following", scrolledTo: null };
  return followTarget(resumed, state.target);
}

export const MANUAL_KEYS_IGNORED = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock"]);

export const OWN_SCROLL_MS = 1200;
export const OWN_SCROLL_TAIL_MS = 160;

export type ScrollGuard = {
  own(ms?: number): void;
  isManual(): boolean;
};

export function createScrollGuard(now: () => number): ScrollGuard {
  let until = 0;
  return {
    own(ms = OWN_SCROLL_MS) {
      until = Math.max(until, now() + ms);
    },
    isManual() {
      const at = now();
      if (at < until) {
        until = Math.max(until, at + OWN_SCROLL_TAIL_MS);
        return false;
      }
      return true;
    },
  };
}

export type RevealInput = {
  initial: boolean;
  reducedMotion: boolean;
  queued: number;
};

export type RevealEntry = { key: string; durationMs: number };

export const REVEAL_MIN_MS = 180;
export const REVEAL_MAX_MS = 1400;
export const REVEAL_MS_PER_CHAR = 4;

export function revealDuration(chars: number, queued: number): number {
  const base = Math.min(REVEAL_MAX_MS, Math.max(REVEAL_MIN_MS, Math.round(chars * REVEAL_MS_PER_CHAR)));
  const pressure = Math.max(0, Math.floor(queued));
  return Math.max(REVEAL_MIN_MS, Math.round(base / (1 + pressure)));
}

export type RevealBlock = { key: string; text: string; reveal: boolean };

export function planReveal(blocks: readonly RevealBlock[], input: RevealInput): RevealEntry[] {
  if (input.initial || input.reducedMotion) return [];
  const fresh = blocks.filter((block) => block.reveal);
  const queued = input.queued + Math.max(0, fresh.length - 1);
  return fresh.map((block) => ({ key: block.key, durationMs: revealDuration(block.text.length, queued) }));
}

export type ReaderBlock = {
  id: string;
  kind: string;
  line: number;
  endLine: number;
  hash: string;
  rev: number;
  text: string;
  truncated: boolean;
  intent: string | null;
  suggestion: null;
  origin: "shared" | "generation";
};

const PENDING_LINE = /^\s*>\s*(?:\\\[!pending\\\]|\[!pending\])\s*/;

export function readerBlocksOf(shareable: GenerationLiveShareable): ReaderBlock[] {
  if (shareable.kind !== "doc") return [];
  const lines = shareable.text.split("\n");
  return [...shareable.blocks]
    .sort((left, right) => left.ordinal - right.ordinal)
    .map((block) => {
      const text = lines.slice(Math.max(0, block.line - 1), Math.max(block.line, block.endLine)).join("\n");
      const pending = block.kind === "pending";
      return {
        id: block.blockId,
        kind: block.kind,
        line: block.line,
        endLine: block.endLine,
        hash: block.hash,
        rev: block.rev ?? 0,
        text,
        truncated: false,
        intent: pending ? text.replace(PENDING_LINE, "").trim() : null,
        suggestion: null,
        origin: block.origin,
      };
    });
}

export function revealBlocksOf(previous: readonly ReaderBlock[] | null, next: readonly ReaderBlock[]): RevealBlock[] {
  const seen = new Map((previous ?? []).map((block) => [block.id, block.kind] as const));
  return next.map((block) => {
    const before = seen.get(block.id);
    return {
      key: block.id,
      text: block.text,
      reveal: previous !== null && block.kind !== "pending" && (before === undefined || before === "pending"),
    };
  });
}

export function topLevelGroupsOf(blocks: readonly ReaderBlock[]): number[] {
  const groups: number[] = [];
  let group = -1;
  blocks.forEach((block, index) => {
    const before = blocks[index - 1];
    const continuesList =
      before !== undefined &&
      before.kind === "list-item" &&
      block.kind === "list-item" &&
      block.line === before.endLine + 1;
    if (!continuesList) group += 1;
    groups.push(group);
  });
  return groups;
}

export type RevealTarget = { group: number; durationMs: number };

export function revealTargetsOf(blocks: readonly ReaderBlock[], plan: readonly RevealEntry[]): RevealTarget[] {
  const groups = topLevelGroupsOf(blocks);
  const byGroup = new Map<number, number>();
  for (const entry of plan) {
    const index = blocks.findIndex((block) => block.id === entry.key);
    const group = groups[index];
    if (group === undefined) continue;
    byGroup.set(group, Math.max(byGroup.get(group) ?? 0, entry.durationMs));
  }
  return [...byGroup.entries()]
    .sort((left, right) => left[0] - right[0])
    .map(([group, durationMs]) => ({ group, durationMs }));
}

export function shareableOwnsReader(
  snapshot: GenerationLiveSnapshot | null,
  revisions: readonly { createdAt: string }[],
): boolean {
  if (snapshot === null || snapshot.generation === null || snapshot.shareable === null) return false;
  if (snapshot.shareable.kind !== "doc") return false;
  if (snapshot.generation.status === "active") return true;
  const closed = Date.parse(snapshot.generation.closedAt ?? snapshot.generation.updatedAt);
  if (Number.isNaN(closed)) return true;
  return !revisions.some((revision) => Date.parse(revision.createdAt) > closed);
}
