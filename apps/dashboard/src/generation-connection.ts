import {
  GenerationLiveTracker,
  generationLiveReconnectDelay,
  parseGenerationLiveEventData,
  type GenerationLiveSnapshot,
} from "./generation-live.ts";

export type SnapshotRead =
  { kind: "ok"; snapshot: GenerationLiveSnapshot } | { kind: "none" } | { kind: "gone" } | { kind: "error" };

export type StreamHandle = { close: () => void };

export type StreamHandlers = {
  onMessage: (data: string) => void;
  onError: () => void;
};

export type LiveConnectionDeps = {
  readSnapshot: () => Promise<SnapshotRead>;
  openStream: (lastEventId: string | null, handlers: StreamHandlers) => StreamHandle;
  setTimer: (callback: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
  onChange: (state: LiveConnectionState) => void;
};

export const LIVE_WATCH_MS = 15_000;

export type LiveConnectionState = {
  snapshot: GenerationLiveSnapshot | null;
  connected: boolean;
  gone: boolean;
  initial: boolean;
  shareableChanged: boolean;
};

export class GenerationLiveConnection {
  private tracker = new GenerationLiveTracker();
  private stream: StreamHandle | null = null;
  private timer: unknown = null;
  private watch: unknown = null;
  private attempt = 0;
  private stopped = false;
  private reading = false;
  private snapshot: GenerationLiveSnapshot | null = null;
  private delivered = false;

  private readonly deps: LiveConnectionDeps;

  constructor(deps: LiveConnectionDeps) {
    this.deps = deps;
  }

  get current(): GenerationLiveSnapshot | null {
    return this.snapshot;
  }

  start(): void {
    void this.probe();
  }

  stop(): void {
    this.stopped = true;
    this.closeStream();
    this.clearRetry();
  }

  async check(): Promise<void> {
    this.watch = null;
    if (this.stopped || this.stream === null || this.reading) return;
    this.reading = true;
    let read: SnapshotRead;
    try {
      read = await this.deps.readSnapshot();
    } catch {
      read = { kind: "error" };
    }
    this.reading = false;
    if (this.stopped || this.stream === null) return;
    if (read.kind === "gone") {
      this.snapshot = null;
      this.emit({ gone: true, initial: false, shareableChanged: false });
      this.stop();
      return;
    }
    const behind =
      read.kind === "ok" &&
      (this.snapshot === null ||
        read.snapshot.generation.sessionId !== this.snapshot.generation.sessionId ||
        read.snapshot.progressSeq > this.snapshot.progressSeq);
    if (read.kind === "ok" && behind) {
      this.closeStream();
      this.accept(read.snapshot);
      if (read.snapshot.generation.status === "active") this.openStream();
      return;
    }
    this.scheduleWatch();
  }

  async probe(): Promise<void> {
    if (this.stopped || this.reading || this.stream !== null) return;
    this.reading = true;
    let read: SnapshotRead;
    try {
      read = await this.deps.readSnapshot();
    } catch {
      read = { kind: "error" };
    }
    this.reading = false;
    if (this.stopped) return;
    if (read.kind === "error") {
      this.scheduleRetry();
      return;
    }
    if (read.kind === "gone") {
      this.snapshot = null;
      this.emit({ gone: true, initial: false, shareableChanged: false });
      this.stop();
      return;
    }
    if (read.kind === "none") {
      if (this.snapshot !== null && this.snapshot.generation.status === "active") {
        this.snapshot = null;
        this.tracker = new GenerationLiveTracker();
        this.emit({ gone: false, initial: false, shareableChanged: true });
      } else if (!this.delivered) {
        this.emit({ gone: false, initial: true, shareableChanged: false });
      }
      return;
    }
    this.attempt = 0;
    this.accept(read.snapshot);
    if (read.snapshot.generation.status === "active") this.openStream();
  }

  private accept(snapshot: GenerationLiveSnapshot): void {
    if (this.snapshot !== null && this.snapshot.generation.sessionId !== snapshot.generation.sessionId)
      this.tracker = new GenerationLiveTracker();
    const update = this.tracker.accept(snapshot);
    if (!update.accepted) return;
    const previous = this.snapshot;
    this.snapshot = snapshot;
    const shareableChanged = previous === null || previous.shareableSeq !== snapshot.shareableSeq;
    this.emit({ gone: false, initial: update.initial && !this.delivered, shareableChanged });
  }

  private emit(input: { gone: boolean; initial: boolean; shareableChanged: boolean }): void {
    this.delivered = true;
    this.deps.onChange({
      snapshot: this.snapshot,
      connected: this.stream !== null,
      gone: input.gone,
      initial: input.initial,
      shareableChanged: input.shareableChanged,
    });
  }

  private openStream(): void {
    if (this.stopped || this.stream !== null) return;
    this.scheduleWatch();
    this.stream = this.deps.openStream(this.tracker.lastEventId, {
      onMessage: (data) => {
        if (this.stopped) return;
        const parsed = parseGenerationLiveEventData(data);
        if (!parsed.ok) return;
        this.attempt = 0;
        this.accept(parsed.value);
        if (parsed.value.generation.status !== "active") this.closeStream();
      },
      onError: () => {
        if (this.stopped) return;
        this.closeStream();
        if (this.snapshot !== null && this.snapshot.generation.status !== "active") return;
        this.scheduleRetry();
      },
    });
  }

  private closeStream(): void {
    const stream = this.stream;
    this.stream = null;
    if (this.watch !== null) this.deps.clearTimer(this.watch);
    this.watch = null;
    stream?.close();
  }

  private scheduleWatch(): void {
    if (this.watch !== null) this.deps.clearTimer(this.watch);
    this.watch = this.deps.setTimer(() => {
      void this.check();
    }, LIVE_WATCH_MS);
  }

  private scheduleRetry(): void {
    if (this.stopped) return;
    this.clearRetry();
    const delay = generationLiveReconnectDelay(this.attempt);
    this.attempt += 1;
    this.timer = this.deps.setTimer(() => {
      this.timer = null;
      void this.probe();
    }, delay);
  }

  private clearRetry(): void {
    if (this.timer === null) return;
    this.deps.clearTimer(this.timer);
    this.timer = null;
  }
}
