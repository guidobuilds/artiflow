import { useRef, type CSSProperties, type RefObject } from "react";

import { ArtifactPopover } from "../components/chrome/artifact-popover.tsx";
import { useKeyboardViewport } from "../components/chrome/use-keyboard-inset.ts";
import { Dialog, DialogContent, DialogFoot, DialogTitle } from "../components/ui/dialog.tsx";
import { DISMISS_LEVEL } from "../components/ui/dismiss-stack.ts";
import { ToolbarButton } from "../components/ui/toolbar.tsx";
import { FloatingDismissLevel, useDismissLayer } from "../components/ui/use-dismiss-layer.ts";
import { useNarrowViewport } from "../doc/doc-viewport-hooks.ts";
import { cn } from "../lib/utils.ts";
import { SHARE_TITLE_FOCUS } from "./share-focus.ts";
import { confirmScreen, createdScreen, createScreen, linkScreen, type ShareScreen } from "./share-links.tsx";
import { SHARE_TEXT } from "./share-model.ts";
import { ShareButton, type ShareViewProps } from "./share-parts.tsx";
import { SharePreview } from "./share-preview.tsx";
import { ShareRoot } from "./share-root.tsx";
import { useShare, type ShareGuard } from "./share-state.ts";

const SHEET_QUERY = "(max-width: 680px)";
const COARSE_QUERY = "(pointer: coarse)";

export type ShareSessionProps = {
  surface: "popover" | "dialog";
  artifactId: string;
  title: string;
  kind: string;
  currentTabId?: string;
  onClose: () => void;
  guard?: RefObject<ShareGuard | null>;
  portalContainer?: HTMLElement | null;
  returnFocus?: RefObject<HTMLElement | null>;
  shouldReturnFocus?: () => boolean;
  outsideIgnoreRef?: RefObject<HTMLElement | null>;
};

function screenOf(props: ShareViewProps): ShareScreen {
  const { share, touch } = props;
  const { view } = share;
  const title = `Share “${share.title}”`;
  if (share.accessLost)
    return {
      title,
      body: (
        <p role="alert" className="m-0 text-[14px] text-fg">
          {SHARE_TEXT.accessLost}
        </p>
      ),
      footer: (
        <div className="flex w-full justify-end">
          <ShareButton touch={touch} onClick={share.requestClose}>
            Close
          </ShareButton>
        </div>
      ),
    };
  if (view.name === "create") return createScreen({ ...props, view });
  if (view.name === "created") return createdScreen({ ...props, view });
  if (view.name === "link") return linkScreen({ ...props, view });
  if (view.name === "confirm") return confirmScreen({ ...props, confirm: view.confirm });
  return { title, body: <ShareRoot {...props} /> };
}

export function ShareSession({
  surface,
  artifactId,
  title,
  kind,
  currentTabId,
  onClose,
  guard,
  portalContainer,
  returnFocus,
  shouldReturnFocus,
  outsideIgnoreRef,
}: ShareSessionProps) {
  const sheet = useNarrowViewport(SHEET_QUERY);
  const coarse = useNarrowViewport(COARSE_QUERY);
  const popover = surface === "popover" && !sheet;
  const touch = sheet || coarse;
  const rootRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const share = useShare({ artifactId, title, kind, currentTabId, onClose, guard, rootRef, titleRef });
  const nested = share.view.name !== "root" && !share.accessLost;
  const keyboardViewport = useKeyboardViewport(sheet);
  const keyboard: CSSProperties | undefined =
    keyboardViewport.inset > 0
      ? {
          bottom: keyboardViewport.inset,
          maxHeight: `min(92dvh, ${Math.max(0, keyboardViewport.height - 8)}px)`,
        }
      : undefined;
  useDismissLayer(popover && nested, share.goBack, DISMISS_LEVEL.share);

  const focusOnOpen = () => share.focusNow([coarse || nested ? SHARE_TITLE_FOCUS : "email"]);
  const screen = screenOf({ share, touch, portalContainer: popover ? portalContainer : null });
  const back = nested ? (
    <ToolbarButton
      label="Back"
      icon="left"
      size={touch ? "touch" : "md"}
      tooltipAlign="start"
      className="-ml-1.5"
      onClick={share.goBack}
    />
  ) : null;
  const body = (
    <>
      <div ref={rootRef} data-share-view={share.view.name} className="min-w-0 pt-1">
        {screen.body}
      </div>
      {share.preview === null ? null : (
        <SharePreview
          preview={share.preview}
          touch={touch}
          onClose={share.closePreview}
          onClosed={() => share.focusOn("preview")}
        />
      )}
    </>
  );

  if (popover)
    return (
      <FloatingDismissLevel.Provider value={DISMISS_LEVEL.share}>
        <ArtifactPopover
          open
          onOpenChange={(open) => {
            if (!open) share.requestClose();
          }}
          title={screen.title}
          width={400}
          align="end"
          leading={back}
          titleRef={titleRef}
          footer={screen.footer}
          onOpenFocus={focusOnOpen}
          portalContainer={portalContainer}
          returnFocus={returnFocus}
          shouldReturnFocus={shouldReturnFocus}
          outsideIgnoreRef={outsideIgnoreRef}
        >
          {body}
        </ArtifactPopover>
      </FloatingDismissLevel.Provider>
    );

  return (
    <FloatingDismissLevel.Provider value={DISMISS_LEVEL.share}>
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) share.requestClose();
        }}
      >
        <DialogContent
          aria-describedby={undefined}
          style={keyboard}
          className={cn(
            sheet
              ? "top-auto bottom-0 max-h-[92dvh] w-full max-w-none rounded-none rounded-t-[14px] border-x-0 border-b-0"
              : "max-w-[480px]",
          )}
          onEscapeKeyDown={(event) => {
            event.preventDefault();
            share.goBack();
          }}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            focusOnOpen();
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (shouldReturnFocus !== undefined && !shouldReturnFocus()) return;
            const target = returnFocus?.current ?? null;
            if (target !== null && target.isConnected) target.focus({ preventScroll: true });
          }}
        >
          <header className="flex shrink-0 items-center gap-2 px-4 pt-2">
            {back}
            <DialogTitle
              ref={titleRef}
              tabIndex={-1}
              className="m-0 min-w-0 flex-1 truncate p-0 text-[16px] leading-[1.4] font-semibold outline-none"
            >
              {screen.title}
            </DialogTitle>
            <ToolbarButton
              label="Close"
              icon="x"
              size={touch ? "touch" : "md"}
              tooltipAlign="end"
              className="-mr-1.5"
              onClick={share.requestClose}
            />
          </header>
          <div
            className={cn(
              "min-h-0 flex-1 overflow-y-auto px-4 pt-1",
              screen.footer === undefined ? "pb-[max(20px,env(safe-area-inset-bottom))]" : "pb-4",
            )}
          >
            {body}
          </div>
          {screen.footer === undefined ? null : (
            <DialogFoot className="px-4 pb-[max(10px,env(safe-area-inset-bottom))]">{screen.footer}</DialogFoot>
          )}
        </DialogContent>
      </Dialog>
    </FloatingDismissLevel.Provider>
  );
}
