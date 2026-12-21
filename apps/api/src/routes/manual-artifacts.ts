import { Hono } from "hono";
import { randomUUID } from "node:crypto";

import type { createAuth } from "../auth.ts";
import { writeArtifact } from "../domain/commit-flow.ts";
import { cookieMutationGuard, jsonError, sessionUserId } from "../http/index.ts";
import {
  ARTIFACT_TITLE_LIMIT,
  manualArtifactRequestSchema,
  type ManualArtifactResponse,
} from "@artiflow/contracts/artifacts";
import { manualArtifactStarter, type ManualArtifactKind } from "@artiflow/domain/manual-artifacts";
import type { DocV2State } from "@artiflow/domain/doc-v2";
import { DOCUMENT_IMPORT_MAX_BYTES, importDocument, importFormatOfFilename } from "@artiflow/domain/document-import";

const MANUAL_ARTIFACT_BODY_LIMIT = 8 * 1024;
const IMPORT_BODY_LIMIT = 4 * DOCUMENT_IMPORT_MAX_BYTES + 64 * 1024;

type ManualArtifactsAuth = ReturnType<typeof createAuth>;

export type ManualArtifactWriteInput = {
  ownerId: string;
  kind: ManualArtifactKind;
  title: string;
  bytes: Uint8Array;
};
export type ManualArtifactWriteResult =
  | { ok: true; artifactId: string; revisionId: string; formatVersion?: number }
  | { ok: false; kind: string; reason: string };
export type ManualArtifactWriter = (input: ManualArtifactWriteInput) => Promise<ManualArtifactWriteResult>;

type DocV2ManualArtifactWriter = (input: {
  ownerId: string;
  title: string;
  state?: DocV2State;
}) => Promise<ManualArtifactWriteResult>;

export type ManualArtifactsOptions = {
  auth: ManualArtifactsAuth;
  publicOrigin: string;
  writer: ManualArtifactWriter;
  docV2Writer?: DocV2ManualArtifactWriter;
  newId?: () => string;
};

const failureStatus: Record<string, 400 | 409 | 413 | 500> = {
  validation: 400,
  conflict: 409,
  concurrent_commit: 409,
  too_large: 413,
};

type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

const parsedBody = (raw: string): JsonValue | null => {
  try {
    return JSON.parse(raw) as JsonValue;
  } catch {
    return null;
  }
};

