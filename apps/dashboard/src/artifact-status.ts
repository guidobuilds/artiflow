import type { IconName } from "@/components/ui/icon.tsx";
import type { ArtifactAccess } from "@artiflow/domain/comment-permissions";

import { generationPhaseLabel, isPhaseLive, type GenerationPhase } from "./generation-presence.ts";

export type ArtifactStatusAction = "retry" | "reload" | "keep" | "load" | "follow";

export type AgentStatusInput = {
  readonly phase: GenerationPhase;
  readonly following: boolean;
  readonly canFollow: boolean;
  readonly medium?: "markdown" | "canvas";
};

export type ArtifactStatus = {
  readonly state:
    | "saved"
    | "saving"
    | "unpublished"
    | "offline"
    | "failed"
    | "conflict"
    | "agent"
    | "agent-failed"
    | "agent-cancelled"
    | "agent-completed"
    | "readonly"
    | "old"
    | "loading"
    | "newer";
  readonly icon: IconName;
  readonly hot: boolean;
  readonly title: string;
  readonly text: string;
  readonly detail?: string;
  readonly actions: readonly { readonly id: ArtifactStatusAction; readonly label: string }[];
  readonly opensItself: boolean;
};

const loadingStatus = (): ArtifactStatus => ({
  state: "loading",
  icon: "refresh",
  hot: false,
  title: "Loading",
  text: "This takes a moment.",
  actions: [],
  opensItself: false,
});

const oldStatus = (version: number): ArtifactStatus => ({
  state: "old",
  icon: "eye",
  hot: false,
  title: `Read only: this is version ${version}`,
  text: "Go back to the current version to edit or comment.",
  actions: [],
  opensItself: false,
});

export const readerStatus = (): ArtifactStatus => ({
  state: "readonly",
  icon: "eye",
  hot: false,
  title: "You can view",
  text: "To comment or edit, ask the owner for another role.",
  actions: [],
  opensItself: false,
});

const commenterStatus = (): ArtifactStatus => ({
  state: "readonly",
  icon: "eye",
  hot: false,
  title: "You can view and comment",
  text: "Only editors can change it.",
  actions: [],
  opensItself: false,
});

const savedStatus = (): ArtifactStatus => ({
  state: "saved",
  icon: "check",
  hot: false,
  title: "Saved and published",
  text: "Everyone with access sees this version.",
  actions: [],
  opensItself: false,
});

const savingStatus = (): ArtifactStatus => ({
  state: "saving",
  icon: "refresh",
  hot: false,
  title: "Saving",
  text: "This takes a moment.",
  actions: [],
  opensItself: false,
});

const publishPendingStatus = (): ArtifactStatus => ({
  state: "unpublished",
  icon: "cloud",
  hot: true,
  title: "Unpublished changes",
  text: "They’ll be published automatically.",
  actions: [],
  opensItself: false,
});

const publishFailedStatus = (): ArtifactStatus => ({
  state: "unpublished",
  icon: "cloud",
  hot: true,
  title: "Unpublished changes",
  text: "Publishing failed. Your changes are saved.",
  actions: [{ id: "retry", label: "Try again" }],
  opensItself: false,
});

const offlineStatus = (retry: boolean): ArtifactStatus => ({
  state: "offline",
  icon: "offline",
  hot: true,
  title: "You’re offline",
  text: "Changes stay on this device and are sent when the connection is back.",
  actions: retry ? [{ id: "retry", label: "Try again" }] : [],
  opensItself: false,
});

const conflictStatus = (): ArtifactStatus => ({
  state: "conflict",
  icon: "alert",
  hot: true,
  title: "Someone changed the same part",
  text: "Your edits are kept here. Copy them before you reload.",
  actions: [{ id: "reload", label: "Reload" }],
  opensItself: true,
});

const artboardConflictStatus = (): ArtifactStatus => ({
  state: "conflict",
  icon: "alert",
  hot: true,
  title: "Someone changed the same part",
  text: "This artboard changed on the server. Your edit was not saved and nothing was overwritten.",
  actions: [{ id: "reload", label: "Reload" }],
  opensItself: true,
});

const decideStatus = (): ArtifactStatus => ({
  state: "conflict",
  icon: "alert",
  hot: true,
  title: "Someone changed the same part",
  text: "Saving is paused so neither version is overwritten.",
  actions: [
    { id: "keep", label: "Keep in this tab" },
    { id: "load", label: "Load from server" },
  ],
  opensItself: true,
});

const pausedStatus = (): ArtifactStatus => ({
  state: "conflict",
  icon: "alert",
  hot: true,
  title: "Saving is paused",
  text: "Your edits stay in this tab until you load the server version.",
  actions: [{ id: "load", label: "Load from server" }],
  opensItself: true,
});

