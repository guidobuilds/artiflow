import { Dialog, DialogContent, DialogHead, DialogSection, DialogTitle } from "../components/ui/dialog.tsx";
import { ShareContent } from "./share-content.tsx";

export default function ShareModal({
  artifactId,
  title,
  kind,
  onClose,
  returnFocus,
}: {
  artifactId: string;
  title: string;
  kind?: string;
  onClose: () => void;
  returnFocus?: React.RefObject<HTMLElement | null>;
}) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        aria-describedby={undefined}
        className="max-w-[480px]"
        onCloseAutoFocus={(event) => {
          const target = returnFocus?.current ?? null;
          if (target === null || !target.isConnected) return;
          event.preventDefault();
          target.focus({ preventScroll: true });
        }}
      >
        <DialogHead />
        <DialogTitle className="text-[18px]">Share “{title}”</DialogTitle>
        <DialogSection className="min-h-0 grid-cols-[minmax(0,1fr)] overflow-y-auto border-t-0 pt-4 pb-6">
          <div className="min-w-0">
            <ShareContent artifactId={artifactId} kind={kind} frame="viewport" />
          </div>
        </DialogSection>
      </DialogContent>
    </Dialog>
  );
}
