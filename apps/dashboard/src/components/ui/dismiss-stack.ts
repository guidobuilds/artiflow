export const DISMISS_LEVEL = {
  tabList: 4,
  oldVersion: 5,
  play: 8,
  fullScreen: 9,
  selection: 10,
  tool: 15,
  interaction: 20,
  panel: 40,
  rename: 50,
  inspectorField: 55,
  selectionBar: 55,
  popover: 60,
  dialog: 70,
  confirmation: 75,
  commentPick: 80,
  textEdit: 85,
  textEditPopover: 86,
  commentField: 90,
  commentConfirm: 92,
  commentMenu: 95,
  share: 96,
} as const;

export type DismissLevel = (typeof DISMISS_LEVEL)[keyof typeof DISMISS_LEVEL];

type DismissEntry = { readonly order: number; readonly level: number; readonly close: () => void };

export type DismissKey = {
  readonly key: string;
  readonly isComposing?: boolean;
  preventDefault: () => void;
  stopPropagation: () => void;
};

export type DismissStack = {
  readonly register: (level: number, close: () => void) => () => void;
  readonly block: (level?: number) => () => void;
  readonly blocked: () => boolean;
  readonly top: () => DismissEntry | null;
  readonly size: () => number;
  readonly dismissTop: () => boolean;
  readonly handleKey: (event: DismissKey) => boolean;
};

export const createDismissStack = (): DismissStack => {
  let entries: DismissEntry[] = [];
  let counter = 0;
  let blockers: { readonly level: number }[] = [];
  const top = (): DismissEntry | null =>
    entries.reduce<DismissEntry | null>((best, entry) => {
      if (best === null) return entry;
      if (entry.level !== best.level) return entry.level > best.level ? entry : best;
      return entry.order > best.order ? entry : best;
    }, null);
  const blockLevel = (): number | null =>
    blockers.length === 0 ? null : Math.max(...blockers.map((entry) => entry.level));
  const shielded = (entry: DismissEntry): boolean => {
    const level = blockLevel();
    return level !== null && entry.level <= level;
  };
  const dismissTop = (): boolean => {
    const entry = top();
    if (entry === null || shielded(entry)) return false;
    entry.close();
    return true;
  };
  return {
    register: (level, close) => {
      counter += 1;
      const entry: DismissEntry = { order: counter, level, close };
      entries = [...entries, entry];
      return () => {
        entries = entries.filter((candidate) => candidate !== entry);
      };
    },
    block: (level = DISMISS_LEVEL.dialog) => {
      const token = { level };
      blockers = [...blockers, token];
      let released = false;
      return () => {
        if (released) return;
        released = true;
        blockers = blockers.filter((candidate) => candidate !== token);
      };
    },
    blocked: () => blockers.length > 0,
    top,
    size: () => entries.length,
    dismissTop,
    handleKey: (event) => {
      if (event.key !== "Escape" || event.isComposing === true) return false;
      const entry = top();
      if (entry === null || shielded(entry)) return false;
      event.preventDefault();
      event.stopPropagation();
      return dismissTop();
    },
  };
};

export const dismissStack = createDismissStack();

export const dismissTopLayer = (): boolean => dismissStack.dismissTop();
