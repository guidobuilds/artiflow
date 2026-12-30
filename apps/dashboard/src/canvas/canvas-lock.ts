import type { ControlState } from "@artiflow/domain/artifact-controls";
import type { Scene, SceneFrame } from "@artiflow/domain/scene";

import { narrowEnabled } from "./canvas-access.ts";
import { frameIsLocked, lockedArtboardHolds } from "./scene-api.ts";

export const ARTBOARD_LOCKED_REASON = "This artboard is locked";

export const frameEditControlOf = (control: ControlState, frame: SceneFrame | null): ControlState =>
  narrowEnabled(control, frameIsLocked(frame), ARTBOARD_LOCKED_REASON);

export const nodesEditControlOf = (control: ControlState, scene: Scene, ids: readonly string[]): ControlState =>
  narrowEnabled(
    control,
    ids.some((id) => lockedArtboardHolds(scene, id)),
    ARTBOARD_LOCKED_REASON,
  );
