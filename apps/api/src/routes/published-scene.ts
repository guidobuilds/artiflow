import type { Context } from "hono";

import type { PublishedSceneAccess, PublishedSceneResponse } from "@artiflow/contracts/scene";
import { artifactPermissions } from "@artiflow/domain/comment-permissions";
import { rendersScene } from "@artiflow/domain/kinds";
import { readScene, type SceneV2 } from "@artiflow/domain/scene";

import type { ArtifactStore } from "../application/storage/artifact-store.ts";
import { canEdit } from "../application/access/document-access.ts";
import { maxBytes } from "../http/document-gate.ts";

export const requireScene = (c: Context, row: { kind: string }): Response | null =>
  rendersScene(row.kind) ? null : c.json({ error: "wrong_kind" }, 409);

export const publishedAccessOf = (access: string): PublishedSceneAccess =>
  canEdit({ access }) ? "edit" : artifactPermissions(access).comment ? "comment" : "view";

export type PublishedRevision = {
  readonly artifactId: string;
  readonly revisionId: string;
  readonly revisionNumber: number;
  readonly storageKey: string;
  readonly sha256: string;
};

export async function publishedSceneResponse(
  c: Context,
  input: {
    readonly store: ArtifactStore;
    readonly maxArtifactBytes?: number;
    readonly revision: PublishedRevision;
    readonly access: PublishedSceneAccess;
    readonly headers?: Record<string, string>;
  },
): Promise<Response> {
  const headerBag = { "cache-control": "no-store", ...input.headers };
  const read = await input.store.getRevision(
    input.revision.storageKey,
    input.revision.sha256,
    maxBytes(input.maxArtifactBytes),
  );
  if (!read.ok) return c.json({ error: "artifact_unavailable" }, 500, headerBag);
  const parsed = readScene(new TextDecoder().decode(read.value.bytes));
  if (!parsed.ok) return c.json({ error: "artifact_unavailable" }, 500, headerBag);
  return c.json(
    {
      kind: "canvas",
      artifactId: input.revision.artifactId,
      revisionId: input.revision.revisionId,
      revisionNumber: input.revision.revisionNumber,
      access: input.access,
      scene: parsed.value as SceneV2,
    } satisfies PublishedSceneResponse,
    200,
    headerBag,
  );
}
