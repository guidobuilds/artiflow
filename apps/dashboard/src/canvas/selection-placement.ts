export type PlacementRect = {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
};

export type SelectionPlacementInput = {
  readonly selection: PlacementRect;
  readonly bar: PlacementRect;
  readonly stage: PlacementRect;
  readonly obstacles: readonly PlacementRect[];
  readonly header: number;
  readonly gap?: number;
  readonly margin?: number;
};

export type SelectionPlacement = {
  readonly left: number;
  readonly top: number;
  readonly side: "above" | "below" | "inside";
};

const rightOf = (rect: PlacementRect): number => rect.left + rect.width;
const bottomOf = (rect: PlacementRect): number => rect.top + rect.height;

const intersectOf = (a: PlacementRect, b: PlacementRect): PlacementRect | null => {
  const left = Math.max(a.left, b.left);
  const top = Math.max(a.top, b.top);
  const right = Math.min(rightOf(a), rightOf(b));
  const bottom = Math.min(bottomOf(a), bottomOf(b));
  if (a.width === 0 || a.height === 0) {
    return right >= left && bottom >= top ? { left, top, width: right - left, height: bottom - top } : null;
  }
  return right > left && bottom > top ? { left, top, width: right - left, height: bottom - top } : null;
};

const containsOf = (outer: PlacementRect, inner: PlacementRect): boolean =>
  outer.left <= inner.left &&
  outer.top <= inner.top &&
  rightOf(outer) >= rightOf(inner) &&
  bottomOf(outer) >= bottomOf(inner);

const overlaps = (a: PlacementRect, b: PlacementRect): boolean =>
  a.left < rightOf(b) && rightOf(a) > b.left && a.top < bottomOf(b) && bottomOf(a) > b.top;

const growOf = (rect: PlacementRect, margin: number): PlacementRect => ({
  left: rect.left - margin,
  top: rect.top - margin,
  width: rect.width + margin * 2,
  height: rect.height + margin * 2,
});

const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));

export function placeSelectionBar({
  selection,
  bar,
  stage,
  obstacles,
  header,
  gap = 8,
  margin = 8,
}: SelectionPlacementInput): SelectionPlacement | null {
  const visible = intersectOf(selection, stage);
  if (visible === null) return null;
  if (obstacles.some((obstacle) => containsOf(obstacle, visible))) return null;
  const inner: PlacementRect = {
    left: stage.left + margin,
    top: stage.top + margin,
    width: stage.width - margin * 2,
    height: stage.height - margin * 2,
  };
  if (inner.width <= 0 || inner.height <= 0 || bar.width > inner.width || bar.height > inner.height) return null;
  const grown = obstacles.map((obstacle) => growOf(obstacle, margin));
  const minLeft = inner.left;
  const maxLeft = inner.left + inner.width - bar.width;
  const preferredLeft = clamp(selection.left, minLeft, maxLeft);
  const horizontalAt = (top: number): number | null => {
    const candidate = (left: number): PlacementRect => ({ left, top, width: bar.width, height: bar.height });
    if (!grown.some((obstacle) => overlaps(candidate(preferredLeft), obstacle))) return preferredLeft;
    const options: number[] = [];
    for (const obstacle of grown) {
      const before = obstacle.left - bar.width;
      if (before >= minLeft && before <= maxLeft) options.push(before);
      const after = rightOf(obstacle);
      if (after >= minLeft && after <= maxLeft) options.push(after);
    }
    options.sort((a, b) => Math.abs(a - preferredLeft) - Math.abs(b - preferredLeft) || a - b);
    for (const left of options) {
      if (!grown.some((obstacle) => overlaps(candidate(left), obstacle))) return left;
    }
    return null;
  };
  const insideVertical = (top: number): boolean => top >= inner.top && top + bar.height <= inner.top + inner.height;
  const fixed = (top: number, side: "above" | "below"): SelectionPlacement | null => {
    if (!insideVertical(top)) return null;
    const left = horizontalAt(top);
    return left === null ? null : { left, top, side };
  };
  const above = fixed(selection.top - header - gap - bar.height, "above");
  if (above !== null) return above;
  const below = fixed(selection.top + selection.height + gap, "below");
  if (below !== null) return below;
  const low = Math.max(visible.top + gap, inner.top);
  const limit = Math.min(bottomOf(visible), inner.top + inner.height) - bar.height;
  if (low <= limit) {
    const tops = new Set<number>([low]);
    for (const obstacle of grown) {
      const bottom = bottomOf(obstacle);
      if (bottom > low && bottom <= limit) tops.add(bottom);
    }
    for (const top of [...tops].sort((a, b) => a - b)) {
      if (top < visible.top || top + bar.height > bottomOf(visible)) continue;
      const left = horizontalAt(top);
      if (left !== null) return { left, top, side: "inside" };
    }
  }
  return null;
}
