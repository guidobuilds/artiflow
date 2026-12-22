import type { DocSuggestedOperation } from "./doc-suggest-edits.ts";

export type DocSuggestionDraft = {
  readonly key: string;
  readonly ops: readonly DocSuggestedOperation[];
};

export type DocSuggestionCoalescerOptions = {
  readonly delayMs?: number;
  readonly submit: (draft: DocSuggestionDraft) => void | Promise<unknown>;
  readonly schedule?: (callback: () => void, delayMs: number) => DocTimerHandle;
  readonly cancel?: (handle: DocTimerHandle) => void;
};

export type DocTimerHandle = ReturnType<typeof setTimeout> | number;

const defaultSchedule = (callback: () => void, delayMs: number): DocTimerHandle => setTimeout(callback, delayMs);
const defaultCancel = (handle: DocTimerHandle): void => clearTimeout(handle);

const sameOps = (left: readonly DocSuggestedOperation[], right: readonly DocSuggestedOperation[]): boolean =>
  JSON.stringify(left) === JSON.stringify(right);

export class DocSuggestionCoalescer {
  private pending: DocSuggestionDraft | null = null;
  private history: (readonly DocSuggestedOperation[])[] = [];
  private timer: DocTimerHandle | null = null;
  private readonly delayMs: number;
  private readonly submit: (draft: DocSuggestionDraft) => void | Promise<unknown>;
  private readonly schedule: (callback: () => void, delayMs: number) => DocTimerHandle;
  private readonly cancelTimer: (handle: DocTimerHandle) => void;

  constructor(options: DocSuggestionCoalescerOptions) {
    this.delayMs = options.delayMs ?? 650;
    this.submit = options.submit;
    this.schedule = options.schedule ?? defaultSchedule;
    this.cancelTimer = options.cancel ?? defaultCancel;
  }

  get pendingDraft(): DocSuggestionDraft | null {
    return this.pending === null ? null : { key: this.pending.key, ops: [...this.pending.ops] };
  }

  push(key: string, ops: readonly DocSuggestedOperation[]): void {
    const normalized = [...ops];
    if (normalized.length === 0) {
      if (this.pending !== null && this.pending.key !== key) this.flush();
      if (this.pending !== null && this.pending.key === key) this.clearPending();
      return;
    }
    if (this.pending !== null && this.pending.key !== key) this.flush();
    if (this.pending === null) {
      this.pending = { key, ops: normalized };
      this.history = [];
      this.scheduleFlush();
      return;
    }
    if (sameOps(this.pending.ops, normalized)) {
      if (this.timer === null) this.scheduleFlush();
      return;
    }
    this.history.push(this.pending.ops);
    if (this.history.length > 200) this.history.shift();
    this.pending = { key, ops: normalized };
    this.scheduleFlush();
  }

  undo(): boolean {
    if (this.pending === null) return false;
    const previous = this.history.pop();
    if (previous === undefined) {
      this.clearPending();
      return true;
    }
    this.pending = { key: this.pending.key, ops: [...previous] };
    this.scheduleFlush();
    return true;
  }

  flush(): DocSuggestionDraft | null {
    this.clearTimer();
    if (this.pending === null) return null;
    const draft = this.pending;
    this.pending = null;
    this.history = [];
    void this.submit(draft);
    return draft;
  }

  restore(draft: DocSuggestionDraft, options: { schedule?: boolean } = {}): void {
    this.clearTimer();
    this.pending = { key: draft.key, ops: [...draft.ops] };
    this.history = [];
    if (options.schedule !== false) this.scheduleFlush();
  }

  cancel(): void {
    this.clearPending();
  }

  dispose(): void {
    this.cancel();
  }

  private clearPending(): void {
    this.clearTimer();
    this.pending = null;
    this.history = [];
  }

  private clearTimer(): void {
    if (this.timer === null) return;
    this.cancelTimer(this.timer);
    this.timer = null;
  }

  private scheduleFlush(): void {
    this.clearTimer();
    this.timer = this.schedule(() => {
      this.timer = null;
      this.flush();
    }, this.delayMs);
  }
}
