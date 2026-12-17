import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";

import { cn } from "@/lib/utils.ts";
import { Icon } from "@/components/ui/icon.tsx";

type Toast = { id: number; message: string };
type ToastContextValue = { toast: (message: string) => void };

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

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<Toast | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const nextId = useRef(0);

  const show = useCallback((message: string) => {
    if (timer.current) clearTimeout(timer.current);
    const id = (nextId.current += 1);
    setToast({ id, message });
    timer.current = setTimeout(() => setToast(null), TOAST_MS);
  }, []);

  const value = useMemo(() => ({ toast: show }), [show]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div
        data-toast-region=""
        aria-live="polite"
        className="pointer-events-none fixed inset-x-0 bottom-[var(--toast-bottom)] z-60 flex justify-center px-4 transition-transform duration-160"
      >
        {toast ? (
          <div
            key={toast.id}
            role="status"
            className={cn(
              "inline-flex items-center gap-2 rounded-[10px] bg-fg px-[14px] py-[9px] text-[13px] whitespace-nowrap text-bg",
            )}
          >
            <Icon name="check" aria-hidden="true" className="size-[18px] shrink-0" />
            <p>{toast.message}</p>
          </div>
        ) : null}
      </div>
    </ToastContext.Provider>
  );
}
