import { useEffect, useState, type RefObject } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { deleteArtifact } from "@/lib/auth-client.ts";
import { ArtifactPopover, ArtifactWindowActions, ArtifactWindowButton } from "@/components/chrome/artifact-popover.tsx";
import { invalidateLibrary } from "@/query/library.ts";

export function ArtifactDeleteWindow({
  open,
  onClose,
  artifactId,
  portalContainer,
  returnFocus,
  shouldReturnFocus,
}: {
  open: boolean;
  onClose: () => void;
  artifactId: string;
  portalContainer?: HTMLElement | null;
  returnFocus?: RefObject<HTMLElement | null>;
  shouldReturnFocus?: () => boolean;
}) {
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!open) {
      setBusy(false);
      setError(null);
    }
  }, [open]);
  const remove = () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    void deleteArtifact(artifactId).then((result) => {
      setBusy(false);
      if (!result.ok) {
        setError(result.error || "Could not delete this artifact.");
        return;
      }
      void invalidateLibrary(client);
      window.location.assign("/library");
    });
  };
  return (
    <ArtifactPopover
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="Delete this artifact?"
      width={320}
      portalContainer={portalContainer}
      returnFocus={returnFocus}
      shouldReturnFocus={shouldReturnFocus}
    >
      <p className="m-0">Everyone loses access and its links stop working.</p>
      {error === null ? null : (
        <p role="alert" className="mt-3 mb-0 text-danger-text">
          {error}
        </p>
      )}
      <ArtifactWindowActions>
        <ArtifactWindowButton danger onClick={remove} disabled={busy}>
          {busy ? "Deleting…" : "Delete"}
        </ArtifactWindowButton>
      </ArtifactWindowActions>
    </ArtifactPopover>
  );
}
