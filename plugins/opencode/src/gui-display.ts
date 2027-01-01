import { reduceAssociations, type Association, type AssociationEvent } from "@artiflow/plugin-core/association-list";
import { artifactIcon } from "./gui-tab-model.ts";

export interface PanelTab {
  instance: string;
  title: string;
  icon?: ReturnType<typeof artifactIcon>;
  pinned?: boolean;
  missing?: boolean;
  draggable?: boolean;
  fallback?: boolean;
}

export const artifactTabId = (artifactId: string) => `artifact:${artifactId}`;
export const artifactIdFromTab = (id: string) =>
  id.startsWith("artifact:") && id.length > 9 ? id.slice(9) : undefined;
export const embedKey = (sessionKey: string, tabId: string) => JSON.stringify([sessionKey, tabId]);

const INDEX_TAB: PanelTab = {
  instance: "index",
  title: "Artifacts",
  pinned: true,
  draggable: false,
  fallback: true,
};

export class DisplayedArtifacts {
  private readonly associations = new Map<string, readonly Association[]>();
  private readonly open = new Map<string, Set<string>>();
  private readonly requests = new Map<string, number>();
  private readonly cachedTabs = new Map<string, Map<string, PanelTab>>();

  private readonly list: (sessionID: string) => Promise<readonly Association[]>;
  private readonly changed: () => void;

  constructor(list: (sessionID: string) => Promise<readonly Association[]>, changed: () => void) {
    this.list = list;
    this.changed = changed;
  }

  entries(key: string): readonly Association[] {
    return this.associations.get(key) ?? [];
  }

  isOpen(key: string, artifactId: string): boolean {
    return this.open.get(key)?.has(artifactTabId(artifactId)) ?? false;
  }

  tabs(key: string, ids: readonly string[]): PanelTab[] {
    this.open.set(key, new Set(ids));
    let cache = this.cachedTabs.get(key);
    if (!cache) {
      cache = new Map();
      this.cachedTabs.set(key, cache);
    }
    const result = [INDEX_TAB];
    for (const id of ids) {
      const artifactId = artifactIdFromTab(id);
      if (!artifactId) continue;
      const entry = this.entries(key).find((row) => row.artifactId === artifactId);
      const title = entry?.title ?? artifactId.slice(0, 8);
      const icon = artifactIcon(entry?.kind);
      const missing = !entry;
      const previous = cache.get(id);
      if (!previous || previous.title !== title || previous.missing !== missing || previous.icon !== icon) {
        const tab: PanelTab = { instance: id, title, icon, missing };
        cache.set(id, tab);
      }
      result.push(cache.get(id)!);
    }
    return result;
  }

  close(key: string, id: string): boolean {
    return this.open.get(key)?.delete(id) ?? false;
  }

  written(key: string, event: AssociationEvent): boolean {
    const alreadyOpen = this.isOpen(key, event.artifactId);
    this.advance(key);
    this.associations.set(key, reduceAssociations(this.entries(key), { ...event, at: new Date().toISOString() }));
    this.changed();
    return alreadyOpen;
  }

  async refresh(key: string, sessionID: string): Promise<void> {
    const request = this.advance(key);
    const entries = await this.list(sessionID);
    if (this.requests.get(key) !== request) return;
    this.associations.set(key, entries);
    this.changed();
  }

  private advance(key: string): number {
    const request = (this.requests.get(key) ?? 0) + 1;
    this.requests.set(key, request);
    return request;
  }
}
