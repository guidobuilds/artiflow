import type { AssociationEvent } from "@artiflow/plugin-core/association-list";
import type { OpenedInput } from "./rpc.ts";
import type { SessionPanels } from "./session-panels.ts";

export interface WrittenSession {
  id: string;
  serverId: string;
  directory: string;
}

export type WrittenEvent = AssociationEvent & { requestId?: string };

export interface WrittenHandlerOptions {
  session: (sessionID: string) => WrittenSession | undefined;
  panels: SessionPanels;
  refresh: (session: WrittenSession) => void;
  openTab: (session: WrittenSession, artifactId: string, mode: "background" | "select") => void;
  toast: (title: string) => void;
  opened: (directory: string, input: OpenedInput) => Promise<{ accepted: boolean }>;
  canEmbed: () => boolean;
}

export function createWrittenHandler(options: WrittenHandlerOptions) {
  const { panels, refresh, openTab, toast } = options;
  const record = (session: WrittenSession, event: AssociationEvent) => {
    const alreadyOpen = panels.written(session.id, event);
    refresh(session);
    return alreadyOpen;
  };
  const presentBackground = (session: WrittenSession, event: AssociationEvent) => {
    const alreadyOpen = record(session, event);
    if (!alreadyOpen) openTab(session, event.artifactId, "background");
    toast(`Artiflow: artifact ${event.action}`);
  };
  return async (data: WrittenEvent): Promise<void> => {
    const session = options.session(data.sessionID);
    if (!session || session.serverId !== "local") return;
    const { requestId: _requestId, ...event } = data;
    if (!data.requestId) {
      presentBackground(session, event);
      return;
    }
    if (!options.canEmbed()) {
      presentBackground(session, event);
      return;
    }
    let accepted = false;
    try {
      const result = await options.opened(session.directory, {
        requestId: data.requestId,
        sessionID: data.sessionID,
        artifactId: event.artifactId,
        phase: "opening",
      });
      accepted = result?.accepted === true;
    } catch {
      accepted = false;
    }
    if (!accepted) {
      record(session, event);
      return;
    }
    record(session, event);
    openTab(session, event.artifactId, "select");
  };
}
