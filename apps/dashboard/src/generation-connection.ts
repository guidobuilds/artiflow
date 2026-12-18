import { activeAnnouncementOf } from "./generation-presence.ts";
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
export const IDLE_POLL_MS = 1_000;

export type LiveConnectionState = {
  snapshot: GenerationLiveSnapshot | null;
  connected: boolean;
  gone: boolean;
  initial: boolean;
  shareableChanged: boolean;
};

const sessionIdOf = (snapshot: GenerationLiveSnapshot | null): string | null => snapshot?.generation?.sessionId ?? null;

const announcementKeyOf = (snapshot: GenerationLiveSnapshot | null): string => {
  const announcement = snapshot?.announcement ?? null;
  if (announcement === null) return "";
  return `${announcement.announcementId}|${announcement.expiresAt}|${JSON.stringify(announcement.target)}`;
};

const snapshotSignature = (snapshot: GenerationLiveSnapshot): string =>
  [
    snapshot.progressSeq,
    snapshot.shareableSeq,
    sessionIdOf(snapshot) ?? "",
    snapshot.generation?.status ?? "",
    snapshot.generation?.activity ?? "",
    snapshot.generation?.updatedAt ?? "",
    announcementKeyOf(snapshot),
  ].join("|");

const snapshotIsLive = (snapshot: GenerationLiveSnapshot | null): boolean => {
  if (snapshot === null) return false;
  if (snapshot.generation?.status === "active") return true;
  return activeAnnouncementOf(snapshot) !== null;
};

export class GenerationLiveConnection {
  private tracker = new GenerationLiveTracker();
  private stream: StreamHandle | null = null;
  private timer: unknown = null;
  private watch: unknown = null;
  private idleTimer: unknown = null;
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
    this.clearIdlePoll();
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
    if (read.kind === "none") {
      if (this.snapshot !== null) {
        this.closeStream();
        this.snapshot = null;
        this.tracker = new GenerationLiveTracker();
        this.emit({ gone: false, initial: false, shareableChanged: true });
        this.scheduleIdlePoll();
        return;
      }
      this.scheduleWatch();
      return;
    }
    if (read.kind === "ok") {
      const behind =
        this.snapshot === null ||
        sessionIdOf(read.snapshot) !== sessionIdOf(this.snapshot) ||
        read.snapshot.progressSeq > this.snapshot.progressSeq;
      const changed = this.snapshot === null || snapshotSignature(read.snapshot) !== snapshotSignature(this.snapshot);
      if (behind || changed) {
        this.closeStream();
        this.accept(read.snapshot);
        if (snapshotIsLive(read.snapshot)) this.openStream();
        else this.scheduleIdlePoll();
        return;
      }
    }
    this.scheduleWatch();
  }

  async probe(): Promise<void> {
    if (this.stopped || this.reading || this.stream !== null) return;
    this.clearIdlePoll();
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
      if (this.snapshot !== null) {
        this.snapshot = null;
        this.tracker = new GenerationLiveTracker();
        this.emit({ gone: false, initial: false, shareableChanged: true });
      } else if (!this.delivered) {
        this.emit({ gone: false, initial: true, shareableChanged: false });
      }
      this.scheduleIdlePoll();
      return;
    }
    this.attempt = 0;
    this.accept(read.snapshot);
    if (snapshotIsLive(read.snapshot)) this.openStream();
    else this.scheduleIdlePoll();
  }

  private accept(snapshot: GenerationLiveSnapshot): void {
    if (this.snapshot !== null && sessionIdOf(this.snapshot) !== sessionIdOf(snapshot))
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
    this.clearIdlePoll();
    this.scheduleWatch();
    this.stream = this.deps.openStream(this.tracker.lastEventId, {
      onMessage: (data) => {
        if (this.stopped) return;
        const parsed = parseGenerationLiveEventData(data);
        if (!parsed.ok) return;
        this.attempt = 0;
        this.accept(parsed.value);
        if (!snapshotIsLive(parsed.value)) {
          this.closeStream();
          this.scheduleIdlePoll();
        }
      },
      onError: () => {
        if (this.stopped) return;
        const live = snapshotIsLive(this.snapshot);
        const stale = this.snapshot !== null && (this.snapshot.announcement ?? null) !== null;
        this.closeStream();
        if (live) {
          this.scheduleRetry();
          return;
        }
        if (stale && this.snapshot !== null) {
          this.snapshot = null;
          this.tracker = new GenerationLiveTracker();
          this.emit({ gone: false, initial: false, shareableChanged: false });
        }
        this.scheduleIdlePoll();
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

  private scheduleIdlePoll(): void {
    if (this.stopped || this.idleTimer !== null) return;
    this.idleTimer = this.deps.setTimer(() => {
      this.idleTimer = null;
      void this.probe();
    }, IDLE_POLL_MS);
  }

  private clearIdlePoll(): void {
    if (this.idleTimer === null) return;
    this.deps.clearTimer(this.idleTimer);
    this.idleTimer = null;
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
