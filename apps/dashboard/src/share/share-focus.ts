import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

export type ShareFocus = (...keys: string[]) => void;

export const SHARE_TITLE_FOCUS = "title";

export function useShareFocus(root: RefObject<HTMLElement | null>, title: RefObject<HTMLElement | null>) {
  const wanted = useRef<string[] | null>(null);
  const [request, setRequest] = useState(0);

  const focusNow = useCallback(
    (keys: readonly string[]) => {
      const surface = root.current?.closest('[role="dialog"]') ?? root.current;
      for (const key of keys) {
        const marked =
          key === SHARE_TITLE_FOCUS
            ? title.current
            : surface?.querySelector<HTMLElement>(`[data-share-focus="${CSS.escape(key)}"]`);
        const target = marked?.matches("button, input, [tabindex]")
          ? marked
          : marked?.querySelector<HTMLElement>("button");
        if (target === null || target === undefined) continue;
        target.focus({ preventScroll: key === SHARE_TITLE_FOCUS });
        if (document.activeElement === target) return;
      }
      title.current?.focus({ preventScroll: true });
    },
    [root, title],
  );

  const focusOn = useCallback<ShareFocus>((...keys) => {
    wanted.current = keys;
    setRequest((current) => current + 1);
  }, []);

  useEffect(() => {
    const keys = wanted.current;
    if (keys === null) return;
    wanted.current = null;
    focusNow(keys);
  }, [focusNow, request]);

  return { focusOn, focusNow };
}
