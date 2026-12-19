export type WritingTarget = {
  readonly isContentEditable?: boolean;
  closest?: (selector: string) => unknown;
};

export const writingTarget = (target: unknown): boolean => {
  if (typeof target !== "object" || target === null) return false;
  const element = target as WritingTarget;
  if (element.isContentEditable === true) return true;
  if (typeof element.closest !== "function") return false;
  return element.closest("input, textarea, select, [role=\"combobox\"], [contenteditable='true']") !== null;
};

export type ReadingKeyEvent = {
  readonly key: string;
  readonly defaultPrevented?: boolean;
  readonly isComposing?: boolean;
  readonly repeat?: boolean;
  readonly metaKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly altKey?: boolean;
  readonly shiftKey?: boolean;
};

export const readingKeyAction = (
  event: ReadingKeyEvent,
  context: { writing: boolean; reading: boolean; canPlay: boolean },
): "enter" | "exit" | null => {
  if (event.defaultPrevented === true || event.isComposing === true || event.repeat === true) return null;
  if (event.metaKey === true || event.ctrlKey === true || event.altKey === true || event.shiftKey === true) return null;
  if (context.writing) return null;
  if (event.key.toLowerCase() !== "f") return null;
  if (context.reading) return "exit";
  return context.canPlay ? "enter" : null;
};
