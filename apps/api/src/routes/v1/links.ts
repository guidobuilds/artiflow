import { Hono, type Context } from "hono";

import type { SceneRefusalBody } from "@artiflow/domain/scene-handlers";

import { artifactCapsOf } from "../../adapters/postgres/artifact-caps.ts";
import { createViewerLinkHandler } from "../../adapters/postgres/viewer-link.ts";
import { readPrincipal } from "../../http/principal.ts";
import type { Database } from "../../adapters/postgres/db/client.ts";
import type { ArtifactStore } from "../../application/storage/artifact-store.ts";

type Options = { database: Database; store: ArtifactStore; publicOrigin?: string };

const failureStatus: Record<string, 400 | 404 | 409 | 413 | 500> = {
  invalid_link: 400,
  not_found: 404,
  gone: 404,
  unreadable_scene: 500,
  too_large: 413,
};

const refused = (c: Context, refusal: SceneRefusalBody): Response =>
  c.json(refusal, failureStatus[refusal.error] ?? 500);

export function createLinksV1App({ database, store, publicOrigin }: Options): Hono {
  const resolveLink = createViewerLinkHandler({
    database,
    artifactStore: store,
    maxArtifactBytes: artifactCapsOf().maxArtifactBytes,
  });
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
    const outcome = await resolveLink({ link, ownerId: principal.userId, viewerUrl });
    if (!outcome.ok) return refused(c, outcome.refusal);
    return c.json(outcome.value, 200);
  });

  return app;
}
