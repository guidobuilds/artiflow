export type ViewerEmbedPhase = "idle" | "opening" | "loading" | "ready" | "login" | "missing" | "denied" | "error";

export interface ViewerEmbedSnapshot {
  phase: ViewerEmbedPhase;
  message: string;
  embed: string | undefined;
}

export interface ViewerEmbedState {
  status: string;
  url: string;
  title?: string;
  loading?: boolean;
  error?: string;
}

export interface ViewerEmbedHost {
  create(url: string): Promise<string>;
  navigate(id: string, url: string): void;
  reload(id: string): void;
  close(id: string): void;
  state(id: string): ViewerEmbedState;
  eval(id: string, js: string): Promise<unknown>;
}

export type ViewerEmbedUrlResult = { url: string } | { error: "login" } | { error: "unavailable"; message: string };

export interface ViewerEmbedOptions {
  artifactId: string;
  base: string;
  host: ViewerEmbedHost;
  embedUrl(): Promise<ViewerEmbedUrlResult>;
  openExternal(url: string): void;
  wait(seconds: number): Promise<unknown>;
  now(): number;
  changed(): void;
}

export const EMBED_LOAD_ERROR = "The embedded viewer could not load this artifact.";
export const EMBED_TIMEOUT_ERROR = "The viewer did not answer in time.";
export const EMBED_LEFT_ERROR = "The viewer left this artifact and was closed.";

const EVAL_SCRIPT =
  '(() => { const root = document.documentElement; const state = root.getAttribute("data-embed-state"); const artifact = root.getAttribute("data-embed-artifact"); const open = root.getAttribute("data-embed-open"); if (open !== null) root.removeAttribute("data-embed-open"); return { state, artifact, open }; })()';

const LOADING_TIMEOUT_SECONDS = 20;
const LEFT_WINDOW_MS = 60_000;
const LEFT_LIMIT = 4;

interface Marker {
  state: string | undefined;
  artifact: string | undefined;
  open: string | undefined;
}

const parseMarker = (value: unknown): Marker | undefined => {
  if (value === null || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  const text = (key: string) => (typeof record[key] === "string" ? (record[key] as string) : undefined);
  return { state: text("state"), artifact: text("artifact"), open: text("open") };
};

const safeOpenUrl = (value: string | undefined): string | undefined => {
  if (!value) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return undefined;
  }
  if (!["http:", "https:", "mailto:"].includes(parsed.protocol)) return undefined;
  if (parsed.username !== "" || parsed.password !== "") return undefined;
  return value;
};

export class ViewerEmbed {
  private readonly deps: ViewerEmbedOptions;
  private phase: ViewerEmbedPhase = "idle";
  private message = "";
  private embed: string | undefined;
  private epoch = 0;
  private currentRun: Promise<void> | null = null;
  private polling = false;
  private disposed = false;
  private hasCredential = false;
  private loginRetried = false;
  private loadingSince: number | undefined;
  private loadingGeneration = 0;
  private violations: number[] = [];
  private losses: number[] = [];

  constructor(deps: ViewerEmbedOptions) {
    this.deps = deps;
  }

  snapshot(): ViewerEmbedSnapshot {
    return { phase: this.phase, message: this.message, embed: this.embed };
  }

  open(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (this.currentRun) return this.currentRun;
    const epoch = this.epoch;
    const run = this.runOpen(epoch).finally(() => {
      if (this.currentRun === run) this.currentRun = null;
    });
    this.currentRun = run;
    return run;
  }

  async poll(): Promise<void> {
    if (this.disposed || this.polling || this.currentRun) return;
    this.polling = true;
    try {
      const id = this.embed;
      if (id === undefined) return;
      let state: ViewerEmbedState;
      try {
        state = this.deps.host.state(id);
      } catch {
        await this.reopenAfterLoss(id);
        return;
      }
      if (!state || state.status === "closed") {
        await this.reopenAfterLoss(id);
        return;
      }
      const url = typeof state.url === "string" ? state.url : "";
      const loading = this.phase === "opening" || this.phase === "loading" || state.status === "loading";
      const allowed = this.isAllowedUrl(url, loading);
      if (!allowed) {
        if (this.tooMany(this.violations)) {
          const current = this.embed;
          this.closeEmbed(current);
          this.update("error", EMBED_LEFT_ERROR, undefined);
          return;
        }
        await this.open();
        return;
      }
      if (state.status === "error" || state.status === "unavailable") {
        this.update("error", EMBED_LOAD_ERROR, this.embed);
        return;
      }
      let ignored = false;
      let marker: Marker = { state: undefined, artifact: undefined, open: undefined };
      try {
        const raw = await this.deps.host.eval(id, EVAL_SCRIPT);
        marker = parseMarker(raw) ?? marker;
      } catch {
        ignored = true;
      }
      if (this.disposed || this.currentRun || this.embed !== id) return;
      if (!ignored) {
        const target = safeOpenUrl(marker.open);
        if (target) {
          try {
            this.deps.openExternal(target);
          } catch {}
        }
      }
      if (ignored) {
        this.checkTimeout();
        return;
      }
      if (marker.state === "ready" && marker.artifact === this.deps.artifactId) {
        this.loginRetried = false;
        this.update("ready", "", this.embed);
        return;
      }
      if (state.loading && marker.state !== undefined && marker.state !== "pending") {
        this.checkTimeout();
        return;
      }
      if (marker.state === "login") {
        if (this.hasCredential && !this.loginRetried) {
          this.loginRetried = true;
          await this.open();
          return;
        }
        this.update("login", "", this.embed);
        return;
      }
      if (marker.state === "missing") {
        this.update("missing", "", this.embed);
        return;
      }
      if (marker.state === "denied") {
        this.update("denied", "", this.embed);
        return;
      }
      if (marker.state === "error") {
        this.update("error", EMBED_LOAD_ERROR, this.embed);
        return;
      }
      if (this.phase === "loading" && this.loadingSince !== undefined) {
        if (this.checkTimeout()) return;
        this.update("loading", "", this.embed);
        return;
      }
      if (this.phase === "ready") this.enterLoading(this.embed);
    } finally {
      this.polling = false;
    }
  }

