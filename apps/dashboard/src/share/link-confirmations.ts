import { useState } from "react";
import type { QueryClient } from "@tanstack/react-query";

import { revokeLink, rotateLink, type PublicLinkRow } from "../lib/auth-client.ts";
import { DISMISS_LEVEL } from "../components/ui/dismiss-stack.ts";
import type { useToast } from "../components/ui/toast.tsx";
import { useDismissLayer } from "../components/ui/use-dismiss-layer.ts";
import { invalidateLinkList } from "../query/shares.ts";
import { forgetRevealedLinkUrl, rememberRevealedLinkUrl } from "./share-link-memory.ts";

export function useLinkConfirmations({
  artifactId,
  client,
  toast,
  busy,
  setBusy,
  activeLink,
  setLinkError,
  setKnownUrl,
  setUrlField,
  setSelectedLinkId,
  copyAddress,
  setEditOpen,
  setPreviewSrc,
  setFocusAfter,
}: {
  artifactId: string;
  client: QueryClient;
  toast: ReturnType<typeof useToast>;
  busy: string | null;
  setBusy: (value: string | null) => void;
  activeLink: PublicLinkRow | undefined;
  setLinkError: (value: string | null) => void;
  setKnownUrl: (value: string | null) => void;
  setUrlField: (value: boolean) => void;
  setSelectedLinkId: (value: string | null) => void;
  copyAddress: (url: string) => void;
  setEditOpen: (value: boolean) => void;
  setPreviewSrc: (value: string | null) => void;
  setFocusAfter: (value: string | null) => void;
}) {
  const [renewOpen, setRenewOpen] = useState(false);
  const [turnOffOpen, setTurnOffOpen] = useState(false);

  const closeTurnOff = () => {
    setTurnOffOpen(false);
    setFocusAfter("turn-off-link");
  };

  const closeRenew = () => {
    setRenewOpen(false);
    setFocusAfter("renew-link");
  };

  useDismissLayer(
    turnOffOpen || renewOpen,
    () => {
      if (turnOffOpen) closeTurnOff();
      else closeRenew();
    },
    DISMISS_LEVEL.confirmation,
  );

  const turnOff = () => {
    if (!activeLink || busy !== null) return;
    setBusy("link");
    setLinkError(null);
    void revokeLink(artifactId, activeLink.id).then((result) => {
      setBusy(null);
      if (!result.ok) {
        setLinkError(result.error);
        return;
      }
      forgetRevealedLinkUrl(artifactId, activeLink.id);
      setTurnOffOpen(false);
      setRenewOpen(false);
      setEditOpen(false);
      setPreviewSrc(null);
      setKnownUrl(null);
      setUrlField(false);
      setSelectedLinkId(null);
      void invalidateLinkList(client, artifactId);
      toast.toast("Link turned off");
      setFocusAfter("create-link");
    });
  };

  const renew = () => {
    if (!activeLink || busy !== null) return;
    setBusy("rotate");
    setLinkError(null);
    void rotateLink(artifactId, activeLink.id).then((result) => {
      setBusy(null);
      if (!result.ok) {
        setLinkError(result.error);
        return;
      }
      setRenewOpen(false);
      rememberRevealedLinkUrl(artifactId, result.value.linkId, result.value.url);
      setKnownUrl(result.value.url);
      setUrlField(false);
      setSelectedLinkId(result.value.linkId);
      void invalidateLinkList(client, artifactId);
      copyAddress(result.value.url);
      setFocusAfter("copy-link");
    });
  };

  return { turnOffOpen, setTurnOffOpen, renewOpen, setRenewOpen, closeTurnOff, closeRenew, turnOff, renew };
}
