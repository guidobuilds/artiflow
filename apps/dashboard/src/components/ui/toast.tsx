import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";

import { cn } from "@/lib/utils.ts";
import { DISMISS_LEVEL } from "@/components/ui/dismiss-stack.ts";
import { Icon } from "@/components/ui/icon.tsx";
import { useDismissLayer } from "@/components/ui/use-dismiss-layer.ts";

export type ToastTone = "success" | "info" | "progress" | "error";

export type ToastAction = { label: string; onAction: () => void };

export type ToastOptions = {
  tone?: ToastTone;
  key?: string;
  action?: ToastAction;
};

type ToastItem = {
  id: number;
  key: string | null;
  message: string;
  tone: ToastTone;
  action?: ToastAction;
  durationMs: number | null;
  createdAt: number;
  seq: number;
};

type ToastContextValue = {
  toast: (message: string, options?: ToastOptions) => void;
  dismissToast: (key?: string) => void;
  clearToasts: () => void;
};

type ToastTimer = {
  handle: ReturnType<typeof setTimeout> | null;
  remaining: number;
  startedAt: number | null;
};

type HoldReason = "hover" | "focus";

const ToastContext = createContext<ToastContextValue | null>(null);

export function useToast(): ToastContextValue {
  const value = useContext(ToastContext);
  if (!value) throw new Error("useToast must be used inside <ToastProvider>");
  return value;
}

export function useOptionalToast(): ToastContextValue["toast"] | null {
  return useContext(ToastContext)?.toast ?? null;
}

const TOAST_MS = 4000;
const MOBILE_QUERY = "(max-width: 680px)";

