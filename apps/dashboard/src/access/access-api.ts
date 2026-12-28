import { manageRequest, type ManageResult } from "../lib/auth-client.ts";

export type ArtifactAccess = "allowed" | "denied" | "missing";
export type ArtifactAccessAnswer = { readonly access: ArtifactAccess };

const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

const parseAccess = (body: unknown): ArtifactAccessAnswer | null => {
  if (!record(body)) return null;
  return body.access === "allowed" || body.access === "denied" || body.access === "missing"
    ? { access: body.access }
    : null;
};

export const getArtifactAccess = (artifactId: string): Promise<ManageResult<ArtifactAccessAnswer>> =>
  manageRequest(`/api/artifacts/${encodeURIComponent(artifactId)}/access`, "GET", parseAccess);
