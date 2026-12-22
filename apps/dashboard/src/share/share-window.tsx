import { ArtifactPopover } from "../components/chrome/artifact-popover.tsx";
import { ShareContent } from "./share-content.tsx";

export function ShareWindow({
  open,
  onOpenChange,
  artifactId,
  kind,
  currentTabId,
  portalContainer,
  returnFocus,
  shouldReturnFocus,
  outsideIgnoreRef,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  artifactId: string;
  kind?: string;
  currentTabId?: string;
  portalContainer?: HTMLElement | null;
  returnFocus?: React.RefObject<HTMLElement | null>;
  shouldReturnFocus?: () => boolean;
  outsideIgnoreRef?: React.RefObject<HTMLElement | null>;
}) {
  return (
    <ArtifactPopover
      open={open}
      onOpenChange={onOpenChange}
      title="Share"
      width={340}
      align="end"
      portalContainer={portalContainer}
      returnFocus={returnFocus}
      shouldReturnFocus={shouldReturnFocus}
      outsideIgnoreRef={outsideIgnoreRef}
    >
      <ShareContent artifactId={artifactId} kind={kind} currentTabId={currentTabId} portalContainer={portalContainer} />
    </ArtifactPopover>
  );
}
