export type CompareFrameRef = { readonly id: string };

export type CompareFrameChoice = {
  readonly id: string | null;
  readonly inOld: boolean;
  readonly inCurrent: boolean;
};

export function chooseCompareFrame({
  requested,
  oldFrames,
  currentFrames,
}: {
  requested: string | null;
  oldFrames: readonly CompareFrameRef[];
  currentFrames: readonly CompareFrameRef[];
}): CompareFrameChoice {
  const requestedInOld = requested !== null && oldFrames.some((frame) => frame.id === requested);
  const requestedInCurrent = requested !== null && currentFrames.some((frame) => frame.id === requested);
  const id = requested !== null && (requestedInOld || requestedInCurrent) ? requested : (oldFrames[0]?.id ?? null);
  if (id === null) return { id: null, inOld: false, inCurrent: false };
  return {
    id,
    inOld: oldFrames.some((frame) => frame.id === id),
    inCurrent: currentFrames.some((frame) => frame.id === id),
  };
}

export function compareActive(revision: string | null | undefined, compare: string | null | undefined): boolean {
  return revision !== null && revision !== undefined && compare !== null && compare !== undefined;
}

export function compareFrameOrder({
  oldFrames,
  currentFrames,
}: {
  oldFrames: readonly CompareFrameRef[];
  currentFrames: readonly CompareFrameRef[];
}): string[] {
  const seen = new Set<string>();
  const order: string[] = [];
  for (const frame of currentFrames) {
    if (seen.has(frame.id)) continue;
    seen.add(frame.id);
    order.push(frame.id);
  }
  for (const frame of oldFrames) {
    if (seen.has(frame.id)) continue;
    seen.add(frame.id);
    order.push(frame.id);
  }
  return order;
}

export function compareStepOf(order: readonly string[], current: string | null, delta: 1 | -1): string | null {
  if (current === null) return null;
  const index = order.indexOf(current);
  if (index < 0) return null;
  return order[index + delta] ?? null;
}
