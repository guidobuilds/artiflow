import type { Association, AssociationEvent } from "@artiflow/plugin-core/association-list";
import { DisplayedArtifacts, type PanelTab } from "../gui-display.ts";
import { recentWrite } from "../gui-tab-model.ts";

export const LOAD_ERROR = "Unable to load associated artifacts.";

export class SessionPanels {
  private readonly displayed: DisplayedArtifacts;
  private readonly errors = new Map<string, string>();
  private readonly opened = new Map<string, Map<string, string>>();
  private readonly requests = new Map<string, number>();
  private readonly changed: (() => void) | undefined;
  private revision = 0;

  constructor(list: (sessionID: string) => Promise<readonly Association[]>, changed?: () => void) {
    this.changed = changed;
    this.displayed = new DisplayedArtifacts(list, () => this.bump());
  }

  version(): number {
    return this.revision;
  }

  entries(sessionId: string): readonly Association[] {
    return this.displayed.entries(sessionId);
  }

  error(sessionId: string): string {
    return this.errors.get(sessionId) ?? "";
  }

  tabs(sessionId: string, open: readonly string[]): PanelTab[] {
    return this.displayed.tabs(sessionId, open);
  }

  close(sessionId: string, instance: string): void {
    if (this.displayed.close(sessionId, instance)) this.bump();
  }

  written(sessionId: string, event: AssociationEvent): boolean {
    const alreadyOpen = this.displayed.written(sessionId, event);
    this.advance(sessionId);
    this.setError(sessionId, "");
    return alreadyOpen;
  }

  async refresh(sessionId: string): Promise<void> {
    const request = this.advance(sessionId);
    try {
      await this.displayed.refresh(sessionId, sessionId);
      if (this.requests.get(sessionId) !== request) return;
      this.setError(sessionId, "");
    } catch {
      if (this.requests.get(sessionId) !== request) return;
      this.setError(sessionId, LOAD_ERROR);
    }
  }

  openedAt(sessionId: string, artifactId: string): string | undefined {
    return this.opened.get(sessionId)?.get(artifactId);
  }

  markOpened(sessionId: string, artifactId: string, at: string): void {
    let seen = this.opened.get(sessionId);
    if (!seen) {
      seen = new Map();
      this.opened.set(sessionId, seen);
    }
    if (seen.get(artifactId) === at) return;
    seen.set(artifactId, at);
    this.bump();
  }

  isRecent(sessionId: string, row: Association, now = Date.now()): boolean {
    return recentWrite(row, this.openedAt(sessionId, row.artifactId), now);
  }

  private advance(sessionId: string): number {
    const request = (this.requests.get(sessionId) ?? 0) + 1;
    this.requests.set(sessionId, request);
    return request;
  }

  private setError(sessionId: string, text: string): void {
    const current = this.errors.get(sessionId) ?? "";
    if (current === text) return;
    if (text) this.errors.set(sessionId, text);
    else this.errors.delete(sessionId);
    this.bump();
  }

  private bump(): void {
    this.revision += 1;
    this.changed?.();
  }
}
