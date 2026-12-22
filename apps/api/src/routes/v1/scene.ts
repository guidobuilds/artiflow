import { Hono, type Context } from "hono";

import {
  MAX_SCENE_READ_NODES,
  sceneApplyInput,
  sceneApplyOf,
  sceneNodeCapRefusal,
  sceneOutlineOf,
  sceneReadInput,
  sceneReadOf,
  sceneSystemOf,
  type SceneRefusalBody,
  type SceneToolPorts,
} from "@artiflow/mcp-server/scene-tools";
import type { SceneOperation } from "@artiflow/domain/scene-operations";

import { readPrincipal } from "../../http/principal.ts";
import { isUuid } from "../../http/index.ts";
import { sceneUseCaseOf } from "../../adapters/postgres/scene-use-case.ts";
import type { Database } from "../../adapters/postgres/db/client.ts";
import type { ArtifactStore } from "../../application/storage/artifact-store.ts";

type Options = { database: Database; store: ArtifactStore };

const failureStatus: Record<string, 400 | 404 | 409 | 413 | 500> = {
  not_found: 404,
  gone: 404,
  unknown_frame: 404,
  unknown_node: 404,
  wrong_kind: 409,
  concurrent_edit: 409,
  invalid_scene: 400,
  invalid_operation: 400,
  unreadable_scene: 500,
  too_large: 413,
  validation: 400,
  generation_session_required: 400,
  generation_session_id_mismatch: 400,
  generation_kind_mismatch: 400,
  generation_not_active: 409,
  conflict: 409,
  error: 500,
};

const refused = (c: Context, refusal: SceneRefusalBody): Response =>
  c.json(refusal, failureStatus[refusal.error] ?? 500);

const emptyToUndefined = (value: string | undefined): string | undefined =>
  value === undefined || value.length === 0 ? undefined : value;

const withoutReplyConventions = <T extends { versionState?: unknown }>(value: T): Omit<T, "versionState"> => {
  const { versionState: _omitted, ...rest } = value;
  return rest;
};

const nodeIdsOf = (value: string | undefined): string[] | undefined => {
  if (value === undefined) return undefined;
  const ids = value.split(",").filter((id) => id.length > 0);
  return ids.length === 0 ? undefined : ids;
};

export function createSceneV1App({ database, store }: Options): Hono {
  const useCase = sceneUseCaseOf(database, store);
  const scenePorts: SceneToolPorts = {
    selectReadRevision: (_executor, ownerId, artifactId, revisionId) =>
      useCase.selectReadRevision(ownerId, artifactId, revisionId),
    documentDraft: (ownerId, artifactId) => useCase.readDraft(ownerId, artifactId),
    sceneApply: (input) => useCase.sceneApply(input),
    artboardStates: (requesterId, refs) => useCase.artboardStates(requesterId, refs),
  };
  const app = new Hono();

  app.get("/api/artifacts/:id/scene/system", async (c: Context) => {
    const principal = readPrincipal(c.req.raw.headers);
    if (principal === null || !principal.scopes.includes("artifacts:read")) {
      return c.json({ error: "unauthorized" }, 401);
    }
    const artifactId = c.req.param("id") ?? "";
    if (!isUuid(artifactId)) return c.json({ error: "not_found" }, 404);
    const outcome = await sceneSystemOf(scenePorts, { artifactId, ownerId: principal.userId });
    if (!outcome.ok) return refused(c, outcome.refusal);
    return c.json(outcome.value, 200);
  });

  app.get("/api/artifacts/:id/scene/outline", async (c: Context) => {
    const principal = readPrincipal(c.req.raw.headers);
    if (principal === null || !principal.scopes.includes("artifacts:read")) {
      return c.json({ error: "unauthorized" }, 401);
    }
    const artifactId = c.req.param("id") ?? "";
    if (!isUuid(artifactId)) return c.json({ error: "not_found" }, 404);
    const outcome = await sceneOutlineOf(scenePorts, { artifactId, ownerId: principal.userId });
    if (!outcome.ok) return refused(c, outcome.refusal);
    return c.json(withoutReplyConventions(outcome.value), 200);
  });

  app.get("/api/artifacts/:id/scene/read", async (c: Context) => {
    const principal = readPrincipal(c.req.raw.headers);
    if (principal === null || !principal.scopes.includes("artifacts:read")) {
      return c.json({ error: "unauthorized" }, 401);
    }
    const artifactId = c.req.param("id") ?? "";
    if (!isUuid(artifactId)) return c.json({ error: "not_found" }, 404);
    const frameId = emptyToUndefined(c.req.query("frameId"));
    const nodeIds = nodeIdsOf(c.req.query("nodeIds"));
    const elementId = emptyToUndefined(c.req.query("elementId"));
    const includeElements = c.req.query("includeElements") === "true" ? true : undefined;
    if (nodeIds !== undefined && nodeIds.length > MAX_SCENE_READ_NODES) {
      return c.json(sceneNodeCapRefusal(artifactId, nodeIds.length), 413);
    }
    const parsed = sceneReadInput.omit({ artifactId: true }).safeParse({
      frameId,
      nodeIds,
      includeElements,
      elementId,
    });
    if (!parsed.success) return c.json({ error: "invalid_request" }, 400);
    const outcome = await sceneReadOf(scenePorts, {
      artifactId,
      ownerId: principal.userId,
      frameId: parsed.data.frameId,
      nodeIds: parsed.data.nodeIds,
      includeElements: parsed.data.includeElements,
      elementId: parsed.data.elementId,
    });
    if (!outcome.ok) return refused(c, outcome.refusal);
    return c.json(withoutReplyConventions(outcome.value), 200);
  });

  app.post("/api/artifacts/:id/scene/apply", async (c: Context) => {
    const principal = readPrincipal(c.req.raw.headers);
    if (principal === null || !principal.scopes.includes("artifacts:write")) {
      return c.json({ error: "unauthorized" }, 401);
    }
    const artifactId = c.req.param("id") ?? "";
    if (!isUuid(artifactId)) return c.json({ error: "not_found" }, 404);
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    const parsed = sceneApplyInput.omit({ artifactId: true }).safeParse(body);
    if (!parsed.success) return c.json({ error: "invalid_request" }, 400);
    const outcome = await sceneApplyOf(
      scenePorts,
      { ownerId: principal.userId, authorKind: "agent", authorId: principal.userId },
      {
        artifactId,
        baseSeq: parsed.data.baseSeq,
        idempotencyKey: parsed.data.idempotencyKey,
        ops: parsed.data.ops as SceneOperation[],
        ...(parsed.data.generation === undefined ? {} : { generation: parsed.data.generation }),
      },
    );
    if (!outcome.ok) return refused(c, outcome.refusal);
    return c.json(outcome.value, 200);
  });

  return app;
}
