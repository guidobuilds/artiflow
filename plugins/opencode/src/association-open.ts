import type { AssociationEvent } from "@artiflow/plugin-core/associations";

export interface AssociationOpenOptions {
  isGuiAttached: () => boolean;
  emitEvent: (event: AssociationEvent) => Promise<void>;
  openExternal: (url: string) => Promise<void>;
  viewerUrl: (artifactId: string) => string;
}

export type AssociationOpenMode = "gui" | "browser" | "none";

export function createAssociationOpener(
  options: AssociationOpenOptions,
): (event: AssociationEvent) => Promise<AssociationOpenMode> {
  return async (event) => {
    if (options.isGuiAttached()) {
      try {
        await options.emitEvent(event);
        return "gui";
      } catch {}
    } else {
      await options.emitEvent(event).catch(() => {});
    }
    if (event.action !== "created") return "none";
    try {
      await options.openExternal(options.viewerUrl(event.artifactId));
    } catch {}
    return "browser";
  };
}
