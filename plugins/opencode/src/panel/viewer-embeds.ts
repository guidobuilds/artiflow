import type { PollerScheduler } from "@artiflow/sdk/poll";
import { artifactIdFromTab, embedKey } from "../gui-display.ts";
import { createArtifactWatcher, type ArtifactWatcher } from "../freshness.ts";
import { ViewerEmbed, type ViewerEmbedHost, type ViewerEmbedUrlResult } from "./viewer-embed.ts";

export interface ViewerEmbedsOptions {
  host: ViewerEmbedHost;
  directory(sessionId: string): string;
  embedUrl(directory: string, artifactId: string): Promise<ViewerEmbedUrlResult>;
  metadata(
    directory: string,
    artifactId: string,
    signal: AbortSignal,
  ): Promise<
    | {
        metadata: {
          artifactId: string;
          revisionId: string;
          revisionNumber: number;
          kind: string;
          sha256: string;
          sizeBytes: number;
          title?: string;
        };
      }
    | { error: "login" | "missing" | "denied" | "unavailable" }
  >;
  openExternal(url: string): void;
  wait(seconds: number): Promise<unknown>;
  now(): number;
  changed?: () => void;
  scheduler?: PollerScheduler;
  onError?: (error: unknown) => void;
}

interface Entry {
  key: string;
  sessionId: string;
  instance: string;
  artifactId: string;
  base: string;
  embed: ViewerEmbed;
  watcher: ArtifactWatcher;
  watching: boolean;
  shown: boolean;
  active: boolean;
}

export class ViewerEmbeds {
  private readonly options: ViewerEmbedsOptions;
  private readonly entries = new Map<string, Entry>();

  constructor(options: ViewerEmbedsOptions) {
    this.options = options;
  }

  get(sessionId: string, instance: string, base: string): ViewerEmbed {
    const key = embedKey(sessionId, instance);
    const existing = this.entries.get(key);
    if (existing && existing.base === base) return existing.embed;
    let shown = false;
    if (existing) {
      shown = existing.shown;
      this.entries.delete(key);
      this.disposeEntry(existing);
    }
    const artifactId = artifactIdFromTab(instance) ?? instance;
    let entry: Entry;
    const watcher = createArtifactWatcher({
      artifactId,
      metadata: async (_artifactId, signal) => {
        const answer = await this.options.metadata(this.options.directory(sessionId), artifactId, signal);
        if ("error" in answer) throw new Error(`Artiflow viewer metadata ${answer.error}`);
        return answer.metadata;
      },
      reload: () => {
        void entry.embed.reload();
      },
      displayed: () => entry.embed.displayedRevision(),
      scheduler: this.options.scheduler,
      onError: (error) => this.options.onError?.(error),
    });
    const embed = new ViewerEmbed({
      artifactId,
      base,
      host: this.options.host,
      embedUrl: () => this.options.embedUrl(this.options.directory(sessionId), artifactId),
      openExternal: this.options.openExternal,
      wait: this.options.wait,
      now: this.options.now,
      changed: () => {
        if (!entry?.active) return;
        this.sync(entry);
        this.options.changed?.();
      },
    });
    entry = {
      key,
      sessionId,
      instance,
      artifactId,
      base,
      embed,
      watcher,
      watching: false,
      shown,
      active: true,
    };
    this.entries.set(key, entry);
    this.sync(entry);
    return embed;
  }

  peek(sessionId: string, instance: string): ViewerEmbed | undefined {
    return this.entries.get(embedKey(sessionId, instance))?.embed;
  }

  setVisible(sessionId: string, instance: string, visible: boolean): void {
    const entry = this.entries.get(embedKey(sessionId, instance));
    if (!entry || entry.shown === visible) return;
    entry.shown = visible;
    this.sync(entry);
  }

  show(sessionId: string, instance: string): void {
    this.setVisible(sessionId, instance, true);
  }

  hide(sessionId: string, instance: string): void {
    this.setVisible(sessionId, instance, false);
  }

  reload(sessionId: string, instance: string): void {
    const entry = this.entries.get(embedKey(sessionId, instance));
    if (entry) void entry.embed.reload();
  }

  changed(id: string): void {
    for (const entry of this.entries.values()) {
      if (!entry.active) continue;
      if (entry.embed.snapshot().embed !== id) continue;
      try {
        void entry.embed.poll().catch(() => {});
      } catch {}
      return;
    }
  }

  async reopenLogin(): Promise<void> {
    const openings: Promise<void>[] = [];
    for (const entry of this.entries.values()) {
      if (entry.embed.snapshot().phase === "login") openings.push(entry.embed.open());
    }
    await Promise.all(openings);
  }

  close(sessionId: string, instance: string): void {
    const key = embedKey(sessionId, instance);
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    this.disposeEntry(entry);
  }

  closeAll(): void {
    const entries = [...this.entries.values()];
    this.entries.clear();
    for (const entry of entries) this.disposeEntry(entry);
  }

  private disposeEntry(entry: Entry): void {
    entry.active = false;
    if (entry.watching) {
      entry.watcher.stop();
      entry.watching = false;
    }
    entry.embed.dispose();
  }

  private sync(entry: Entry): void {
    if (!entry.active) return;
    const shouldWatch = entry.shown && entry.embed.snapshot().phase === "ready";
    if (shouldWatch === entry.watching) return;
    if (shouldWatch) entry.watcher.start();
    else entry.watcher.stop();
    entry.watching = shouldWatch;
  }
}
