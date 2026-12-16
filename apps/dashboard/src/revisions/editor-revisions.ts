import { artifactControlsOf } from "@artiflow/domain/artifact-controls";
import type { ArtifactAccess } from "@artiflow/domain/comment-permissions";
import { isArtifactKind, type ArtifactKind } from "@artiflow/domain/kinds";

export type RevisionDocument = {
  artifactId: string;
  title: string;
  kind: ArtifactKind;
  revisionId: string;
  revisionNumber: number;
  text: string;
};

export type EditorRevisionMode = {
  pinned: boolean;
  readOnly: boolean;
  autosave: boolean;
  collab: boolean;
};

export const REVISION_NOT_FOUND_CODE = "revision_not_found";

const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const positive = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value > 0;

export function parseRevisionDocument(body: unknown): RevisionDocument | null {
  if (!record(body)) return null;
  if (typeof body.artifactId !== "string" || body.artifactId === "") return null;
  if (typeof body.revisionId !== "string" || body.revisionId === "") return null;
  if (!positive(body.revisionNumber)) return null;
  if (typeof body.kind !== "string" || !isArtifactKind(body.kind)) return null;
  if (typeof body.text !== "string") return null;
  if (body.readOnly !== true) return null;
  return {
    artifactId: body.artifactId,
    title: typeof body.title === "string" && body.title !== "" ? body.title : "Untitled document",
    kind: body.kind,
    revisionId: body.revisionId,
    revisionNumber: body.revisionNumber,
    text: body.text,
  };
}

export function editorRevisionMode(input: {
  kind: string;
  canEdit: boolean;
  pinnedRevision: string | null;
}): EditorRevisionMode {
  const pinned = input.pinnedRevision !== null;
  const writable = input.canEdit && !pinned;
  return {
    pinned,
    readOnly: !writable,
    autosave: writable,
    collab: writable,
  };
}

export type EditorWriteState = { readonly status: string; readonly code?: string };

export const permissionRefusedOf = (state: EditorWriteState, notice: { readonly reason: string } | null): boolean =>
  state.status === "readonly" || notice?.reason === "refused";

export const editorRoleOffersEditing = (role: ArtifactAccess): boolean =>
  artifactControlsOf({
    access: role,
    artifact: "markdown",
    entry: "app",
    phase: "ready",
    playing: false,
    agentWorking: false,
    step: null,
    fixedWidth: false,
  }).edit.kind !== "absent";

export const editRefusedOf = (state: EditorWriteState, role: ArtifactAccess): boolean =>
  state.status === "conflict" ||
  state.status === "restoring" ||
  state.code === "reload_required" ||
  (state.status === "readonly" && editorRoleOffersEditing(role));

export const permissionRereadOnce = (read: () => void): (() => void) => {
  let requested = false;
  return () => {
    if (requested) return;
    requested = true;
    read();
  };
};

export function restoreExpectedRevisionOf(input: {
  pinned: boolean;
  collaborative: boolean;
  hasLocalSession: boolean;
  currentRevisionId: string | null;
  knownRevisionId: string | null;
}): string | null {
  if (input.pinned) return input.currentRevisionId ?? input.knownRevisionId;
  if (input.collaborative || input.hasLocalSession) return input.knownRevisionId;
  return input.currentRevisionId ?? input.knownRevisionId;
}

export function activeDocumentCollab<T extends { tabId: string }>(input: {
  collaborative: boolean;
  collab: T | null;
  tabId: string;
}): T | null {
  return input.collaborative && input.collab !== null && input.collab.tabId === input.tabId ? input.collab : null;
}

export function documentRestoreBlockedReason(input: { busy: boolean; reloadRequired: boolean }): string | null {
  if (input.busy) return "One moment";
  if (input.reloadRequired) return "Reload the page first";
  return null;
}

export function restoredDocumentState<T extends { revisionId: string | null; revisionNumber: number }>(
  state: T,
  restored: { revisionId: string; revisionNumber: number },
): T {
  return { ...state, revisionId: restored.revisionId, revisionNumber: restored.revisionNumber };
}

export function documentRevisionNumberOf(input: {
  pinned: boolean;
  initial: number;
  reported: number | null | undefined;
  current: number | null | undefined;
}): number {
  if (input.pinned) return input.reported ?? input.initial;
  return Math.max(input.initial, input.reported ?? 0, input.current ?? 0);
}
