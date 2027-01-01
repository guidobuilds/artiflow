import type { AssociationEvent } from "@artiflow/plugin-core/association-list";
import { PANEL_WAIT_MS } from "../association-open.ts";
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
  routed?: (sessionID: string) => boolean;
  panels: SessionPanels;
  refresh: (session: WrittenSession) => void;
  openTab: (session: WrittenSession, artifactId: string, mode: "background" | "select") => void;
  toast: (title: string) => void;
  opened: (directory: string, input: OpenedInput) => Promise<{ accepted: boolean }>;
  canEmbed: () => boolean;
  reloadViewer?: (session: WrittenSession, artifactId: string) => void;
  ready?: (session: WrittenSession, artifactId: string) => boolean;
  wait?: (seconds: number) => Promise<unknown>;
  now?: () => number;
}

const WAIT_STEP_SECONDS = 0.1;
const MAX_WAIT_STEPS = Math.ceil(PANEL_WAIT_MS / (WAIT_STEP_SECONDS * 1000));

export function createWrittenHandler(options: WrittenHandlerOptions) {
  const { panels, refresh, openTab, toast } = options;
  const routed = options.routed ?? (() => true);
  const reloadViewer = options.reloadViewer ?? (() => {});
  const ready = options.ready ?? (() => true);
  const wait = options.wait ?? (async () => {});
  const now = options.now ?? Date.now;
  const record = (session: WrittenSession, event: AssociationEvent) => {
    const alreadyOpen = panels.written(session.id, event);
    refresh(session);
    return alreadyOpen;
  };
  const presentBackground = (session: WrittenSession, event: AssociationEvent) => {
    const alreadyOpen = record(session, event);
    if (alreadyOpen) reloadViewer(session, event.artifactId);
    else openTab(session, event.artifactId, "background");
    toast(`Artiflow: artifact ${event.action}`);
  };
  const confirm = async (session: WrittenSession, input: Extract<OpenedInput, { phase: "panel" | "failed" }>) => {
    try {
      await options.opened(session.directory, input);
    } catch {}
  };
  const waitForPanel = async (session: WrittenSession, artifactId: string): Promise<boolean> => {
    const start = now();
    let steps = 0;
    while (!ready(session, artifactId)) {
      if (now() - start >= PANEL_WAIT_MS || steps >= MAX_WAIT_STEPS) return false;
      try {
        await wait(WAIT_STEP_SECONDS);
      } catch {
        return false;
      }
      steps += 1;
    }
    return true;
  };
  return async (data: WrittenEvent): Promise<void> => {
    const session = options.session(data.sessionID);
    if (!session || session.serverId !== "local") return;
    const { requestId: _requestId, ...event } = data;
    if (!data.requestId || !options.canEmbed() || !routed(data.sessionID)) {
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
    const alreadyOpen = record(session, event);
    openTab(session, event.artifactId, "select");
    if (alreadyOpen) reloadViewer(session, event.artifactId);
    const visible = await waitForPanel(session, event.artifactId);
    await confirm(
      session,
      visible
        ? {
            requestId: data.requestId,
            sessionID: data.sessionID,
            artifactId: event.artifactId,
            phase: "panel",
            panel: "visible",
          }
        : {
            requestId: data.requestId,
            sessionID: data.sessionID,
            artifactId: event.artifactId,
            phase: "failed",
          },
    );
  };
}
