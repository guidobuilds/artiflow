export type SelectOptionData<V extends string = string> = {
  value: V;
  label: string;
  meta?: string;
  group?: string;
  separated?: boolean;
  disabled?: boolean;
};

export type SelectGroupData<V extends string = string, O extends SelectOptionData<V> = SelectOptionData<V>> = {
  key: string;
  label: string | null;
  options: O[];
};

export type NavEntry<V extends string = string> = {
  key: string;
  kind: "option" | "action" | "all";
  label: string;
  value: V | null;
  disabled: boolean;
};

export type TypeaheadState = {
  buffer: string;
  at: number;
  cycling?: boolean;
};

export const ACTION_KEY = "\u0000action";
export const ALL_KEY = "\u0000all";
export const TYPEAHEAD_RESET_MS = 500;
export const PAGE_STEP = 10;
export const EMPTY_TYPEAHEAD: TypeaheadState = { buffer: "", at: 0 };

export const normalizeSelectText = (text: string): string => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

export const filterSelectOptions = <V extends string, O extends SelectOptionData<V>>(
  options: readonly O[],
  query: string,
): O[] => {
  const needle = normalizeSelectText(query.trim());
  if (needle === "") return [...options];
  return options.filter((option) => {
    if (normalizeSelectText(option.label).includes(needle)) return true;
    return option.meta !== undefined && normalizeSelectText(option.meta).includes(needle);
  });
};

export const groupSelectOptions = <V extends string, O extends SelectOptionData<V>>(
  options: readonly O[],
): SelectGroupData<V, O>[] => {
  const groups: SelectGroupData<V, O>[] = [];
  for (const option of options) {
    const label = option.group ?? null;
    const last = groups[groups.length - 1];
    if (last !== undefined && last.label === label) last.options.push(option);
    else groups.push({ key: `${label ?? ""}:${groups.length}`, label, options: [option] });
  }
  return groups;
};

export const navEntriesOf = <V extends string>(
  options: readonly SelectOptionData<V>[],
  extras: {
    action?: boolean;
    actionLabel?: string;
    selectAll?: boolean;
  } = {},
): NavEntry<V>[] => {
  const entries: NavEntry<V>[] = options.map((option) => ({
    key: option.value,
    kind: "option",
    label: option.label,
    value: option.value,
    disabled: option.disabled === true,
  }));
  if (extras.selectAll === true) {
    entries.push({ key: ALL_KEY, kind: "all", label: "Select all", value: null, disabled: false });
  }
  if (extras.action === true) {
    entries.push({
      key: ACTION_KEY,
      kind: "action",
      label: extras.actionLabel ?? "Action",
      value: null,
      disabled: false,
    });
  }
  return entries;
};

export const initialActiveKey = <V extends string>(
  entries: readonly NavEntry<V>[],
  selectedValues: readonly V[],
): string | null => {
  const selected = new Set<string>(selectedValues);
  const chosen = entries.find(
    (entry) => entry.kind === "option" && entry.value !== null && !entry.disabled && selected.has(entry.value),
  );
  if (chosen !== undefined) return chosen.key;
  return entries.find((entry) => !entry.disabled)?.key ?? null;
};

export const resolveActiveKey = <V extends string>(
  entries: readonly NavEntry<V>[],
  activeKey: string | null,
  selectedValues: readonly V[],
): string | null => {
  const active = activeKey === null ? undefined : entries.find((entry) => entry.key === activeKey);
  if (active !== undefined && !active.disabled) return active.key;
  const selected = new Set<string>(selectedValues);
  const chosen = entries.find(
    (entry) => entry.kind === "option" && entry.value !== null && !entry.disabled && selected.has(entry.value),
  );
  if (chosen !== undefined) return chosen.key;
  return entries.find((entry) => !entry.disabled)?.key ?? null;
};

export const edgeActiveKey = <V extends string>(
  entries: readonly NavEntry<V>[],
  edge: "first" | "last",
): string | null => {
  const enabled = entries.filter((entry) => !entry.disabled);
  if (enabled.length === 0) return null;
  return edge === "first" ? enabled[0]!.key : enabled[enabled.length - 1]!.key;
};

export const moveActiveKey = <V extends string>(
  entries: readonly NavEntry<V>[],
  activeKey: string | null,
  delta: number,
): string | null => {
  if (delta === 0) return activeKey;
  const enabled = entries.filter((entry) => !entry.disabled);
  if (enabled.length === 0) return null;
  const direction = Math.sign(delta);
  const stride = Math.abs(delta);
  const currentIndex = enabled.findIndex((entry) => entry.key === activeKey);
  if (currentIndex >= 0) {
    const nextIndex = Math.max(0, Math.min(enabled.length - 1, currentIndex + delta));
    return enabled[nextIndex]!.key;
  }
  const activeIndex = entries.findIndex((entry) => entry.key === activeKey);
  if (activeIndex < 0) return enabled[direction > 0 ? 0 : enabled.length - 1]!.key;
  if (direction > 0) {
    const candidate = enabled.findIndex((entry) => entries.indexOf(entry) > activeIndex);
    if (candidate < 0) return activeKey;
    const nextIndex = Math.max(0, Math.min(enabled.length - 1, candidate + (stride - 1)));
    return enabled[nextIndex]!.key;
  }
  let candidate = -1;
  for (let index = enabled.length - 1; index >= 0; index -= 1) {
    if (entries.indexOf(enabled[index]!) < activeIndex) {
      candidate = index;
      break;
    }
  }
  if (candidate < 0) return activeKey;
  const nextIndex = Math.max(0, Math.min(enabled.length - 1, candidate - (stride - 1)));
  return enabled[nextIndex]!.key;
};

