import { editsDocumentInApp, isArtifactKind, type ArtifactKind } from "@artiflow/domain/kinds";
import { validateDocV2State, type DocV2State } from "@artiflow/domain/doc-v2";

import { manageRequest, type LocationTarget } from "./auth-client.ts";
import { openSurfaceHref, openSurfaceOf } from "./library-access.ts";
import type { ArtifactAccess } from "@artiflow/domain/comment-permissions";

import type { ArtifactCapabilities, DetailWire } from "./lib/editor-freshness.ts";

export type Document = {
  artifactId: string;
  title: string;
  kind: ArtifactKind;
  revisionId: string | null;
  revisionNumber: number;
  text: string;
  seq?: number;
  publishedSeq?: number;
};
export type DocumentV2 = {
  formatVersion: 2;
  schemaVersion: 1;
  artifactId: string;
  title: string;
  kind: ArtifactKind;
  revisionId: string | null;
  revisionNumber: number;
  seq?: number;
  publishedSeq?: number;
  doc: DocV2State;
  protectedNodes: string[];
  readOnly?: boolean;
};
export type AnyDocument = Document | DocumentV2;
export const isDocV2Document = (document: AnyDocument): document is DocumentV2 =>
  "formatVersion" in document && document.formatVersion === 2;
export type SavedRevision = { revisionId: string; revisionNumber: number; seq?: number };
const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const positive = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value > 0;
const sequence = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0;
const documentRevisionOf = (body: unknown): { revisionId: string | null; revisionNumber: number } | null =>
  record(body) &&
  (body.revisionId === null || (typeof body.revisionId === "string" && body.revisionId !== "")) &&
  sequence(body.revisionNumber)
    ? { revisionId: body.revisionId, revisionNumber: body.revisionNumber }
    : null;
const saved = (body: unknown): SavedRevision | null =>
  record(body) && typeof body.revisionId === "string" && body.revisionId !== "" && positive(body.revisionNumber)
    ? {
        revisionId: body.revisionId,
        revisionNumber: body.revisionNumber,
        ...(sequence(body.seq) ? { seq: body.seq } : {}),
      }
    : null;
const path = (id: string) => `/api/artifacts/${encodeURIComponent(id)}`;
const tabQuery = (tabId: string | undefined): string =>
  tabId === undefined ? "" : `?tabId=${encodeURIComponent(tabId)}`;
const tabBody = (tabId: string | undefined): { tabId?: string } => (tabId === undefined ? {} : { tabId });
const revisionGuard = (expectedRevisionId: string | null): { expectedRevisionId?: string } =>
  expectedRevisionId === null ? {} : { expectedRevisionId };

const editableKind = (value: unknown): ArtifactKind | null => {
  const kind = typeof value === "string" ? value : "";
  return isArtifactKind(kind) && editsDocumentInApp(kind) ? kind : null;
};

const capabilitiesOf = (value: unknown): ArtifactCapabilities | null =>
  record(value) && typeof value.share === "boolean" && typeof value.delete === "boolean"
    ? { share: value.share, delete: value.delete }
    : null;

const roleOf = (value: unknown): ArtifactAccess | null =>
  value === "owner" || value === "editor" || value === "commenter" || value === "reader" ? value : null;

export function artifactRoleOf(detail: DetailWire): ArtifactAccess {
  if (detail.access !== undefined) return detail.access;
  if (detail.capabilities?.share === true) return "owner";
  if (detail.canEdit === true) return "editor";
  return "reader";
}

const stringList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];

const parseDocumentV2 = (body: Record<string, unknown>): DocumentV2 | null => {
  const revision = documentRevisionOf(body);
  const kind = editableKind(body.kind);
  if (
    revision === null ||
    kind === null ||
    body.formatVersion !== 2 ||
    body.schemaVersion !== 1 ||
    typeof body.artifactId !== "string"
  )
    return null;
  if (body.title !== null && typeof body.title !== "string") return null;
  const rawDoc = body.doc;
  const stateCandidate =
    record(rawDoc) && rawDoc.formatVersion === 2 && rawDoc.kind === "doc" && "doc" in rawDoc
      ? rawDoc
      : { formatVersion: 2, kind: "doc", doc: rawDoc };
  const validated = validateDocV2State(stateCandidate);
  if (!validated.ok) return null;
  const readOnly = body.readOnly === true;
  const publishedSeq = readOnly && body.publishedSeq === undefined ? 0 : body.publishedSeq;
  const seq = readOnly && body.seq === undefined ? publishedSeq : body.seq;
  if (!sequence(seq) || !sequence(publishedSeq)) return null;
  return {
    ...revision,
    formatVersion: 2,
    schemaVersion: 1,
    kind,
    artifactId: body.artifactId,
    title: body.title || "Untitled document",
    seq,
    publishedSeq,
    doc: validated.value,
    protectedNodes: stringList(body.protectedNodes),
    ...(readOnly ? { readOnly: true } : {}),
  };
};

