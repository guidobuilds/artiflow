import type { AssociationEvent } from "@artiflow/plugin-core/associations";

export type AssociationOpenMode = "gui" | "browser" | "none";
export type AssociationOpenPhase = "opening" | "panel" | "failed";
export type AssociationPanelState = "open" | "active" | "visible";

const CONFIRM_TIMEOUT_MS = 1_500;
const PANEL_TIMEOUT_MS = 10_000;
export const PANEL_WAIT_MS = 2_000;
const PRESENCE_TTL_MS = 45_000;
const MAX_ATTEMPTS = 200;

export interface AssociationOpenOptions {
  emitEvent: (event: AssociationEvent, requestId?: string) => Promise<void>;
  openExternal: (url: string) => Promise<void>;
  viewerUrl: (artifactId: string) => string;
  confirmationTimeoutMs?: number;
  panelTimeoutMs?: number;
  presenceTtlMs?: number;
  maxAttempts?: number;
  now?: () => number;
  schedule?: (callback: () => void, ms: number) => () => void;
}

export interface AssociationAttachInput {
  attached: boolean;
  clientId?: string;
}

export interface AssociationConfirmation {
  requestId: string;
  clientId: string;
  sessionID: string;
  artifactId: string;
  phase: AssociationOpenPhase;
  panel?: AssociationPanelState;
}

export interface AssociationOpener {
  (event: AssociationEvent, method?: string): Promise<AssociationOpenMode>;
  attached(input: AssociationAttachInput): { attached: boolean };
  confirm(input: AssociationConfirmation): { accepted: boolean };
  isGuiAttached(): boolean;
  dispose(): void;
}

const shouldOpenInPlugin = (event: AssociationEvent, method?: string): boolean =>
  method === "generation_start" && event.action === "created" && (event.kind === "markdown" || event.kind === "canvas");

const defaultSchedule = (callback: () => void, ms: number): (() => void) => {
  const timer = setTimeout(callback, ms);
  return () => clearTimeout(timer);
};

interface PendingOpen {
  requestId: string;
  sessionID: string;
  artifactId: string;
  claimedBy: string | undefined;
  timer: (() => void) | undefined;
  finished: boolean;
  arm(ms: number, mode: AssociationOpenMode): void;
  finish(mode: AssociationOpenMode): void;
}

export function createAssociationOpener(options: AssociationOpenOptions): AssociationOpener {
  const confirmTimeout = options.confirmationTimeoutMs ?? CONFIRM_TIMEOUT_MS;
  const panelTimeout = options.panelTimeoutMs ?? PANEL_TIMEOUT_MS;
  const presenceTtl = options.presenceTtlMs ?? PRESENCE_TTL_MS;
  const maxAttempts = options.maxAttempts ?? MAX_ATTEMPTS;
  const now = options.now ?? Date.now;
  const schedule = options.schedule ?? defaultSchedule;
  const clients = new Map<string, number>();
  const pending = new Map<string, PendingOpen>();
  const attempts = new Map<string, Promise<AssociationOpenMode>>();
  let sequence = 0;

  const prune = () => {
    const at = now();
    for (const [id, expiresAt] of clients) if (expiresAt <= at) clients.delete(id);
  };
  const isGuiAttached = () => {
    prune();
    return clients.size > 0;
  };
  const isClientAttached = (clientId: string) => {
    prune();
    return clients.has(clientId);
  };
  const openBrowser = (event: AssociationEvent) => {
    let opening: Promise<void>;
    try {
      opening = options.openExternal(options.viewerUrl(event.artifactId));
    } catch {
      return;
    }
    void opening.catch(() => undefined);
  };
  const emit = async (event: AssociationEvent, requestId?: string): Promise<boolean> => {
    try {
      await options.emitEvent(event, requestId);
      return true;
    } catch {
      return false;
    }
  };
  const legacy = async (event: AssociationEvent): Promise<AssociationOpenMode> => {
    const attached = isGuiAttached();
    if (event.action === "created") {
      if (attached) {
        if (await emit(event)) return "gui";
      } else {
        await emit(event);
      }
      openBrowser(event);
      return "browser";
    }
    if (attached) return (await emit(event)) ? "gui" : "none";
    await emit(event);
    return "none";
  };

  const opener = (async (event: AssociationEvent, method?: string): Promise<AssociationOpenMode> => {
    if (!shouldOpenInPlugin(event, method)) return legacy(event);
    const key = `${event.sessionID}\u0000${event.artifactId}`;
    const attempted = attempts.get(key);
    if (attempted) return attempted;
    const requestId = `open-${++sequence}-${now().toString(36)}`;
    const attempt = (async (): Promise<AssociationOpenMode> => {
      if (!isGuiAttached()) {
        void emit(event, requestId);
        openBrowser(event);
        return "browser";
      }
      let resolveMode!: (mode: AssociationOpenMode) => void;
      const promise = new Promise<AssociationOpenMode>((resolve) => {
        resolveMode = resolve;
      });
      const entry: PendingOpen = {
        requestId,
        sessionID: event.sessionID,
        artifactId: event.artifactId,
        claimedBy: undefined,
        timer: undefined,
        finished: false,
        arm(ms: number, mode: AssociationOpenMode) {
          entry.timer?.();
          entry.timer = schedule(() => entry.finish(mode), ms);
        },
        finish(mode: AssociationOpenMode) {
          if (entry.finished) return;
          if (mode === "browser" && entry.claimedBy !== undefined) return;
          entry.finished = true;
          entry.timer?.();
          entry.timer = undefined;
          pending.delete(requestId);
          if (mode === "browser") openBrowser(event);
          resolveMode(mode);
        },
      };
      pending.set(requestId, entry);
      entry.arm(confirmTimeout, "browser");
      void emit(event, requestId).then((ok) => {
        if (!ok) entry.finish("browser");
      });
      return promise;
    })();
    if (maxAttempts > 0) {
      if (attempts.size >= maxAttempts) {
        const oldest = attempts.keys().next().value;
        if (oldest !== undefined) attempts.delete(oldest);
      }
      attempts.set(key, attempt);
    }
    return attempt;
  }) as AssociationOpener;

  opener.attached = (input) => {
    const id = input.clientId && input.clientId.length > 0 ? input.clientId : "default";
    if (input.attached) clients.set(id, now() + presenceTtl);
    else clients.delete(id);
    const attached = isGuiAttached();
    if (!attached) for (const entry of pending.values()) entry.finish("browser");
    return { attached };
  };
  opener.confirm = (input) => {
    const entry = pending.get(input.requestId);
    if (!entry) return { accepted: false };
    if (entry.sessionID !== input.sessionID || entry.artifactId !== input.artifactId) return { accepted: false };
    if (!input.clientId || !isClientAttached(input.clientId)) return { accepted: false };
    if (entry.claimedBy === undefined) {
      if (input.phase !== "opening") return { accepted: false };
      entry.claimedBy = input.clientId;
      entry.arm(panelTimeout, "none");
      return { accepted: true };
    }
    if (entry.claimedBy !== input.clientId) return { accepted: false };
    if (input.phase === "panel") {
      if (input.panel !== "visible") return { accepted: false };
      entry.finish("gui");
      return { accepted: true };
    }
    if (input.phase === "failed") {
      entry.finish("none");
      return { accepted: true };
    }
    return { accepted: false };
  };
  opener.isGuiAttached = isGuiAttached;
  opener.dispose = () => {
    for (const entry of pending.values()) entry.finish("none");
    attempts.clear();
    clients.clear();
  };
  return opener;
}
