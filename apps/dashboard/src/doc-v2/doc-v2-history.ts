import type { DocV2State } from "@artiflow/domain/doc-v2";

export type HistorySelection = {
  anchorNodeId: string | null;
  anchorOffset: number;
  headNodeId: string | null;
  headOffset: number;
};

export type HistoryChange = { action: "text" | "format" | "block" | "structure"; key: string };
export type HistoryTitleRename = {
  nodeId: string;
  beforeTitle: string;
  afterTitle: string;
};
export type HistoryEntry = {
  state: DocV2State;
  selection?: HistorySelection | null;
  forward?: DocV2State;
  reservationId?: string;
  titleRename?: HistoryTitleRename;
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

const textOf = (node: LooseNode): string => {
  const content = node.content;
  if (!Array.isArray(content)) return typeof node.text === "string" ? node.text : "";
  return content
    .map((child) =>
      typeof child === "string" ? child : typeof child === "object" && child !== null ? textOf(loose(child)) : "",
    )
    .join("");
};

export function linkedHeadingTitle(state: DocV2State): { nodeId: string; text: string } | null {
  const content = state.doc.content ?? [];
  if (content.length === 0) return null;
  const first = loose(content[0]);
  if (first.type !== "heading") return null;
  const attrs = first.attrs ?? {};
  if (attrs.level !== 1 || attrs.titleLink !== true || typeof attrs.nodeId !== "string") return null;
  return { nodeId: attrs.nodeId, text: textOf(first).trim() };
}

export function titleRenameBetween(previous: DocV2State, next: DocV2State): HistoryTitleRename | null {
  const before = linkedHeadingTitle(previous);
  const after = linkedHeadingTitle(next);
  if (before === null || after === null) return null;
  if (before.nodeId !== after.nodeId || before.text === after.text) return null;
  return { nodeId: before.nodeId, beforeTitle: before.text, afterTitle: after.text };
}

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
        const nextLast: HistoryEntry = { ...last, forward: afterState };
        const coalescedRename = titleRenameBetween(last.state, afterState);
        if (coalescedRename === null) delete nextLast.titleRename;
        else nextLast.titleRename = coalescedRename;
        this.past = [...this.past.slice(0, -1), nextLast];
      }
      return false;
    }
    const reservationId = options.keepGroup === true && change.action === "text" ? change.key : undefined;
    const rename = titleRenameBetween(before.state, afterState);
    const entry: HistoryEntry = { state: before.state, selection: before.selection, forward: afterState };
    if (reservationId !== undefined) entry.reservationId = reservationId;
    if (rename !== null) entry.titleRename = rename;
    this.past = [...this.past.slice(-(this.maxEntries - 1)), entry];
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
    const carried: HistoryEntry = { ...current, forward: entry.state };
    if (entry.reservationId !== undefined) carried.reservationId = entry.reservationId;
    if (entry.titleRename !== undefined) carried.titleRename = entry.titleRename;
    this.future = [...this.future.slice(-(this.maxEntries - 1)), carried];
    this.group = null;
    return entry;
  }

  redo(current: HistoryEntry): HistoryEntry | null {
    const entry = this.future.pop();
    if (entry === undefined) return null;
    const carried: HistoryEntry = { ...current, forward: entry.state };
    if (entry.reservationId !== undefined) carried.reservationId = entry.reservationId;
    if (entry.titleRename !== undefined) carried.titleRename = entry.titleRename;
    this.past = [...this.past.slice(-(this.maxEntries - 1)), carried];
    this.group = null;
    return entry;
  }

  settleFutureBase(base: DocV2State): void {
    const last = this.future[this.future.length - 1];
    if (last === undefined) return;
    this.future = [...this.future.slice(0, -1), { ...last, forward: base }];
  }

  settlePastBase(base: DocV2State): void {
    const last = this.past[this.past.length - 1];
    if (last === undefined) return;
    this.past = [...this.past.slice(0, -1), { ...last, forward: base }];
  }

  discardFutureTail(): void {
    this.future = this.future.slice(0, -1);
  }

  discardPastTail(): void {
    this.past = this.past.slice(0, -1);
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