export const getDocument = (id: string, tabId?: string) =>
  manageRequest<AnyDocument>(`${path(id)}/document${tabQuery(tabId)}`, "GET", (body) => {
    if (!record(body)) return null;
    const documentV2 = parseDocumentV2(body);
    if (documentV2 !== null) return documentV2;
    const revision = documentRevisionOf(body);
    const kind = editableKind(body.kind);
    const readOnly = body.readOnly === true;
    const publishedSeq = readOnly && body.publishedSeq === undefined ? 0 : body.publishedSeq;
    const seq = readOnly && body.seq === undefined ? publishedSeq : body.seq;
    return revision &&
      kind !== null &&
      typeof body.artifactId === "string" &&
      (body.title === null || typeof body.title === "string") &&
      typeof body.text === "string" &&
      sequence(seq) &&
      sequence(publishedSeq)
      ? {
          ...revision,
          kind,
          artifactId: body.artifactId,
          title: body.title || "Untitled document",
          text: body.text,
          seq,
          publishedSeq,
        }
      : null;
  });
export const getArtifactDetail = (id: string) =>
  manageRequest<DetailWire>(path(id), "GET", (body) => {
    if (!record(body) || typeof body.id !== "string" || body.id === "") return null;
    const title = typeof body.title === "string" && body.title !== "" ? body.title : null;
    const kind = typeof body.kind === "string" && body.kind !== "" ? body.kind : undefined;
    const capabilities = capabilitiesOf(body.capabilities);
    const canEdit = body.canEdit !== false;
    const access = roleOf(body.access);
    if (body.revision === null)
      return {
        id: body.id,
        title,
        ...(kind === undefined ? {} : { kind }),
        revision: null,
        canEdit,
        capabilities,
        ...(access === null ? {} : { access }),
      };
    const revision = record(body.revision) ? body.revision : null;
    return revision &&
      typeof revision.id === "string" &&
      revision.id !== "" &&
      positive(revision.revisionNumber) &&
      typeof revision.sha256 === "string" &&
      revision.sha256 !== "" &&
      typeof revision.sizeBytes === "number"
      ? {
          id: body.id,
          title,
          ...(kind === undefined ? {} : { kind }),
          revision: {
            id: revision.id,
            revisionNumber: revision.revisionNumber,
            sha256: revision.sha256,
            sizeBytes: revision.sizeBytes,
          },
          canEdit,
          capabilities,
          ...(access === null ? {} : { access }),
        }
      : null;
  });
export const saveDocument = (
  id: string,
  text: string,
  expectedRevisionId: string | null,
  expectedSeq?: number,
  tabId?: string,
) =>
  manageRequest(
    `${path(id)}/document`,
    "PUT",
    saved,
    expectedSeq === undefined
      ? { text, ...revisionGuard(expectedRevisionId), ...tabBody(tabId) }
      : { text, expectedSeq, ...tabBody(tabId) },
  );

export async function openArtifact(
  artifact: { id: string; viewerHref: string; kind: string },
  target: LocationTarget,
): Promise<void> {
  const surface = openSurfaceOf(artifact.kind);
  const href = openSurfaceHref(artifact.kind, artifact.id);
  if (surface === "viewer" || href === null) {
    target.assign(artifact.viewerHref);
    return;
  }
  if (surface === "canvas" || surface === "deck" || surface === "view") {
    target.assign(href);
    return;
  }
  const document = await getDocument(artifact.id);
  const readable = document.ok && (isDocV2Document(document.value) || typeof document.value.text === "string");
  target.assign(readable ? href : artifact.viewerHref);
}
