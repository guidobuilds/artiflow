import { createContext, useContext } from "react";

export type PropertyEdits = {
  readonly hold: (field: string, save: () => void) => void;
  readonly release: (field: string) => void;
  readonly flush: () => void;
  readonly discard: () => void;
  readonly holding: () => boolean;
};

export const createPropertyEdits = (): PropertyEdits => {
  let held = new Map<string, () => void>();
  const empty = (): readonly (() => void)[] => {
    const saves = [...held.values()];
    held = new Map();
    return saves;
  };
  return {
    hold: (field, save) => {
      held.set(field, save);
    },
    release: (field) => {
      held.delete(field);
    },
    flush: () => {
      for (const save of empty()) save();
    },
    discard: () => {
      empty();
    },
    holding: () => held.size > 0,
  };
};

const PropertyEditsContext = createContext<PropertyEdits | null>(null);

export const PropertyEditsProvider = PropertyEditsContext.Provider;

export const usePropertyEdits = (): PropertyEdits | null => useContext(PropertyEditsContext);