  async reload(): Promise<void> {
    if (this.disposed) return;
    if (this.phase === "ready" && this.embed !== undefined) {
      try {
        this.deps.host.reload(this.embed);
        return;
      } catch {
        const current = this.embed;
        this.closeEmbed(current);
        this.update("opening", "", undefined);
      }
    }
    await this.open();
  }

  close(): void {
    if (this.disposed) return;
    this.epoch += 1;
    this.currentRun = null;
    const current = this.embed;
    this.closeEmbed(current);
    this.hasCredential = false;
    this.loginRetried = false;
    this.violations = [];
    this.losses = [];
    this.update("idle", "", undefined);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.epoch += 1;
    this.currentRun = null;
    const current = this.embed;
    this.closeEmbed(current);
    this.hasCredential = false;
    this.loginRetried = false;
    this.violations = [];
    this.losses = [];
    this.update("idle", "", undefined);
  }

  private async runOpen(epoch: number): Promise<void> {
    this.update("opening", "", this.embed);
    let result: ViewerEmbedUrlResult;
    try {
      result = await this.deps.embedUrl();
    } catch {
      if (epoch !== this.epoch || this.disposed) return;
      this.update("error", EMBED_LOAD_ERROR, this.embed);
      return;
    }
    if (epoch !== this.epoch || this.disposed) return;
    if ("error" in result) {
      if (result.error === "login") {
        this.hasCredential = false;
        this.update("login", "", this.embed);
      } else {
        this.update("error", result.message, this.embed);
      }
      return;
    }
    this.hasCredential = true;
    const existing = this.embed;
    if (existing !== undefined) {
      try {
        this.deps.host.navigate(existing, result.url);
        if (epoch !== this.epoch || this.disposed) return;
        this.enterLoading(existing);
        return;
      } catch {
        this.closeEmbed(existing);
        if (epoch !== this.epoch || this.disposed) return;
        this.update("opening", "", undefined);
      }
    }
    let created: string;
    try {
      created = await this.deps.host.create(result.url);
    } catch {
      if (epoch !== this.epoch || this.disposed) return;
      this.update("error", EMBED_LOAD_ERROR, undefined);
      return;
    }
    if (epoch !== this.epoch || this.disposed) {
      this.closeEmbed(created);
      return;
    }
    this.enterLoading(created);
  }

  private async reopenAfterLoss(id: string): Promise<void> {
    if (this.disposed || this.embed !== id) return;
    if (this.phase !== "loading" && this.phase !== "ready") {
      this.update(this.phase, this.message, undefined);
      return;
    }
    if (this.tooMany(this.losses)) {
      this.update("error", EMBED_LOAD_ERROR, undefined);
      return;
    }
    this.embed = undefined;
    await this.open();
  }

  private tooMany(times: number[]): boolean {
    const at = this.deps.now();
    while (times[0] !== undefined && at - times[0] >= LEFT_WINDOW_MS) times.shift();
    times.push(at);
    return times.length >= LEFT_LIMIT;
  }

  private enterLoading(nextEmbed: string | undefined): void {
    if (this.phase !== "loading" || this.loadingSince === undefined) {
      this.loadingSince = this.deps.now();
      this.loadingGeneration += 1;
      const generation = this.loadingGeneration;
      this.update("loading", "", nextEmbed);
      void this.deps
        .wait(LOADING_TIMEOUT_SECONDS)
        .then(() => {
          if (this.disposed || generation !== this.loadingGeneration) return;
          if (this.phase !== "loading" || this.loadingSince === undefined) return;
          if (this.deps.now() - this.loadingSince < LOADING_TIMEOUT_SECONDS * 1000) return;
          this.update("error", EMBED_TIMEOUT_ERROR, this.embed);
        })
        .catch(() => {});
      return;
    }
    this.update("loading", "", nextEmbed);
  }

  private checkTimeout(): boolean {
    if (
      this.phase === "loading" &&
      this.loadingSince !== undefined &&
      this.deps.now() - this.loadingSince >= LOADING_TIMEOUT_SECONDS * 1000
    ) {
      this.update("error", EMBED_TIMEOUT_ERROR, this.embed);
      return true;
    }
    return false;
  }

  private update(phase: ViewerEmbedPhase, message: string, embed: string | undefined): void {
    if (phase !== "loading") {
      this.loadingGeneration += 1;
      this.loadingSince = undefined;
    }
    if (phase === this.phase && message === this.message && embed === this.embed) return;
    this.phase = phase;
    this.message = message;
    this.embed = embed;
    this.deps.changed();
  }

  private closeEmbed(id: string | undefined): void {
    if (id === undefined) return;
    try {
      this.deps.host.close(id);
    } catch {}
  }

  private isAllowedUrl(value: string, loading: boolean): boolean {
    if (loading && (value === "" || value === "about:blank")) return true;
    try {
      const url = new URL(value);
      const base = new URL(this.deps.base);
      if (url.origin !== base.origin) return false;
      return url.pathname === `/artifact/${this.deps.artifactId}` || url.pathname === "/api/viewer/exchange";
    } catch {
      return false;
    }
  }
}
