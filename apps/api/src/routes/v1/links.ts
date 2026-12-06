import { Hono, type Context } from "hono";

import { resolveViewerLink, type LinkResolutionPorts } from "@artiflow/mcp-server/link-resolution";
import type { SceneRefusalBody } from "@artiflow/mcp-server/scene-tools";

import { artifactCapsOf } from "../../adapters/postgres/artifact-caps.ts";
import { revisionBytesOf } from "../../adapters/postgres/revision-bytes.ts";
import { artifactStoreFor } from "../../adapters/storage/s3.ts";
import { sceneUseCaseOf } from "../../adapters/postgres/scene-use-case.ts";
import { readPrincipal } from "../../http/principal.ts";
import type { Database } from "../../adapters/postgres/db/client.ts";
import type { Storage } from "../../adapters/storage/client.ts";

type Options = { database: Database; storage: Storage; publicOrigin?: string };

const failureStatus: Record<string, 400 | 404 | 409 | 413 | 500> = {
  invalid_link: 400,
  not_found: 404,
  gone: 404,
  unreadable_scene: 500,
  too_large: 413,
};

const refused = (c: Context, refusal: SceneRefusalBody): Response =>
  c.json(refusal, failureStatus[refusal.error] ?? 500);

export function createLinksV1App({ database, storage, publicOrigin }: Options): Hono {
  const scene = sceneUseCaseOf(database, artifactStoreFor(storage));
  const readRevisionBytes = revisionBytesOf(database, artifactStoreFor(storage));
  const ports: LinkResolutionPorts = {
    caps: artifactCapsOf(),
    selectReadRevision: async (_executor, ownerId, artifactId, revisionId) =>
      scene.selectReadRevision(ownerId, artifactId, revisionId),
    getRevisionBytes: (input) => readRevisionBytes(input),
  };
  const viewerUrl =
    publicOrigin === undefined
      ? undefined
      : (artifactId: string) => `${publicOrigin}/artifact/${encodeURIComponent(artifactId)}`;
  const app = new Hono();

  app.get("/api/links/resolve", async (c: Context) => {
    const principal = readPrincipal(c.req.raw.headers);
    if (principal === null || !principal.scopes.includes("artifacts:read")) {
      return c.json({ error: "unauthorized" }, 401);
    }
    const link = c.req.query("link") ?? "";
    const outcome = await resolveViewerLink(ports, { link, ownerId: principal.userId, viewerUrl });
    if (!outcome.ok) return refused(c, outcome.refusal);
    return c.json(outcome.value, 200);
  });

  return app;
}
