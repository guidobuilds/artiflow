import { manageRequest, type ManageResult } from "../auth-client.ts";
import { parseRevisionDocument, type RevisionDocument } from "./editor-revisions.ts";

export const revisionDocumentPath = (id: string, revision: string): string =>
  `/api/artifacts/${encodeURIComponent(id)}/document?revision=${encodeURIComponent(revision)}`;

export const getRevisionDocument = (id: string, revision: string): Promise<ManageResult<RevisionDocument>> =>
  manageRequest(revisionDocumentPath(id, revision), "GET", parseRevisionDocument);
