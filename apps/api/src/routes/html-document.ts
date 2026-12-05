import { randomUUID } from "node:crypto";

import type { Context } from "hono";

import { artifactPermissions } from "@artiflow/domain/comment-permissions";
import { commentsOnTab } from "@artiflow/domain/comment-tabs";
import type { HtmlDocumentResponse } from "@artiflow/contracts/document";

import { listComments } from "../adapters/postgres/comments-repo.ts";
import type { AppDb } from "../adapters/postgres/db/client.ts";
import type { Storage } from "../adapters/storage/client.ts";
import { getRevisionBytes } from "../adapters/storage/s3.ts";
import { MAIN_TAB_ID } from "../domain/documents/service.ts";
import { revisionRow } from "../domain/revisions.ts";
import { isUuid } from "../http/index.ts";
import { withDocumentPolicy } from "../viewer/artifact.ts";
import { bridgePins, viewerCommentsConfig } from "../viewer/comments-data.ts";
import { htmlBridgeScript } from "../viewer/html-bridge-script.ts";

export const HTML_DOCUMENT_HEADERS = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
} as const;

type ReadableRow = {
  id: string;
  access: string;
  revisionId: string | null;
  revisionNumber: number | null;
  storageKey: string | null;
  sha256: string | null;
};

type ServedRevision = {
  id: string;
  revisionNumber: number;
  storageKey: string;
  sha256: string;
};

const pinsOf = async (db: AppDb, row: ReadableRow, userId: string, canComment: boolean) => {
  try {
    const rows = commentsOnTab(await listComments(db, row.id, true), MAIN_TAB_ID);
    return bridgePins(
      viewerCommentsConfig({
        artifactId: row.id,
        mode: "element",
        source: "",
        rows,
        viewerId: userId,
        canComment,
        canDeleteOwn: true,
        deleteAny: artifactPermissions(row.access).deleteAny,
        endpoints: {
          comments: `/api/artifacts/${row.id}/comments`,
          resolve: `/api/artifacts/${row.id}/comments`,
          deleteComment: `/api/artifacts/${row.id}/comments`,
        },
      }).threads,
    );
  } catch (error) {
    console.error(`[html-document] comments degraded for ${row.id}`, error);
    return [];
  }
};

const revisionOf = async (
  db: AppDb,
  row: ReadableRow,
  wanted: string | undefined,
): Promise<ServedRevision | { error: "revision_not_found" | "no_current_revision" }> => {
  if (wanted !== undefined && wanted !== "") {
    if (!isUuid(wanted)) return { error: "revision_not_found" };
    const pinned = await revisionRow(db, row.id, wanted);
    if (pinned === undefined) return { error: "revision_not_found" };
    return {
      id: pinned.id,
      revisionNumber: pinned.revisionNumber,
      storageKey: pinned.storageKey,
      sha256: pinned.sha256,
    };
  }
  if (row.revisionId === null || row.revisionNumber === null || row.storageKey === null || row.sha256 === null)
    return { error: "no_current_revision" };
  return {
    id: row.revisionId,
    revisionNumber: row.revisionNumber,
    storageKey: row.storageKey,
    sha256: row.sha256,
  };
};

export async function htmlDocumentResponse(
  c: Context,
  input: {
    db: AppDb;
    storage: Storage;
    maxBytes: number;
    userId: string;
    row: ReadableRow;
  },
): Promise<Response> {
  const revision = await revisionOf(input.db, input.row, c.req.query("revision"));
  if ("error" in revision) {
    const status = revision.error === "revision_not_found" ? 404 : 409;
    return c.json({ error: revision.error }, status, HTML_DOCUMENT_HEADERS);
  }
  const read = await getRevisionBytes({
    storage: input.storage,
    storageKey: revision.storageKey,
    sha256: revision.sha256,
    maxBytes: input.maxBytes,
  });
  if (!read.ok) return c.json({ error: "artifact_unavailable" }, 500, HTML_DOCUMENT_HEADERS);
  const canComment = artifactPermissions(input.row.access).comment;
  const nonce = randomUUID();
  const html = `${withDocumentPolicy(new TextDecoder("utf-8", { ignoreBOM: true }).decode(read.value.bytes))}${htmlBridgeScript(
    {
      nonce,
      pins: await pinsOf(input.db, input.row, input.userId, canComment),
    },
  )}`;
  return c.json(
    {
      revisionId: revision.id,
      revisionNumber: revision.revisionNumber,
      sha256: revision.sha256,
      nonce,
      html,
      canComment,
    } satisfies HtmlDocumentResponse,
    200,
    HTML_DOCUMENT_HEADERS,
  );
}