const failedStatus = (): ArtifactStatus => ({
  state: "failed",
  icon: "alert",
  hot: true,
  title: "Couldn’t save",
  text: "Your change is still here. Nothing was lost.",
  actions: [
    { id: "retry", label: "Try again" },
    { id: "reload", label: "Reload" },
  ],
  opensItself: true,
});

const failedTooLargeStatus = (): ArtifactStatus => ({
  state: "failed",
  icon: "alert",
  hot: true,
  title: "Couldn’t save",
  text: "It’s too large to save (maximum 16 MiB). Make it smaller, then try again.",
  actions: [
    { id: "retry", label: "Try again" },
    { id: "reload", label: "Reload" },
  ],
  opensItself: true,
});

const failedReloadStatus = (): ArtifactStatus => ({
  state: "failed",
  icon: "alert",
  hot: true,
  title: "Couldn’t save",
  text: "The current version could not be loaded. Reload before editing again.",
  actions: [{ id: "reload", label: "Reload" }],
  opensItself: true,
});

const failedRestoreStatus = (): ArtifactStatus => ({
  state: "failed",
  icon: "alert",
  hot: true,
  title: "Couldn’t restore",
  text: "This document has edits that are not published yet. Restoring now would discard them, so nothing changed.",
  actions: [{ id: "reload", label: "Reload" }],
  opensItself: true,
});

const failedArtboardStatus = (notice: string, retry: boolean): ArtifactStatus => ({
  state: "failed",
  icon: "alert",
  hot: true,
  title: "Couldn’t save",
  text: notice,
  actions: retry ? [{ id: "retry", label: "Try again" }] : [],
  opensItself: true,
});

const newerDocumentStatus = (version: number): ArtifactStatus => ({
  state: "newer",
  icon: "alert",
  hot: true,
  title: "A newer version is available",
  text: `Your unsaved edits are kept here. Loading version ${version} discards them.`,
  actions: [{ id: "load", label: `Load version ${version}` }],
  opensItself: true,
});

const withdrawnStatus = (unsavedEdits: boolean): ArtifactStatus => ({
  state: "readonly",
  icon: "eye",
  hot: true,
  title: "You can no longer edit",
  text: unsavedEdits
    ? "Autosave is stopped. Your unsaved edits are still here. Copy them before you leave."
    : "Autosave is stopped.",
  actions: [],
  opensItself: true,
});

const liveOffStatus = (message: string): ArtifactStatus => ({
  state: "conflict",
  icon: "alert",
  hot: true,
  title: "Live editing is off",
  text: message,
  actions: [],
  opensItself: false,
});

const agentWorkingStatus = (agent: AgentStatusInput): ArtifactStatus => ({
  state: "agent",
  icon: "spark",
  hot: true,
  title: "An agent is working",
  text: "You can keep reading. What it finishes shows up right away.",
  detail: generationPhaseLabel(agent.phase, agent.medium ?? "markdown"),
  actions: agent.canFollow && !agent.following ? [{ id: "follow", label: "Follow" }] : [],
  opensItself: false,
});

const agentOutcomeStatus = (agent: AgentStatusInput): ArtifactStatus | null => {
  if (agent.phase.kind === "failed")
    return {
      state: "agent-failed",
      icon: "alert",
      hot: true,
      title: "Agent could not finish",
      text: "Check what it left before you go on.",
      actions: [],
      opensItself: false,
    };
  if (agent.phase.kind === "cancelled")
    return {
      state: "agent-cancelled",
      icon: "spark",
      hot: false,
      title: "Agent stopped",
      text: "Check what it left before you go on.",
      actions: [],
      opensItself: false,
    };
  if (agent.phase.kind === "completed")
    return {
      state: "agent-completed",
      icon: "check",
      hot: false,
      title: "Agent finished",
      text: "What it made is already here.",
      actions: [],
      opensItself: false,
    };
  return null;
};

const workingAgentStatus = (agent: AgentStatusInput | null): ArtifactStatus | null =>
  agent !== null && isPhaseLive(agent.phase) ? agentWorkingStatus(agent) : null;

const outcomeAgentStatus = (agent: AgentStatusInput | null): ArtifactStatus | null =>
  agent === null ? null : agentOutcomeStatus(agent);

const roleStatus = (role: ArtifactAccess): ArtifactStatus | null =>
  role === "reader" ? readerStatus() : role === "commenter" ? commenterStatus() : null;

