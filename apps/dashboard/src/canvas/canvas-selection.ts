type SelectionAction<T> = T | ((current: T) => T);

export type CanvasSelection = { readonly selected: string[]; readonly artboardSelected: string | null };

export const NO_SELECTION: CanvasSelection = { selected: [], artboardSelected: null };

const settled = <T>(action: SelectionAction<T>, current: T): T =>
  typeof action === "function" ? (action as (value: T) => T)(current) : action;

export const selectionWithNodes = (current: CanvasSelection, action: SelectionAction<string[]>): CanvasSelection => {
  const selected = settled(action, current.selected);
  if (selected === current.selected) return current;
  return { selected, artboardSelected: selected.length > 0 ? null : current.artboardSelected };
};

export const selectionWithArtboard = (
  current: CanvasSelection,
  action: SelectionAction<string | null>,
): CanvasSelection => {
  const artboardSelected = settled(action, current.artboardSelected);
  if (artboardSelected === current.artboardSelected) return current;
  return { selected: artboardSelected === null ? current.selected : [], artboardSelected };
};
