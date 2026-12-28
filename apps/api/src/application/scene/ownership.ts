import { rendersScene } from "@artiflow/domain/kinds";

import type { SceneOwnedArtifact, ScenePorts, SceneResult } from "./port.ts";

type OwnershipPorts = Pick<ScenePorts, "ownedArtifact">;

export async function ownedArtifactOf(
  ports: OwnershipPorts,
  ownerId: string,
  artifactId: string,
): Promise<SceneResult<SceneOwnedArtifact>> {
  const artifact = await ports.ownedArtifact({ ownerId, artifactId });
  if (!artifact.ok) return artifact;
  if (artifact.value.deletedAt !== null) return { ok: false, kind: "gone", reason: "artifact_deleted" };
  return artifact;
}

export async function ownedCanvasOf(
  ports: OwnershipPorts,
  ownerId: string,
  artifactId: string,
): Promise<SceneResult<SceneOwnedArtifact>> {
  const artifact = await ownedArtifactOf(ports, ownerId, artifactId);
  if (!artifact.ok) return artifact;
  if (!rendersScene(artifact.value.kind))
    return { ok: false, kind: "wrong_kind", reason: "artifact_is_not_a_canvas", artifactKind: artifact.value.kind };
  return artifact;
}
