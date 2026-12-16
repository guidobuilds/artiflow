export const DISMISS_LEVEL = {
  oldVersion: 5,
  selection: 10,
  interaction: 20,
  panel: 40,
  rename: 50,
  popover: 60,
  dialog: 70,
  commentPick: 80,
  textEdit: 85,
  commentField: 90,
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
  readonly block: () => () => void;
  readonly blocked: () => boolean;
  readonly top: () => DismissEntry | null;
  readonly size: () => number;
  readonly dismissTop: () => boolean;
  readonly handleKey: (event: DismissKey) => boolean;
};

export const createDismissStack = (): DismissStack => {
  let entries: DismissEntry[] = [];
  let counter = 0;
  let blockers = 0;
  const top = (): DismissEntry | null =>
    entries.reduce<DismissEntry | null>((best, entry) => {
      if (best === null) return entry;
      if (entry.level !== best.level) return entry.level > best.level ? entry : best;
      return entry.order > best.order ? entry : best;
    }, null);
  const dismissTop = (): boolean => {
    const entry = top();
    if (entry === null || blockers > 0) return false;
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
    block: () => {
      blockers += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        blockers -= 1;
      };
    },
    blocked: () => blockers > 0,
    top,
    size: () => entries.length,
    dismissTop,
    handleKey: (event) => {
      if (event.key !== "Escape" || event.isComposing === true) return false;
      if (blockers > 0) return false;
      if (top() === null) return false;
      event.preventDefault();
      event.stopPropagation();
      return dismissTop();
    },
  };
};

export const dismissStack = createDismissStack();

export const dismissTopLayer = (): boolean => dismissStack.dismissTop();