export function createManualArtifactsApp(options: ManualArtifactsOptions): Hono {
  const app = new Hono();
  if (options.publicOrigin === "") return app;
  const newId = options.newId ?? (() => randomUUID());
  app.post("/api/artifacts/new", async (c) => {
    const rejected = cookieMutationGuard(c, options.publicOrigin);
    if (rejected === "origin_not_allowed") return jsonError(c, rejected, 403);
    if (rejected === "json_content_type_required") return jsonError(c, rejected, 415);
    const ownerId = await sessionUserId(options.auth, c.req.raw.headers);
    if (!ownerId) return jsonError(c, "unauthorized", 401);
    const declared = c.req.header("content-length");
    if (declared !== undefined && Number.isFinite(Number(declared)) && Number(declared) > MANUAL_ARTIFACT_BODY_LIMIT)
      return jsonError(c, "too_large", 413);
    const raw = await c.req.text();
    if (Buffer.byteLength(raw, "utf8") > MANUAL_ARTIFACT_BODY_LIMIT) return jsonError(c, "too_large", 413);
    const parsed = manualArtifactRequestSchema.safeParse(parsedBody(raw));
    if (!parsed.success) return jsonError(c, "invalid_kind", 400);
    const starter = manualArtifactStarter({ kind: parsed.data.kind, newId });
    const written =
      starter.kind === "markdown" && options.docV2Writer !== undefined
        ? await options.docV2Writer({ ownerId, title: starter.title })
        : await options.writer({
            ownerId,
            kind: starter.kind,
            title: starter.title,
            bytes: starter.bytes,
          });
    if (!written.ok) {
      const status = failureStatus[written.kind] ?? 500;
      return c.json({ error: written.kind === "validation" ? written.reason : written.kind }, status);
    }
    const body: ManualArtifactResponse & { formatVersion?: number } = {
      artifactId: written.artifactId,
      kind: starter.kind,
      title: starter.title,
      revisionId: written.revisionId,
      ...("formatVersion" in written && typeof written.formatVersion === "number"
        ? { formatVersion: written.formatVersion }
        : {}),
    };
    return c.json(body, 201);
  });

  app.post("/api/artifacts/import", async (c) => {
    const rejected = cookieMutationGuard(c, options.publicOrigin);
    if (rejected === "origin_not_allowed") return jsonError(c, rejected, 403);
    if (rejected === "json_content_type_required") return jsonError(c, rejected, 415);
    const ownerId = await sessionUserId(options.auth, c.req.raw.headers);
    if (!ownerId) return jsonError(c, "unauthorized", 401);
    const declared = c.req.header("content-length");
    if (declared !== undefined && Number.isFinite(Number(declared)) && Number(declared) > IMPORT_BODY_LIMIT)
      return c.json({ error: "too_large", maxBytes: DOCUMENT_IMPORT_MAX_BYTES }, 413);
    const raw = await c.req.text();
    if (Buffer.byteLength(raw, "utf8") > IMPORT_BODY_LIMIT)
      return c.json({ error: "too_large", maxBytes: DOCUMENT_IMPORT_MAX_BYTES }, 413);
    const parsedJson = parsedBody(raw);
    if (parsedJson === null || typeof parsedJson !== "object" || Array.isArray(parsedJson))
      return jsonError(c, "invalid_request", 400);
    const body = parsedJson as Record<string, unknown>;
    if (typeof body.text !== "string") return jsonError(c, "invalid_request", 400);
    if (body.filename !== undefined && typeof body.filename !== "string") return jsonError(c, "invalid_request", 400);
    if (body.format !== undefined && typeof body.format !== "string") return jsonError(c, "invalid_request", 400);
    if (body.title !== undefined && typeof body.title !== "string") return jsonError(c, "invalid_request", 400);
    const filename = typeof body.filename === "string" ? body.filename : undefined;
    const inferred = filename === undefined ? undefined : importFormatOfFilename(filename);
    if (inferred === "deferred") {
      return c.json(
        {
          error: "import_format_unsupported",
          message: "DOCX and PDF import are deferred; import Markdown, TXT, sanitized HTML or CSV",
          deferred: true,
        },
        400,
      );
    }
    const imported = importDocument({
      text: body.text,
      ...(typeof body.format === "string" ? { format: body.format } : {}),
      ...(filename === undefined ? {} : { filename }),
    });
    if (!imported.ok) {
      const status = imported.error.reason === "too_large" ? 413 : imported.error.reason === "doc_invalid" ? 500 : 400;
      return c.json({ error: imported.error.reason, ...imported.error }, status);
    }
    const stem =
      filename === undefined
        ? "Imported document"
        : (filename.trim().split(/[\\/]/).pop() ?? "").replace(/\.[^.]+$/, "").trim() || "Imported document";
    const requestedTitle = typeof body.title === "string" ? body.title.trim() : stem;
    const title = requestedTitle.length === 0 ? "Imported document" : requestedTitle;
    if (title.length > ARTIFACT_TITLE_LIMIT) return jsonError(c, "title_too_long", 400);
    const written =
      options.docV2Writer !== undefined
        ? await options.docV2Writer({ ownerId, title, state: imported.value.state })
        : await options.writer({
            ownerId,
            kind: "markdown",
            title,
            bytes: new TextEncoder().encode(imported.value.markdown),
          });
    if (!written.ok) {
      const status = failureStatus[written.kind] ?? 500;
      return c.json({ error: written.kind === "validation" ? written.reason : written.kind }, status);
    }
    const responseBody: ManualArtifactResponse & { format: string; formatVersion?: number } = {
      artifactId: written.artifactId,
      kind: "markdown",
      title,
      revisionId: written.revisionId,
      format: imported.value.format,
      ...(written.formatVersion === undefined ? {} : { formatVersion: written.formatVersion }),
    };
    return c.json(responseBody, 201);
  });
  return app;
}

export const manualArtifactWriteOf =
  (
    database: Parameters<typeof writeArtifact>[0]["database"],
    artifactStore: Parameters<typeof writeArtifact>[0]["artifactStore"],
  ): ManualArtifactWriter =>
  async (input) => {
    const written = await writeArtifact({
      database,
      artifactStore,
      ownerId: input.ownerId,
      bytes: input.bytes,
      title: input.title,
      kind: input.kind,
    });
    return written.ok
      ? { ok: true as const, artifactId: written.value.artifactId, revisionId: written.value.revisionId }
      : { ok: false as const, kind: written.kind, reason: written.reason };
  };
