import type { RefObject } from "react";

import { ShareSession } from "./share-session.tsx";

export default function ShareModal({
  artifactId,
  title,
  kind,
  onClose,
  returnFocus,
}: {
  artifactId: string;
  title: string;
  kind: string;
  onClose: () => void;
  returnFocus?: RefObject<HTMLElement | null>;
}) {
  return (
    <ShareSession
      surface="dialog"
      artifactId={artifactId}
      title={title}
      kind={kind}
      onClose={onClose}
      returnFocus={returnFocus}
    />
  );
}
