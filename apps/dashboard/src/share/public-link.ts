import { useEffect, useState } from "react";
import type { QueryClient } from "@tanstack/react-query";

import { patchLink, setLinkShowComments, type LinkPatch, type PublicLinkRow } from "../lib/auth-client.ts";
import type { useToast } from "../components/ui/toast.tsx";
import { invalidateLinkList, type shareRows } from "../query/shares.ts";
import { revealedLinkUrlOf } from "./share-link-memory.ts";

export const LINK_COPY_REASON = "Renew the link to copy it: the address is only shown once";

export function usePublicLink({
  artifactId,
  links,
  client,
  toast,
  busy,
  setBusy,
}: {
  artifactId: string;
  links: ReturnType<typeof shareRows<PublicLinkRow>>;
  client: QueryClient;
  toast: ReturnType<typeof useToast>;
  busy: string | null;
  setBusy: (value: string | null) => void;
}) {
  const [linkError, setLinkError] = useState<string | null>(null);
  const [knownUrl, setKnownUrl] = useState<string | null>(null);
  const [urlField, setUrlField] = useState(false);
  const [selectedLinkId, setSelectedLinkId] = useState<string | null>(null);

  const activeLinks: PublicLinkRow[] =
    links.kind === "ready" ? links.rows.filter((link) => link.revokedLabel === null) : [];
  const activeLink: PublicLinkRow | undefined =
    activeLinks.find((link) => link.id === selectedLinkId) ?? activeLinks[0];
  const publicOn = activeLinks.length > 0;
  useEffect(() => {
    if (typeof window === "undefined") return;
    setKnownUrl(activeLink === undefined ? null : revealedLinkUrlOf(artifactId, activeLink.id));
  }, [artifactId, activeLink?.id, links.kind]);

  const copyAddress = (url: string) => {
    const clipboard = typeof navigator === "undefined" ? undefined : navigator.clipboard;
    if (clipboard === undefined) {
      setUrlField(true);
      return;
    }
    void clipboard.writeText(url).then(
      () => {
        setUrlField(false);
        toast.toast("Link copied");
      },
      () => setUrlField(true),
    );
  };

  const toggleComments = (showComments: boolean) => {
    if (!activeLink || busy !== null) return;
    setBusy("link");
    setLinkError(null);
    void setLinkShowComments(artifactId, activeLink.id, showComments).then((result) => {
      setBusy(null);
      if (!result.ok) setLinkError(result.error);
      else void invalidateLinkList(client, artifactId);
    });
  };

  const patchSelected = (patch: LinkPatch, onDone?: () => void) => {
    if (!activeLink || busy !== null) return;
    setBusy("link");
    setLinkError(null);
    void patchLink(artifactId, activeLink.id, patch).then((result) => {
      setBusy(null);
      if (!result.ok) {
        setLinkError(result.error);
        return;
      }
      void invalidateLinkList(client, artifactId);
      onDone?.();
    });
  };

  const toggleDownloads = (downloads: boolean) => {
    patchSelected({ downloads }, () => toast.toast(downloads ? "Downloads allowed" : "Downloads turned off"));
  };

  return {
    linkError,
    setLinkError,
    knownUrl,
    setKnownUrl,
    urlField,
    setUrlField,
    setSelectedLinkId,
    activeLinks,
    activeLink,
    publicOn,
    copyAddress,
    toggleComments,
    patchSelected,
    toggleDownloads,
  };
}
