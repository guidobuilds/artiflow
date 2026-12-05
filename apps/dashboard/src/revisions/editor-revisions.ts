import { isArtifactKind, type ArtifactKind } from "@artiflow/domain/kinds";

import { compareRevisionsAllowed } from "./revision-access.ts";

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
  comments: "editable" | "read-only";
  compare: boolean;
  restore: boolean;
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
    comments: writable ? "editable" : "read-only",
    compare: compareRevisionsAllowed(input.kind),
    restore: input.canEdit && pinned,
  };
}
