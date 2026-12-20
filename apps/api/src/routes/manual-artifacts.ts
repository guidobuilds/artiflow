import { Hono } from "hono";
import { randomUUID } from "node:crypto";

import type { createAuth } from "../auth.ts";
import { writeArtifact } from "../domain/commit-flow.ts";
import { cookieMutationGuard, jsonError, sessionUserId } from "../http/index.ts";
import { manualArtifactRequestSchema, type ManualArtifactResponse } from "@artiflow/contracts/artifacts";
import { manualArtifactStarter, type ManualArtifactKind } from "@artiflow/domain/manual-artifacts";

const MANUAL_ARTIFACT_BODY_LIMIT = 8 * 1024;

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

type DocV2ManualArtifactWriter = (input: { ownerId: string; title: string }) => Promise<ManualArtifactWriteResult>;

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
