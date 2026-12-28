import { manageRequest, type ManageResult } from "../lib/auth-client.ts";

export type Version = { id: string; number: number; createdAt: string };
export type RestoredVersion = { revisionId: string; revisionNumber: number; seq?: number };
export type RestoreSurface = "document" | "design";

const path = (id: string) => `/api/artifacts/${encodeURIComponent(id)}`;
const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const positive = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value > 0;
const sequence = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0;

export function parseVersions(body: unknown): Version[] | null {
  if (!record(body) || !Array.isArray(body.revisions)) return null;
  const rows = body.revisions.map((row): Version | null =>
    record(row) &&
    typeof row.id === "string" &&
    row.id !== "" &&
    positive(row.revisionNumber) &&
    typeof row.createdAt === "string" &&
    row.createdAt !== ""
      ? { id: row.id, number: row.revisionNumber, createdAt: row.createdAt }
      : null,
  );
  if (!rows.every((row) => row !== null)) return null;
  return (rows as Version[]).sort((a, b) => {
    const left = Date.parse(a.createdAt);
    const right = Date.parse(b.createdAt);
    if (Number.isFinite(left) && Number.isFinite(right)) return right - left;
    if (Number.isFinite(left)) return -1;
    if (Number.isFinite(right)) return 1;
    return 0;
  });
}

export const listRevisions = (artifactId: string): Promise<ManageResult<Version[]>> =>
  manageRequest(`${path(artifactId)}/revisions`, "GET", parseVersions);

const parseRestored = (body: unknown): RestoredVersion | null =>
  record(body) && typeof body.revisionId === "string" && body.revisionId !== "" && positive(body.revisionNumber)
    ? {
        revisionId: body.revisionId,
        revisionNumber: body.revisionNumber,
        ...(sequence(body.seq) ? { seq: body.seq } : {}),
      }
    : null;

export async function restoreRevision(input: {
  artifactId: string;
  revisionId: string;
  expectedRevisionId: string | null;
  tabId?: string;
}): Promise<ManageResult<RestoredVersion>> {
  return manageRequest(
    `${path(input.artifactId)}/revisions/${encodeURIComponent(input.revisionId)}/restore`,
    "POST",
    parseRestored,
    {
      ...(input.expectedRevisionId === null ? {} : { expectedRevisionId: input.expectedRevisionId }),
      ...(input.tabId === undefined ? {} : { tabId: input.tabId }),
    },
  );
}

export function restoreErrorMessage(code: string | undefined, surface: RestoreSurface = "design"): string {
  if (code === "concurrent_edit")
    return surface === "document"
      ? "This document changed since you opened it. Reload the page, then restore again."
      : "Someone published while you were deciding, so this restore was refused. You are being taken to the version that is current now.";
  if (code === "restore_pending_changes")
    return surface === "document"
      ? "This document has edits that are not published yet. Restoring now would discard them, so nothing changed. Publish the document, then restore."
      : "This design has unpublished draft changes, so a restore would discard them. Publish or reset the draft first.";
  if (code === "revision_not_found") return "That version is not in this artifact's history.";
  return "Could not restore that version.";
}
