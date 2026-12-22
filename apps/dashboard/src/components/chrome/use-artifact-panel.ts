import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { parseThreadHash, threadHashUrl } from "../comments/comment-thread-navigation.ts";
import { readCommentsVisible, writeCommentsVisible, type CommentStorage } from "../comments/comment-visibility.ts";

export type ArtifactPanelName = "comments" | "history" | "suggestions" | "inspector";
export type ArtifactPanelState = ArtifactPanelName | null;

export const artifactPanelAfterToggle = (current: ArtifactPanelState, panel: ArtifactPanelName): ArtifactPanelState =>
  current === panel ? null : panel;

const NARROW_QUERY = "(max-width: 680px)";

type BrowserWindow = {
  matchMedia?: (query: string) => { matches: boolean };
  location?: { hash?: string; href?: string };
  history?: { state?: unknown; replaceState?: (data: unknown, unused: string, url: string) => void };
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
};

const browserWindow = (): BrowserWindow | null => (globalThis as { window?: BrowserWindow }).window ?? null;

export const narrowPanelViewport = (): boolean => browserWindow()?.matchMedia?.(NARROW_QUERY).matches === true;

export const hashAfterPanelChange = (href: string, panel: ArtifactPanelState): string =>
  panel === "comments" ? href : threadHashUrl(href, null);

export function initialArtifactPanel({
  storedVisible,
  hash,
  narrow,
}: {
  storedVisible: boolean;
  hash: string;
  narrow: boolean;
}): ArtifactPanelState {
  if (parseThreadHash(hash) !== null) return "comments";
  if (narrow) return null;
  return storedVisible ? "comments" : null;
}

export type ArtifactPanelController = {
  panel: ArtifactPanelState;
  open: (panel: ArtifactPanelName) => void;
  toggle: (panel: ArtifactPanelName) => void;
  close: () => void;
};

export type UseArtifactPanelOptions = {
  commentStorage?: CommentStorage | null;
  narrow?: boolean;
  initial?: ArtifactPanelState;
};

const clearThreadHash = (next: ArtifactPanelState) => {
  const win = browserWindow();
  if (win?.location === undefined || win.history?.replaceState === undefined) return;
  const href = win.location.href ?? "";
  const updated = hashAfterPanelChange(href, next);
  if (updated === href) return;
  win.history.replaceState(win.history.state ?? null, "", updated);
};

export function useArtifactPanel(options: UseArtifactPanelOptions = {}): ArtifactPanelController {
  const { commentStorage = null, narrow } = options;
  const [panel, setPanel] = useState<ArtifactPanelState>(() => {
    if (options.initial !== undefined) return options.initial;
    const narrowNow = narrow ?? narrowPanelViewport();
    const hash = browserWindow()?.location?.hash ?? "";
    return initialArtifactPanel({
      storedVisible: readCommentsVisible(commentStorage, false),
      hash,
      narrow: narrowNow,
    });
  });
  const storageRef = useRef(commentStorage);
  storageRef.current = commentStorage;
  const panelRef = useRef(panel);
  panelRef.current = panel;

  const settle = useCallback((next: ArtifactPanelState) => {
    panelRef.current = next;
    setPanel(next);
    writeCommentsVisible(storageRef.current, next === "comments");
    if (next !== "comments") clearThreadHash(next);
  }, []);
  const open = useCallback(
    (name: ArtifactPanelName) => {
      settle(name);
    },
    [settle],
  );
  const toggle = useCallback(
    (name: ArtifactPanelName) => {
      settle(artifactPanelAfterToggle(panelRef.current, name));
    },
    [settle],
  );
  const close = useCallback(() => {
    settle(null);
  }, [settle]);

  useEffect(() => {
    const win = browserWindow();
    if (win?.addEventListener === undefined || win.removeEventListener === undefined) return;
    const onHash = () => {
      if (parseThreadHash(win.location?.hash ?? "") !== null) {
        panelRef.current = "comments";
        setPanel("comments");
      }
    };
    win.addEventListener("hashchange", onHash);
    return () => win.removeEventListener?.("hashchange", onHash);
  }, []);

  return useMemo(() => ({ panel, open, toggle, close }), [close, open, panel, toggle]);
}
