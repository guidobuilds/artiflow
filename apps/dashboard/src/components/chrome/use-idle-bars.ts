import { useCallback, useEffect, useRef, useState } from "react";

export const IDLE_BARS_DELAY_MS = 2600;

export type IdleBarsBlockers = {
  readonly active: boolean;
  readonly panel: boolean;
  readonly menu: boolean;
  readonly window: boolean;
  readonly composer: boolean;
  readonly focusInBars: boolean;
  readonly selection: boolean;
};

type IdleSelection = { toString(): string };
type IdleElement = { closest(selector: string): IdleElement | null };
type IdleWindow = {
  addEventListener(type: string, listener: () => void, options?: { passive?: boolean }): void;
  removeEventListener(type: string, listener: () => void): void;
  setTimeout(handler: () => void, timeout?: number): number;
  clearTimeout(id: number): void;
  getSelection?: () => IdleSelection | null;
};
type IdleDocument = {
  activeElement: IdleElement | null;
  querySelector(selector: string): IdleElement | null;
};
type IdleGlobals = {
  window?: IdleWindow;
  document?: IdleDocument;
  performance?: { now(): number };
};

const env = (): IdleGlobals => globalThis as IdleGlobals;
const clock = (): number => env().performance?.now() ?? Date.now();

export const idleBarsBlocked = (blockers: IdleBarsBlockers): boolean =>
  !blockers.active ||
  blockers.panel ||
  blockers.menu ||
  blockers.window ||
  blockers.composer ||
  blockers.focusInBars ||
  blockers.selection;

export const idleBarsIdle = (input: {
  readonly lastActivity: number;
  readonly now: number;
  readonly blockers: IdleBarsBlockers;
}): boolean => !idleBarsBlocked(input.blockers) && input.now - input.lastActivity >= IDLE_BARS_DELAY_MS;

const domBlockers = (active: boolean): IdleBarsBlockers => {
  const win = env().window;
  const doc = env().document;
  const focused = doc?.activeElement ?? null;
  const selection = win?.getSelection?.() ?? null;
  return {
    active,
    panel: doc?.querySelector("[data-artifact-frame] aside") !== null && doc !== undefined,
    menu:
      doc?.querySelector('[role="menu"], [role="combobox"][aria-expanded="true"], [aria-label="Selection actions"]') !==
        null && doc !== undefined,
    window: doc?.querySelector('[role="dialog"]') !== null && doc !== undefined,
    composer: doc?.querySelector("[data-comment-draft]") !== null && doc !== undefined,
    focusInBars: focused !== null && focused.closest("[data-artifact-bar], [role='toolbar']") !== null,
    selection: selection !== null && selection.toString().trim() !== "",
  };
};

export function useIdleBars({ active }: { active: boolean }): { idle: boolean; wake: () => void } {
  const [idle, setIdle] = useState(false);
  const activeRef = useRef(active);
  const lastActivity = useRef(0);
  const timer = useRef<number | null>(null);
  const wakeRef = useRef<() => void>(() => {});

  const clearTimer = () => {
    if (timer.current === null) return;
    env().window?.clearTimeout(timer.current);
    timer.current = null;
  };

  const arm = () => {
    clearTimer();
    const win = env().window;
    if (win === undefined || !activeRef.current) return;
    const remaining = IDLE_BARS_DELAY_MS - (clock() - lastActivity.current);
    if (remaining <= 0) {
      const blockers = domBlockers(activeRef.current);
      setIdle(
        !idleBarsBlocked(blockers) && idleBarsIdle({ lastActivity: lastActivity.current, now: clock(), blockers }),
      );
      return;
    }
    timer.current = win.setTimeout(function check() {
      timer.current = null;
      if (!activeRef.current) return;
      const winNow = env().window;
      if (winNow === undefined) return;
      const left = IDLE_BARS_DELAY_MS - (clock() - lastActivity.current);
      if (left > 0) {
        timer.current = winNow.setTimeout(check, Math.ceil(left));
        return;
      }
      const blockers = domBlockers(activeRef.current);
      setIdle(
        !idleBarsBlocked(blockers) && idleBarsIdle({ lastActivity: lastActivity.current, now: clock(), blockers }),
      );
    }, Math.ceil(remaining));
  };

  wakeRef.current = () => {
    lastActivity.current = clock();
    setIdle(false);
    arm();
  };

  useEffect(() => {
    activeRef.current = active;
    clearTimer();
    const win = env().window;
    if (!active || win === undefined) {
      lastActivity.current = clock();
      setIdle(false);
      return;
    }
    lastActivity.current = clock();
    setIdle(false);
    const onActivity = () => wakeRef.current();
    win.addEventListener("mousemove", onActivity, { passive: true });
    win.addEventListener("keydown", onActivity);
    win.addEventListener("touchstart", onActivity, { passive: true });
    win.addEventListener("touchmove", onActivity, { passive: true });
    win.addEventListener("wheel", onActivity, { passive: true });
    win.addEventListener("focusin", onActivity);
    win.addEventListener("focusout", onActivity);
    arm();
    return () => {
      clearTimer();
      win.removeEventListener("mousemove", onActivity);
      win.removeEventListener("keydown", onActivity);
      win.removeEventListener("touchstart", onActivity);
      win.removeEventListener("touchmove", onActivity);
      win.removeEventListener("wheel", onActivity);
      win.removeEventListener("focusin", onActivity);
      win.removeEventListener("focusout", onActivity);
    };
  }, [active]);

  const wake = useCallback(() => wakeRef.current(), []);

  return { idle, wake };
}