const durationOf = (tone: ToastTone): number | null => {
  if (tone === "success") return TOAST_MS;
  if (tone === "info") return 6000;
  return null;
};

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const [mobile, setMobile] = useState(false);
  const itemsRef = useRef<ToastItem[]>([]);
  const timersRef = useRef(new Map<number, ToastTimer>());
  const holdsRef = useRef(new Map<number, Set<HoldReason>>());
  const nextId = useRef(0);
  const nextSeq = useRef(0);
  const mobileRef = useRef(false);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const regionRef = useRef<HTMLDivElement | null>(null);
  const visibleErrorsRef = useRef<ToastItem[]>([]);
  const focusedErrorRef = useRef<number | null>(null);
  const [focusedErrorId, setFocusedErrorId] = useState<number | null>(null);

  const clearTimer = useCallback((id: number) => {
    const entry = timersRef.current.get(id);
    if (entry === undefined) return;
    if (entry.handle !== null) clearTimeout(entry.handle);
    timersRef.current.delete(id);
  }, []);

  const commit = useCallback(
    (next: ToastItem[]) => {
      const previous = itemsRef.current;
      const nextIds = new Set(next.map((item) => item.id));
      let activeWasRemoved = false;
      for (const item of previous) {
        if (nextIds.has(item.id)) continue;
        clearTimer(item.id);
        holdsRef.current.delete(item.id);
        if (item.id === focusedErrorRef.current) {
          focusedErrorRef.current = null;
          setFocusedErrorId(null);
        }
        if (typeof document === "undefined") continue;
        const node = document.querySelector(`[data-toast-id="${item.id}"]`);
        if (node !== null && document.activeElement !== null && node.contains(document.activeElement)) {
          activeWasRemoved = true;
        }
      }
      itemsRef.current = next;
      setItems(next);
      if (!activeWasRemoved || typeof window === "undefined") return;
      window.requestAnimationFrame(() => {
        const target = previousFocusRef.current;
        previousFocusRef.current = null;
        if (target !== null && target.isConnected) {
          target.focus({ preventScroll: true });
          return;
        }
        const fallback = document.querySelector<HTMLElement>(".doc-editor-content, [contenteditable='true']");
        fallback?.focus({ preventScroll: true });
      });
    },
    [clearTimer],
  );

  const removeItem = useCallback(
    (id: number) => {
      commit(itemsRef.current.filter((item) => item.id !== id));
    },
    [commit],
  );

  const armTimer = useCallback(
    (id: number) => {
      const entry = timersRef.current.get(id);
      if (entry === undefined || entry.handle !== null) return;
      const holds = holdsRef.current.get(id);
      const hidden = typeof document !== "undefined" && document.visibilityState === "hidden";
      if ((holds !== undefined && holds.size > 0) || hidden) return;
      entry.startedAt = Date.now();
      entry.handle = setTimeout(() => {
        timersRef.current.delete(id);
        removeItem(id);
      }, entry.remaining);
    },
    [removeItem],
  );

  const pauseTimer = useCallback((id: number) => {
    const entry = timersRef.current.get(id);
    if (entry === undefined || entry.handle === null) return;
    clearTimeout(entry.handle);
    if (entry.startedAt !== null) {
      entry.remaining = Math.max(0, entry.remaining - (Date.now() - entry.startedAt));
    }
    entry.handle = null;
    entry.startedAt = null;
  }, []);

  const startTimer = useCallback(
    (id: number, durationMs: number | null) => {
      clearTimer(id);
      if (durationMs === null) return;
      timersRef.current.set(id, { handle: null, remaining: durationMs, startedAt: null });
      armTimer(id);
    },
    [armTimer, clearTimer],
  );

  const hold = useCallback(
    (id: number, reason: HoldReason) => {
      const holds = holdsRef.current.get(id) ?? new Set<HoldReason>();
      holds.add(reason);
      holdsRef.current.set(id, holds);
      pauseTimer(id);
    },
    [pauseTimer],
  );

  const release = useCallback(
    (id: number, reason: HoldReason) => {
      const holds = holdsRef.current.get(id);
      if (holds === undefined) return;
      holds.delete(reason);
      if (holds.size > 0) return;
      holdsRef.current.delete(id);
      armTimer(id);
    },
    [armTimer],
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    const media = window.matchMedia(MOBILE_QUERY);
    const sync = (): void => {
      mobileRef.current = media.matches;
      setMobile(media.matches);
    };
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const onVisibility = (): void => {
      if (document.visibilityState === "hidden") {
        for (const id of timersRef.current.keys()) pauseTimer(id);
        return;
      }
      for (const id of Array.from(timersRef.current.keys())) {
        const holds = holdsRef.current.get(id);
        if (holds === undefined || holds.size === 0) armTimer(id);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [armTimer, pauseTimer]);

  useEffect(
    () => () => {
      for (const id of Array.from(timersRef.current.keys())) clearTimer(id);
      holdsRef.current.clear();
    },
    [clearTimer],
  );

  const show = useCallback(
    (message: string, options?: ToastOptions) => {
      const tone = options?.tone ?? "success";
      const key = options?.key ?? null;
      const action = options?.action;
      if (options === undefined) {
        const preserved = itemsRef.current.filter((item) => item.tone === "error" && item.key !== null);
        const preservedIds = new Set(preserved.map((item) => item.id));
        for (const item of itemsRef.current) {
          if (preservedIds.has(item.id)) continue;
          clearTimer(item.id);
          holdsRef.current.delete(item.id);
        }
        const id = (nextId.current += 1);
        const seq = (nextSeq.current += 1);
        const item: ToastItem = {
          id,
          key: null,
          message,
          tone: "success",
          durationMs: TOAST_MS,
          createdAt: Date.now(),
          seq,
        };
        const next = [...preserved, item];
        itemsRef.current = next;
        setItems(next);
        startTimer(id, item.durationMs);
        return;
      }
      const existing = key === null ? undefined : itemsRef.current.find((item) => item.key === key);
      if (existing !== undefined) {
        const updated: ToastItem = {
          ...existing,
          message,
          tone,
          action,
          durationMs: durationOf(tone),
          seq: (nextSeq.current += 1),
        };
        const next = itemsRef.current.map((item) => (item.id === existing.id ? updated : item));
        itemsRef.current = next;
        setItems(next);
        startTimer(existing.id, updated.durationMs);
        return;
      }
      const id = (nextId.current += 1);
      const item: ToastItem = {
        id,
        key,
        message,
        tone,
        action,
        durationMs: durationOf(tone),
        createdAt: Date.now(),
        seq: (nextSeq.current += 1),
      };
      const limit = mobileRef.current ? 2 : 3;
      const next = [...itemsRef.current, item];
      while (next.length > limit) {
        const dropIndex = next.findIndex(
          (candidate, index) => index < next.length - 1 && (candidate.tone === "success" || candidate.tone === "info"),
        );
        if (dropIndex === -1) break;
        const dropped = next[dropIndex];
        next.splice(dropIndex, 1);
        if (dropped !== undefined) {
          clearTimer(dropped.id);
          holdsRef.current.delete(dropped.id);
        }
      }
      itemsRef.current = next;
      setItems(next);
      startTimer(id, item.durationMs);
    },
    [clearTimer, startTimer],
  );

  const dismissToast = useCallback(
    (key?: string) => {
      if (key === undefined) {
        commit([]);
        return;
      }
      commit(itemsRef.current.filter((item) => item.key !== key));
    },
    [commit],
  );

  const clearToasts = useCallback(() => {
    commit([]);
  }, [commit]);

  const closeFocusedError = useCallback(() => {
    const id = focusedErrorRef.current;
    if (id !== null) removeItem(id);
  }, [removeItem]);

  useDismissLayer(focusedErrorId !== null, closeFocusedError, DISMISS_LEVEL.commentMenu);

  const errorItems = useMemo(
    () => items.filter((item) => item.tone === "error").sort((left, right) => right.seq - left.seq),
    [items],
  );
  const statusItems = useMemo(() => items.filter((item) => item.tone !== "error"), [items]);
  const maxVisible = mobile ? 2 : 3;
  const visibleErrors = errorItems.slice(0, maxVisible);
  const remainingSlots = Math.max(0, maxVisible - visibleErrors.length);
  const visibleStatuses = remainingSlots === 0 ? [] : statusItems.slice(-remainingSlots);
  const hiddenCount = items.length - visibleErrors.length - visibleStatuses.length;
  visibleErrorsRef.current = visibleErrors;

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "F8" || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const newest = visibleErrorsRef.current[0];
      if (newest === undefined) return;
      const card = document.querySelector<HTMLElement>(`[data-toast-id="${newest.id}"]`);
      if (card === null) return;
      const active = document.activeElement;
      if (active instanceof HTMLElement && regionRef.current?.contains(active) !== true) {
        previousFocusRef.current = active;
      }
      event.preventDefault();
      const target =
        card.querySelector<HTMLElement>(
          "button[data-toast-action], button[aria-label='Dismiss notification'], button",
        ) ?? card;
      target.focus({ preventScroll: true });
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const onFocusCapture = (event: ReactFocusEvent<HTMLDivElement>): void => {
    const related = event.relatedTarget;
    if (related instanceof HTMLElement && !event.currentTarget.contains(related)) {
      previousFocusRef.current = related;
    }
  };

  const onCardKeyDown = (item: ToastItem, event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    removeItem(item.id);
  };

  const cardFor = (item: ToastItem) => {
    const error = item.tone === "error";
    const success = item.tone === "success";
    const info = item.tone === "info";
    const progress = item.tone === "progress";
    return (
      <div
        key={item.id}
        data-toast-id={item.id}
        data-toast-key={item.key ?? undefined}
        data-toast-tone={item.tone}
        data-toast-seq={item.seq}
        {...(error
          ? {
              tabIndex: -1,
              "aria-keyshortcuts": "F8",
              title: "Press F8 to focus notifications",
              onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => onCardKeyDown(item, event),
            }
          : {})}
        onMouseEnter={() => hold(item.id, "hover")}
        onMouseLeave={() => release(item.id, "hover")}
        onFocus={() => {
          hold(item.id, "focus");
          if (error) {
            focusedErrorRef.current = item.id;
            setFocusedErrorId(item.id);
          }
        }}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) {
            release(item.id, "focus");
            if (error && focusedErrorRef.current === item.id) {
              focusedErrorRef.current = null;
              setFocusedErrorId(null);
            }
          }
        }}
        className={cn(
          "pointer-events-auto flex min-h-10 w-full max-w-[420px] items-center gap-2 rounded-[10px] border px-[14px] py-[6px] text-[13px] leading-[1.4] animate-pop-in motion-reduce:animate-none max-[680px]:min-h-11",
          error &&
            "pr-1 text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent max-[680px]:pr-0",
          success && "border-fg bg-fg text-bg",
          (info || progress) && "border-line-strong bg-bg-raised text-fg",
        )}
        style={
          error
            ? {
                borderColor: "color-mix(in srgb, var(--danger) 45%, var(--line))",
                backgroundColor: "color-mix(in srgb, var(--danger) 12%, var(--bg-raised))",
              }
            : undefined
        }
      >
        {error ? <Icon name="alert" aria-hidden="true" className="size-4 shrink-0 text-danger-text" /> : null}
        {success ? <Icon name="check" aria-hidden="true" className="size-[18px] shrink-0" /> : null}
        {progress ? (
          <span
            aria-hidden="true"
            className="size-4 shrink-0 animate-spin rounded-full border-2 border-line-strong border-t-fg motion-reduce:animate-none"
          />
        ) : null}
        <span
          key={`${item.id}:${item.seq}`}
          className={cn(
            "min-w-0 flex-1 [overflow-wrap:anywhere]",
            error ? "max-w-[calc(100vw-120px)] self-center" : "",
          )}
        >
          {item.message}
        </span>
        {item.action === undefined ? null : (
          <button
            type="button"
            data-toast-action=""
            className="inline-flex h-7 shrink-0 cursor-pointer items-center rounded-[7px] border border-line-strong bg-bg-raised px-2.5 text-[12px] font-medium text-fg hover:bg-surface-3 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent max-[680px]:h-11"
            onClick={() => {
              const action = item.action;
              removeItem(item.id);
              action?.onAction();
            }}
          >
            {item.action.label}
          </button>
        )}
        {error ? (
          <button
            type="button"
            aria-label="Dismiss notification"
            title="Dismiss (Esc)"
            className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-[7px] border-0 bg-transparent text-fg-muted hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent max-[680px]:size-11"
            onClick={() => removeItem(item.id)}
          >
            <Icon name="x" aria-hidden="true" className="size-[14px]" />
          </button>
        ) : null}
      </div>
    );
  };

  const value = useMemo(() => ({ toast: show, dismissToast, clearToasts }), [show, dismissToast, clearToasts]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div
        ref={regionRef}
        data-toast-region=""
        style={{ bottom: "calc(var(--toast-bottom) + var(--toast-keyboard-inset, 0px))" }}
        className="pointer-events-none fixed inset-x-0 z-60 flex flex-col items-center px-4 transition-transform duration-160 motion-reduce:transition-none"
        onFocusCapture={onFocusCapture}
      >
        <div
          role="alert"
          aria-live="assertive"
          aria-atomic="false"
          data-toast-live="alert"
          className="pointer-events-none flex w-full flex-col items-center gap-2"
        >
          {visibleErrors.map(cardFor)}
        </div>
        <div
          role="status"
          aria-live="polite"
          aria-atomic="false"
          data-toast-live="status"
          className={cn(
            "pointer-events-none flex w-full flex-col items-center gap-2",
            visibleErrors.length > 0 && visibleStatuses.length > 0 ? "mt-2" : "",
          )}
        >
          {visibleStatuses.map(cardFor)}
        </div>
        {hiddenCount > 0 ? (
          <span
            data-toast-more=""
            className="pointer-events-none mt-2 rounded-full border border-line-strong bg-bg-raised px-2 py-0.5 text-[11px] text-fg-muted"
          >
            +{hiddenCount} more
          </span>
        ) : null}
      </div>
    </ToastContext.Provider>
  );
}
