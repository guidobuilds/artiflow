import { useCallback, useEffect, useRef, useState } from "react";

export function usePageShortcuts({ playing }: { playing: boolean }) {
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [shortcutsOpener, setShortcutsOpener] = useState<"dock" | "title">("title");
  const dockRef = useRef<HTMLButtonElement>(null);
  const openShortcutsFromDock = useCallback(() => {
    setShortcutsOpen((open) => {
      if (!open) setShortcutsOpener("dock");
      return !open;
    });
  }, []);
  const onShortcutsOpenChange = useCallback((open: boolean) => {
    if (open) setShortcutsOpener("title");
    setShortcutsOpen(open);
  }, []);
  const toggleShortcuts = useCallback(() => {
    setShortcutsOpen((open) => {
      if (!open) setShortcutsOpener("title");
      return !open;
    });
  }, []);
  useEffect(() => {
    if (!playing) return;
    setShortcutsOpen(false);
  }, [playing]);

  return {
    shortcutsOpen,
    setShortcutsOpen,
    shortcutsOpener,
    dockRef,
    openShortcutsFromDock,
    onShortcutsOpenChange,
    toggleShortcuts,
  };
}