export const typeaheadIsActive = (state: TypeaheadState, now: number): boolean =>
  state.buffer !== "" && now - state.at < TYPEAHEAD_RESET_MS && now >= state.at;

export const typeaheadSpaceChooses = (state: TypeaheadState, now: number): boolean =>
  !typeaheadIsActive(state, now) || state.buffer.endsWith(" ");

export const typeaheadAcceptsKey = (key: string, open: boolean): boolean =>
  open ? /^[^\s\p{C}]$/u.test(key) : /^[\p{L}\p{N}]$/u.test(key);

const typeaheadMatches = <V extends string>(entries: readonly NavEntry<V>[], buffer: string): NavEntry<V>[] =>
  entries.filter(
    (entry) => entry.kind === "option" && !entry.disabled && normalizeSelectText(entry.label).startsWith(buffer),
  );

const nextTypeaheadMatch = <V extends string>(
  entries: readonly NavEntry<V>[],
  activeKey: string | null,
  matches: readonly NavEntry<V>[],
): string => {
  const activeIndex = activeKey === null ? -1 : entries.findIndex((entry) => entry.key === activeKey);
  const match =
    activeIndex >= 0 ? (matches.find((entry) => entries.indexOf(entry) > activeIndex) ?? matches[0]) : matches[0];
  return match!.key;
};

export const typeaheadStep = <V extends string>(
  entries: readonly NavEntry<V>[],
  state: TypeaheadState,
  key: string,
  now: number,
  activeKey: string | null,
): { state: TypeaheadState; activeKey: string | null } => {
  const char = normalizeSelectText(key);
  if (char.length !== 1) return { state, activeKey };
  if (!typeaheadIsActive(state, now)) {
    const nextState: TypeaheadState = { buffer: char, at: now, cycling: false };
    const matches = typeaheadMatches(entries, char);
    if (matches.length === 0) return { state: nextState, activeKey };
    return { state: nextState, activeKey: nextTypeaheadMatch(entries, activeKey, matches) };
  }
  if (state.cycling === true && state.buffer === char) {
    const nextState: TypeaheadState = { buffer: char, at: now, cycling: true };
    const matches = typeaheadMatches(entries, char);
    if (matches.length === 0) return { state: nextState, activeKey };
    return { state: nextState, activeKey: nextTypeaheadMatch(entries, activeKey, matches) };
  }
  const candidate = state.buffer + char;
  const longer = typeaheadMatches(entries, candidate);
  if (longer.length > 0) {
    const nextState: TypeaheadState = { buffer: candidate, at: now, cycling: false };
    const active = activeKey === null ? undefined : entries.find((entry) => entry.key === activeKey);
    if (
      active !== undefined &&
      active.kind === "option" &&
      !active.disabled &&
      normalizeSelectText(active.label).startsWith(candidate)
    ) {
      return { state: nextState, activeKey };
    }
    return { state: nextState, activeKey: nextTypeaheadMatch(entries, activeKey, longer) };
  }
  const repeated = [...candidate].every((letter) => letter === char);
  if (repeated) {
    const matches = typeaheadMatches(entries, char);
    const nextState: TypeaheadState = { buffer: char, at: now, cycling: true };
    if (matches.length === 0) return { state: nextState, activeKey };
    return { state: nextState, activeKey: nextTypeaheadMatch(entries, activeKey, matches) };
  }
  return { state: { buffer: candidate, at: now, cycling: false }, activeKey };
};

export const optionLocked = <V extends string>(
  option: SelectOptionData<V>,
  values: readonly V[],
  minSelected = 0,
): boolean => {
  if (option.disabled === true) return true;
  if (!values.includes(option.value)) return false;
  return new Set(values).size <= minSelected;
};

export const toggleSelectValue = <V extends string>(
  options: readonly SelectOptionData<V>[],
  values: readonly V[],
  value: V,
  minSelected = 0,
): V[] | null => {
  const option = options.find((candidate) => candidate.value === value);
  if (option === undefined || option.disabled === true) return null;
  const chosen = new Set<string>(values);
  if (chosen.has(value)) {
    if (chosen.size <= minSelected) return null;
    chosen.delete(value);
  } else {
    chosen.add(value);
  }
  return options.filter((candidate) => chosen.has(candidate.value)).map((candidate) => candidate.value);
};

export const selectAllValues = <V extends string>(options: readonly SelectOptionData<V>[]): V[] =>
  options.filter((option) => option.disabled !== true).map((option) => option.value);

export const allSelectValuesChosen = <V extends string>(
  options: readonly SelectOptionData<V>[],
  values: readonly V[],
): boolean => {
  const selectable = options.filter((option) => option.disabled !== true);
  if (selectable.length === 0) return false;
  const chosen = new Set<string>(values);
  return selectable.every((option) => chosen.has(option.value));
};

export const multiTriggerSummary = <V extends string>(
  options: readonly SelectOptionData<V>[],
  values: readonly V[],
  labels: { allLabel?: string; emptyLabel?: string },
): { text: string; muted: boolean } => {
  const chosen = new Set<string>(values);
  const selected = options.filter((option) => chosen.has(option.value));
  if (selected.length === 0) return { text: labels.emptyLabel ?? "", muted: true };
  if (allSelectValuesChosen(options, values) && labels.allLabel !== undefined) {
    return { text: labels.allLabel, muted: false };
  }
  return { text: selected.map((option) => option.label).join(", "), muted: false };
};
