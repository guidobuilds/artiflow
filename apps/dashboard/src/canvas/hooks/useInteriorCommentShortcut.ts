import { useEffect, useRef } from "react";

export function useInteriorCommentShortcut({
  enabled,
  onComment,
}: {
  enabled: boolean;
  onComment: () => void;
}): void {
  const latest = useRef(onComment);
  latest.current = onComment;
  useEffect(() => {
    if (!enabled) return;
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (!(event.metaKey || event.ctrlKey) || !event.altKey || event.shiftKey) return;
      if (event.key.toLowerCase() !== "m") return;
      const target = event.target;
      if (target instanceof HTMLElement && target.closest("input, textarea, select, [contenteditable]")) return;
      event.preventDefault();
      latest.current();
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, [enabled]);
}
