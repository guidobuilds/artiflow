import { canonicalScene, type Scene } from "@artiflow/domain/scene";

export const sceneSaveStepOf = (saved: Scene, next: Scene): Scene => {
  const unlocked = new Set<string>();
  for (const frame of saved.frames) {
    if (frame.locked !== true) continue;
    const after = next.frames.find((entry) => entry.id === frame.id);
    if (after === undefined || after.locked !== true) unlocked.add(frame.id);
  }
  if (unlocked.size === 0) return next;
  const step = {
    ...saved,
    frames: saved.frames.map((frame) => (unlocked.has(frame.id) ? { ...frame, locked: false } : frame)),
  };
  return canonicalScene(step) === canonicalScene(next) ? next : step;
};
