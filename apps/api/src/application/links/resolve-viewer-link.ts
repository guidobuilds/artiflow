import { artifactLinkHref, parseArtifactLink } from "@artiflow/domain/artifact-link";
import { rendersScene } from "@artiflow/domain/kinds";
import type { ViewerLinkRequest, ViewerLinkValue } from "@artiflow/domain/link-handlers";
import { readScene } from "@artiflow/domain/scene";
import type { SceneOutcome, SceneRefusalBody } from "@artiflow/domain/scene-handlers";
import { sceneLinkGap } from "@artiflow/domain/scene-link";

import type { SceneUseCase } from "../scene/port.ts";

export type ViewerLinkPorts = {
  maxArtifactBytes: number;
  selectReadRevision: SceneUseCase["selectReadRevision"];
  readRevisionBytes: (query: {
    storageKey: string;
    maxBytes?: number;
  }) => Promise<{ ok: true; value: { bytes: Uint8Array } } | { ok: false; kind: string; reason: string }>;
};

const refused = (error: string, message: string, extra: Record<string, unknown> = {}): SceneRefusalBody => ({
  error,
  message,
  ...extra,
});

export async function resolveViewerLink(
  ports: ViewerLinkPorts,
  request: ViewerLinkRequest,
): Promise<SceneOutcome<ViewerLinkValue>> {
  const parsed = parseArtifactLink(request.link);
  if (!parsed.ok) return { ok: false, refusal: refused("invalid_link", parsed.reason) };
  const { artifactId, revisionId } = parsed.link;
  const row = await ports.selectReadRevision(request.ownerId, artifactId, revisionId ?? undefined);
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
  const read = await ports.readRevisionBytes({
    storageKey: row.storageKey,
    maxBytes: ports.maxArtifactBytes,
  });
  if (!read.ok) return { ok: false, refusal: refused(read.kind, read.reason) };
  const document = readScene(new TextDecoder().decode(read.value.bytes));
  if (!document.ok) return { ok: false, refusal: refused("unreadable_scene", document.reason) };
  const scene = document.value;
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