export type DocumentStatusInput = {
  readonly role: ArtifactAccess;
  readonly loading: boolean;
  readonly withdrawn: boolean;
  readonly unsavedEdits: boolean;
  readonly conflict: boolean;
  readonly failure: "default" | "too_large" | "reload_required" | "restore_pending_changes" | null;
  readonly offline: boolean;
  readonly newerVersion: number | null;
  readonly liveEditingOff: string | null;
  readonly saving: boolean;
  readonly oldVersion: number | null;
  readonly agent: AgentStatusInput | null;
};

export function documentStatus(input: DocumentStatusInput): ArtifactStatus {
  if (input.loading) return loadingStatus();
  if (input.withdrawn) return withdrawnStatus(input.unsavedEdits);
  if (input.conflict) return conflictStatus();
  if (input.failure === "restore_pending_changes") return failedRestoreStatus();
  if (input.failure === "too_large") return failedTooLargeStatus();
  if (input.failure === "reload_required") return failedReloadStatus();
  if (input.failure === "default") return failedStatus();
  if (input.offline) return offlineStatus(false);
  if (input.newerVersion !== null) return newerDocumentStatus(input.newerVersion);
  if (input.liveEditingOff !== null) return liveOffStatus(input.liveEditingOff);
  if (input.saving) return savingStatus();
  if (input.oldVersion !== null) return oldStatus(input.oldVersion);
  const working = workingAgentStatus(input.agent);
  if (working !== null) return working;
  const outcome = outcomeAgentStatus(input.agent);
  if (outcome !== null) return outcome;
  return roleStatus(input.role) ?? savedStatus();
}

export type DesignStatusInput = {
  readonly role: ArtifactAccess;
  readonly loading: boolean;
  readonly withdrawn: boolean;
  readonly unsavedEdits: boolean;
  readonly conflict: boolean;
  readonly artboardConflict: boolean;
  readonly failure: "default" | "too_large" | "reload_required" | null;
  readonly artboardFailure: { readonly notice: string; readonly retry: boolean } | null;
  readonly offline: boolean;
  readonly offlineRetry: boolean;
  readonly liveEditingOff: string | null;
  readonly saving: boolean;
  readonly oldVersion: number | null;
  readonly agent: AgentStatusInput | null;
  readonly decide: boolean;
  readonly paused: boolean;
  readonly publishFailed: boolean;
  readonly publishPending: boolean;
};

export function designStatus(input: DesignStatusInput): ArtifactStatus {
  if (input.loading) return loadingStatus();
  if (input.withdrawn) return withdrawnStatus(input.unsavedEdits);
  if (input.conflict) return conflictStatus();
  if (input.artboardConflict) return artboardConflictStatus();
  if (input.decide) return decideStatus();
  if (input.paused) return pausedStatus();
  if (input.failure === "too_large") return failedTooLargeStatus();
  if (input.failure === "reload_required") return failedReloadStatus();
  if (input.failure === "default") return failedStatus();
  if (input.artboardFailure !== null)
    return failedArtboardStatus(input.artboardFailure.notice, input.artboardFailure.retry);
  if (input.offline) return offlineStatus(input.offlineRetry);
  if (input.liveEditingOff !== null) return liveOffStatus(input.liveEditingOff);
  if (input.saving) return savingStatus();
  if (input.oldVersion !== null) return oldStatus(input.oldVersion);
  const working = workingAgentStatus(input.agent);
  if (working !== null) return working;
  if (input.publishFailed) return publishFailedStatus();
  if (input.publishPending) return publishPendingStatus();
  const outcome = outcomeAgentStatus(input.agent);
  if (outcome !== null) return outcome;
  return roleStatus(input.role) ?? savedStatus();
}

export type ViewStatusInput = {
  readonly role: ArtifactAccess;
  readonly loading: boolean;
  readonly offline: boolean;
  readonly offlineRetry: boolean;
  readonly liveEditingOff: string | null;
  readonly newerText: string | null;
  readonly oldVersion: number | null;
  readonly agent: AgentStatusInput | null;
};

export function viewStatus(input: ViewStatusInput): ArtifactStatus {
  if (input.loading) return loadingStatus();
  if (input.offline) return offlineStatus(input.offlineRetry);
  if (input.newerText !== null)
    return {
      state: "newer",
      icon: "alert",
      hot: true,
      title: "A newer version is available",
      text: input.newerText,
      actions: [],
      opensItself: true,
    };
  if (input.liveEditingOff !== null) return liveOffStatus(input.liveEditingOff);
  if (input.oldVersion !== null) return oldStatus(input.oldVersion);
  const working = workingAgentStatus(input.agent);
  if (working !== null) return working;
  const outcome = outcomeAgentStatus(input.agent);
  if (outcome !== null) return outcome;
  return roleStatus(input.role) ?? savedStatus();
}
