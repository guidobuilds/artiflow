import type { DocumentErrorKind } from "../documents/service.ts";

export type SceneEditRefusal = { error: string } & Record<string, unknown>;

export type SceneEditOutcome<T> = { ok: true; value: T } | { ok: false; refusal: SceneEditRefusal };

export const RETIRED_SCENE_REASONS: readonly string[] = ["snapshot_is_not_valid_scene", "unsupported_scene_format"];

export const unreadableDraftRefusal = (opened: {
  readonly kind: DocumentErrorKind;
  readonly reason?: string;
}): SceneEditRefusal => {
  if (opened.reason !== undefined && RETIRED_SCENE_REASONS.includes(opened.reason))
    return { error: "unsupported_scene_format", reason: opened.reason };
  return { error: opened.kind === "not_found" ? "not_found" : "artifact_unavailable" };
};
