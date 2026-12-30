export const SELECTION_LEAVE_ORDER = {
  element: ["select-parent", "duplicate", "insert"],
  artboard: ["download", "copy-link", "move-page"],
  items: ["back", "front"],
  text: ["lists", "alignment", "strike", "underline", "link", "color", "italic"],
} as const;

export type SelectionLeaveKind = keyof typeof SELECTION_LEAVE_ORDER;

export type SelectionOverflowAction = {
  readonly id: string;
  readonly group: number;
  readonly width: number;
};

export type SelectionOverflowInput = {
  readonly actions: readonly SelectionOverflowAction[];
  readonly gap: number;
  readonly separatorWidth: number;
  readonly padding: number;
  readonly moreWidth: number;
  readonly availableWidth: number;
  readonly leaveOrder: readonly string[];
};

export type SelectionOverflow = {
  readonly shown: readonly string[];
  readonly overflow: readonly string[];
};

export function selectionOverflowOf(input: SelectionOverflowInput): SelectionOverflow {
  const { actions, gap, separatorWidth, padding, moreWidth, availableWidth, leaveOrder } = input;
  const ids = actions.map((action) => action.id);
  if (actions.length === 0) return { shown: [], overflow: [] };
  const fits = (shown: ReadonlySet<string>, more: boolean): boolean => {
    const list = actions.filter((action) => shown.has(action.id));
    let total = padding;
    let separators = 0;
    for (let index = 0; index < list.length; index += 1) {
      const entry = list[index];
      if (entry === undefined) continue;
      total += entry.width;
      if (index > 0) {
        total += gap;
        const previous = list[index - 1];
        if (previous !== undefined && previous.group !== entry.group) separators += 1;
      }
    }
    total += separatorWidth * separators;
    if (more) total += (list.length > 0 ? gap : 0) + moreWidth;
    return total <= availableWidth;
  };
  const all = new Set(ids);
  if (fits(all, false)) return { shown: [...ids], overflow: [] };
  const shown = new Set(ids);
  const moved = new Set<string>();
  const removable = leaveOrder.filter((id) => shown.has(id));
  while (!fits(shown, true)) {
    const next = removable.find((id) => shown.has(id) && shown.size > 1);
    if (next === undefined) break;
    shown.delete(next);
    moved.add(next);
  }
  if (moved.size === 1) {
    const single = [...moved][0];
    if (single !== undefined) {
      const together = new Set(shown);
      together.add(single);
      if (fits(together, false)) return { shown: [...ids], overflow: [] };
    }
  }
  return {
    shown: ids.filter((id) => shown.has(id)),
    overflow: ids.filter((id) => moved.has(id)),
  };
}
