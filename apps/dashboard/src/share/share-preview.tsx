import { useRef } from "react";
import { useQuery } from "@tanstack/react-query";

import { Dialog, DialogContent, DialogDescription, DialogFoot, DialogTitle } from "../components/ui/dialog.tsx";
import { ToolbarButton } from "../components/ui/toolbar.tsx";
import { cn } from "../lib/utils.ts";
import { ShareButton, ShareError } from "./share-parts.tsx";

export const SHARE_PREVIEW_SELECTOR = "[data-share-preview]";

const PREVIEW_TIMEOUT_MS = 20_000;

async function previewAvailable(src: string): Promise<boolean> {
  try {
    const response = await fetch(src, {
      credentials: "same-origin",
      cache: "no-store",
      signal: AbortSignal.timeout(PREVIEW_TIMEOUT_MS),
    });
    await response.body?.cancel();
    return response.ok;
  } catch {
    return false;
  }
}

export function SharePreview({
  preview,
  touch,
  onClose,
  onClosed,
}: {
  preview: { src: string; sentence: string };
  touch: boolean;
  onClose: () => void;
  onClosed: () => void;
}) {
  const titleRef = useRef<HTMLHeadingElement>(null);
  const check = useQuery({
    queryKey: ["share-preview", preview.src],
    queryFn: () => previewAvailable(preview.src),
    staleTime: 0,
    gcTime: 0,
  });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        data-share-preview=""
        className={cn(
          "z-[60]",
          touch ? "top-auto bottom-0 max-h-[94dvh] w-full max-w-none rounded-b-none" : "top-[7dvh] max-w-[768px]",
        )}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          titleRef.current?.focus({ preventScroll: true });
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onClosed();
        }}
      >
        <header className="flex shrink-0 items-center gap-2 px-4 pt-2">
          <DialogTitle
            ref={titleRef}
            tabIndex={-1}
            className="m-0 min-w-0 flex-1 truncate p-0 text-[15px] font-semibold outline-none"
          >
            Preview as recipient
          </DialogTitle>
          <ToolbarButton
            label="Close preview"
            icon="x"
            size={touch ? "touch" : "md"}
            tooltipAlign="end"
            onClick={onClose}
          />
        </header>
        <DialogDescription className="px-4 pb-3 text-[13px]">{preview.sentence}</DialogDescription>
        <div className="min-h-0 flex-1 overflow-y-auto border-t border-line bg-surface-2 p-3">
          {check.isFetching || check.data === undefined ? (
            <p role="status" className="m-0 grid h-[56dvh] place-items-center text-[13px] text-fg-muted">
              Loading the preview…
            </p>
          ) : check.data ? (
            <iframe
              title="Recipient preview"
              src={preview.src}
              sandbox="allow-scripts"
              referrerPolicy="no-referrer"
              className="h-[56dvh] w-full min-w-0 rounded-[8px] border border-line bg-bg"
            />
          ) : (
            <div className="grid h-[56dvh] content-center justify-items-center gap-3">
              <ShareError>The preview could not be loaded. Your settings have not changed.</ShareError>
              <ShareButton touch={touch} onClick={() => void check.refetch()}>
                Try again
              </ShareButton>
            </div>
          )}
        </div>
        <DialogFoot className="justify-end px-4 pb-[max(10px,env(safe-area-inset-bottom))]">
          <ShareButton touch={touch} className={touch ? "flex-1" : undefined} onClick={onClose}>
            Back to link settings
          </ShareButton>
        </DialogFoot>
      </DialogContent>
    </Dialog>
  );
}
