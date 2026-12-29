import { useEffect, useId, useRef } from "react";

import { Button } from "@/components/ui/button.tsx";
import { DISMISS_LEVEL } from "@/components/ui/dismiss-stack.ts";
import { useDismissLayer } from "@/components/ui/use-dismiss-layer.ts";
import { cn } from "@/lib/utils.ts";

export type CommentConfirmProps = {
  text: string;
  keepLabel: string;
  confirmLabel: string;
  busy?: boolean;
  className?: string;
  onKeep: () => void;
  onConfirm: () => void;
};

const TOUCH = "@max-[681px]:h-11";

export function CommentConfirm({
  text,
  keepLabel,
  confirmLabel,
  busy = false,
  className,
  onKeep,
  onConfirm,
}: CommentConfirmProps) {
  const keepRef = useRef<HTMLButtonElement | null>(null);
  const textId = useId();
  useEffect(() => keepRef.current?.focus(), []);
  useDismissLayer(true, onKeep, DISMISS_LEVEL.commentConfirm);
  return (
    <div role="alertdialog" aria-labelledby={textId} data-comment-confirm="" className={cn("grid gap-2.5", className)}>
      <p id={textId} className="m-0 text-[14px] leading-[1.45]">
        {text}
      </p>
      <div className="flex justify-end gap-2">
        <Button ref={keepRef} size="sm" variant="ghost" className={TOUCH} onClick={onKeep}>
          {keepLabel}
        </Button>
        <Button size="sm" variant="danger" className={TOUCH} disabled={busy} aria-busy={busy} onClick={onConfirm}>
          {confirmLabel}
        </Button>
      </div>
    </div>
  );
}
