import type { DocV2State } from "@artiflow/domain/doc-v2";

export type HistorySelection = {
  anchorNodeId: string | null;
  anchorOffset: number;
  headNodeId: string | null;
  headOffset: number;
};

export type HistoryChange = { action: "text" | "format" | "block" | "structure"; key: string };
export type HistoryEntry = {
  state: DocV2State;
  selection?: HistorySelection | null;
  forward?: DocV2State;
  reservationId?: string;
};

type LooseNode = Record<string, unknown> & { type?: string; attrs?: Record<string, unknown>; content?: unknown[] };

const loose = (value: unknown): LooseNode => value as LooseNode;

const nodeIdOf = (node: LooseNode): string | null => {
  const id = node.attrs?.nodeId;
  return typeof id === "string" ? id : null;
};

type PlainJson = string | number | boolean | null | PlainJson[] | { [key: string]: PlainJson };

const plain = (value: unknown): PlainJson => {
  if (value === null) return null;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) return value.map((entry) => plain(entry));
  if (typeof value === "object") {
    const out: Record<string, PlainJson> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (key === "marks") continue;
      out[key] = plain(entry);
    }
    return out;
  }
  return null;
};

export function changeBetween(previous: DocV2State, next: DocV2State): HistoryChange | null {
  if (JSON.stringify(previous.doc) === JSON.stringify(next.doc)) return null;
  const before = (previous.doc.content ?? []) as unknown[];
  const after = (next.doc.content ?? []) as unknown[];
  if (before.length !== after.length) return { action: "structure", key: "structure" };
  for (let index = 0; index < before.length; index += 1) {
    const left = loose(before[index]);
    const right = loose(after[index]);
    if (left.type !== right.type || nodeIdOf(left) !== nodeIdOf(right)) {
      return { action: "structure", key: "structure" };
    }
  }
  for (let index = 0; index < before.length; index += 1) {
    const left = loose(before[index]);
    const right = loose(after[index]);
    if (JSON.stringify(left) === JSON.stringify(right)) continue;
    const key = nodeIdOf(left) ?? `index:${index}`;
    if (JSON.stringify(left.attrs ?? {}) !== JSON.stringify(right.attrs ?? {})) return { action: "block", key };
    if (JSON.stringify(plain(left)) === JSON.stringify(plain(right))) return { action: "format", key };
    return { action: "text", key };
  }
  return null;
}

export class DocV2LocalHistory {
  past: HistoryEntry[] = [];
  future: HistoryEntry[] = [];
  private group: {
    key: string;
    action: string;
    startedAt: number;
    lastAt: number;
    sticky: boolean;
    reservationId?: string;
  } | null = null;
  private readonly maxGroupMs: number;
  private readonly pauseMs: number;
  private readonly maxEntries: number;

  constructor(options: { maxGroupMs?: number; pauseMs?: number; maxEntries?: number } = {}) {
    this.maxGroupMs = options.maxGroupMs ?? 1200;
    this.pauseMs = options.pauseMs ?? 600;
    this.maxEntries = options.maxEntries ?? 100;
  }

  get canUndo(): boolean {
    return this.past.length > 0;
  }

  get canRedo(): boolean {
    return this.future.length > 0;
  }

  record(
    before: HistoryEntry,
    afterState: DocV2State,
    now: number,
    options: { forceNew?: boolean; change?: HistoryChange | null; keepGroup?: boolean } = {},
  ): boolean {
    const change = options.change === undefined ? changeBetween(before.state, afterState) : options.change;
    if (change === null) return false;
    const currentGroup = this.group;
    const sticky = currentGroup?.sticky === true;
    const coalesce =
      options.forceNew !== true &&
      currentGroup !== null &&
      currentGroup.key === change.key &&
      currentGroup.action === change.action &&
      (sticky || (now - currentGroup.startedAt <= this.maxGroupMs && now - currentGroup.lastAt <= this.pauseMs));
    if (coalesce && currentGroup !== null) {
      currentGroup.lastAt = now;
      const last = this.past[this.past.length - 1];
      if (last !== undefined) {
        this.past = [...this.past.slice(0, -1), { ...last, forward: afterState }];
      }
      return false;
    }
    const reservationId = options.keepGroup === true && change.action === "text" ? change.key : undefined;
    this.past = [
      ...this.past.slice(-(this.maxEntries - 1)),
      { ...before, forward: afterState, ...(reservationId === undefined ? {} : { reservationId }) },
    ];
    this.future = [];
    this.group = {
      key: change.key,
      action: change.action,
      startedAt: now,
      lastAt: now,
      sticky: options.keepGroup === true,
      ...(reservationId === undefined ? {} : { reservationId }),
    };
    return true;
  }

  undo(current: HistoryEntry): HistoryEntry | null {
    const entry = this.past.pop();
    if (entry === undefined) return null;
    const carried = entry.reservationId === undefined ? current : { ...current, reservationId: entry.reservationId };
    this.future = [...this.future.slice(-(this.maxEntries - 1)), carried];
    this.group = null;
    return entry;
  }

  redo(current: HistoryEntry): HistoryEntry | null {
    const entry = this.future.pop();
    if (entry === undefined) return null;
    this.past = [...this.past.slice(-(this.maxEntries - 1)), current];
    this.group = null;
    return entry;
  }

  breakGroup(): void {
    this.group = null;
  }

  clear(): void {
    this.past = [];
    this.future = [];
    this.group = null;
  }
}
