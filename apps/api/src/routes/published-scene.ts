import type { Context } from "hono";

import type { PublishedSceneAccess, PublishedSceneResponse } from "@artiflow/contracts/scene";
import { artifactPermissions } from "@artiflow/domain/comment-permissions";
import { rendersScene } from "@artiflow/domain/kinds";
import { readScene, type SceneV2 } from "@artiflow/domain/scene";

import type { Storage } from "../adapters/storage/client.ts";
import { getRevisionBytes } from "../adapters/storage/s3.ts";
import { canEdit, maxBytes } from "./editing.ts";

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
    readonly storage: Storage;
    readonly maxArtifactBytes?: number;
    readonly revision: PublishedRevision;
    readonly access: PublishedSceneAccess;
    readonly headers?: Record<string, string>;
  },
): Promise<Response> {
  const headerBag = { "cache-control": "no-store", ...input.headers };
  const read = await getRevisionBytes({
    storage: input.storage,
    storageKey: input.revision.storageKey,
    sha256: input.revision.sha256,
    maxBytes: maxBytes(input.maxArtifactBytes),
  });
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
