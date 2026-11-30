import { artifactLinkHref, parseArtifactLink } from "@artiflow/domain/artifact-link";
import { rendersScene } from "@artiflow/domain/kinds";
import { readScene } from "@artiflow/domain/scene";
import { sceneLinkGap } from "@artiflow/domain/scene-link";

import type { McpBackend } from "./ports.ts";
import type { SceneOutcome, SceneRefusalBody } from "./scene-tools.ts";

export type LinkResolutionPorts = Pick<McpBackend, "caps" | "selectReadRevision" | "getRevisionBytes">;

export type LinkResolutionRequest = {
  link: string;
  ownerId: string;
  viewerUrl?: (artifactId: string) => string;
};

export type LinkResolutionTarget = {
  view: string | null;
  width: number | null;
  frame: { id: string; name: string } | null;
  page: { id: string; name: string } | null;
};

export type LinkResolutionMissing = "artboard" | "page" | null;

export type LinkResolutionValue = {
  artifactId: string;
  title: string | null;
  kind: string;
  revisionId: string;
  revisionNumber: number;
  pinnedRevision: boolean;
  url?: string;
  link: string;
  target: LinkResolutionTarget | null;
  missing: LinkResolutionMissing;
};

const refused = (error: string, message: string, extra: Record<string, unknown> = {}): SceneRefusalBody => ({
  error,
  message,
  ...extra,
});

export async function resolveViewerLink(
  ports: LinkResolutionPorts,
  request: LinkResolutionRequest,
): Promise<SceneOutcome<LinkResolutionValue>> {
  const parsed = parseArtifactLink(request.link);
  if (!parsed.ok) return { ok: false, refusal: refused("invalid_link", parsed.reason) };
  const { artifactId, revisionId } = parsed.link;
  const row = await ports.selectReadRevision(undefined, request.ownerId, artifactId, revisionId ?? undefined);
  if (!row) return { ok: false, refusal: refused("not_found", "link_target_not_visible", { artifactId, revisionId }) };
  if (row.deletedAt) return { ok: false, refusal: refused("gone", "artifact_deleted", { artifactId }) };
  if (!row.id || !row.sha256 || !row.storageKey || row.revisionNumber === null || row.sizeBytes === null)
    return { ok: false, refusal: refused("not_found", "revision_not_found", { artifactId, revisionId }) };
  const base = {
    artifactId,
    title: row.title,
    kind: row.kind,
    revisionId: row.id,
    revisionNumber: row.revisionNumber,
    pinnedRevision: revisionId !== null,
    ...(request.viewerUrl === undefined ? {} : { url: request.viewerUrl(artifactId) }),
  };
  const reopened = (sceneLink: typeof parsed.link.scene) =>
    artifactLinkHref({ artifactId, revisionId: row.id, scene: sceneLink });
  if (!rendersScene(row.kind))
    return {
      ok: true,
      value: {
        ...base,
        link: reopened(parsed.link.scene),
        target: null,
        missing: parsed.link.scene.frameId !== null || parsed.link.scene.malformed?.frame === true ? "artboard" : null,
      },
    };
  const read = await ports.getRevisionBytes({
    storageKey: row.storageKey,
    maxBytes: ports.caps.maxArtifactBytes,
  });
  if (!read.ok) return { ok: false, refusal: refused(read.kind, read.reason) };
  const document = readScene(new TextDecoder().decode(read.value.bytes), { acceptV2: true });
  if (!document.ok) return { ok: false, refusal: refused("unreadable_scene", document.reason) };
  const scene = document.value.scene;
  const link = parsed.link.scene;
  const frame = link.frameId === null ? null : (scene.frames.find((entry) => entry.id === link.frameId) ?? null);
  const pages = Array.isArray(scene.pages) ? scene.pages : [];
  const page = link.page === null ? null : (pages.find((entry) => entry.id === link.page) ?? null);
  return {
    ok: true,
    value: {
      ...base,
      link: reopened(link),
      target: {
        view: link.view,
        width: link.width,
        frame: frame === null ? null : { id: frame.id, name: frame.name },
        page: page === null ? null : { id: page.id, name: page.name },
      },
      missing: sceneLinkGap(scene, link),
    },
  };
}
