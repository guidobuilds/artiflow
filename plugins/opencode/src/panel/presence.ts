export interface PresenceOptions {
  attached(directory: string, attached: boolean): unknown;
  wait(seconds: number): Promise<unknown>;
  now(): number;
  canEmbed(): boolean;
}

const BEAT_SECONDS = 15;
const ACTIVE_MS = 24 * 60 * 60 * 1000;

export class Presence {
  private readonly options: PresenceOptions;
  private readonly directories = new Map<string, number>();
  private running = false;
  private disposed = false;

  constructor(options: PresenceOptions) {
    this.options = options;
  }

  use(directory: string): void {
    if (this.disposed) return;
    this.directories.set(directory, this.options.now());
    if (this.options.canEmbed()) this.send(directory, true);
    if (this.running) return;
    this.running = true;
    void this.loop();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.running = false;
    const directories = [...this.directories.keys()];
    this.directories.clear();
    for (const directory of directories) this.send(directory, false);
  }

  private async loop(): Promise<void> {
    while (!this.disposed && this.running) {
      try {
        await this.options.wait(BEAT_SECONDS);
      } catch {
        continue;
      }
      if (this.disposed || !this.running) return;
      this.beat();
    }
  }

  private beat(): void {
    const at = this.options.now();
    for (const [directory, used] of this.directories) {
      if (at - used >= ACTIVE_MS) this.directories.delete(directory);
    }
    if (this.directories.size === 0) {
      this.running = false;
      return;
    }
    if (!this.options.canEmbed()) return;
    for (const directory of this.directories.keys()) this.send(directory, true);
  }

  private send(directory: string, attached: boolean): void {
    try {
      const result = this.options.attached(directory, attached);
      if (result !== null && typeof result === "object" && "then" in result) {
        void Promise.resolve(result).catch(() => {});
      }
    } catch {}
  }
}
