import { useEffect, useState } from "react";
import type { QueryClient } from "@tanstack/react-query";

import { createLink, type CreateLinkInput } from "../lib/auth-client.ts";
import { snapshotDocPinnedVersion } from "../doc/doc-api.ts";
import { DOC_CURRENT_VERSION, type docPinOptionsOf } from "../doc/doc-pin-options.ts";
import { invalidateLinkList } from "../query/shares.ts";
import { rememberRevealedLinkUrl } from "./share-link-memory.ts";

export function useNewDelivery({
  artifactId,
  client,
  busy,
  setBusy,
  setLinkError,
  setKnownUrl,
  setUrlField,
  setSelectedLinkId,
  copyAddress,
  setFocusAfter,
  setPreviewSrc,
  doc,
  docPinOptions,
  tabsOffered,
  commentsOffered,
  initialTabId,
  knownTabIds,
}: {
  artifactId: string;
  client: QueryClient;
  busy: string | null;
  setBusy: (value: string | null) => void;
  setLinkError: (value: string | null) => void;
  setKnownUrl: (value: string | null) => void;
  setUrlField: (value: boolean) => void;
  setSelectedLinkId: (value: string | null) => void;
  copyAddress: (url: string) => void;
  setFocusAfter: (value: string | null) => void;
  setPreviewSrc: (value: string | null) => void;
  doc: boolean;
  docPinOptions: ReturnType<typeof docPinOptionsOf>;
  tabsOffered: boolean;
  commentsOffered: boolean;
  initialTabId: string;
  knownTabIds: string[];
}) {
  const [pin, setPin] = useState<string | null>(null);
  const [newDeliveryOpen, setNewDeliveryOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newTabs, setNewTabs] = useState<string[] | null>(null);
  const [newDownloads, setNewDownloads] = useState(false);
  const [newComments, setNewComments] = useState(false);

  const allowedNewTabs = tabsOffered ? (newTabs ?? [initialTabId]) : ["main"];
  const defaultNewTabs = (() => {
    if (!tabsOffered) return ["main"];
    const valid = allowedNewTabs.filter((tabId) => tabId === "main" || knownTabIds.includes(tabId));
    return valid.length === 0 ? ["main"] : valid;
  })();
  useEffect(() => {
    if (!doc || pin === null) return;
    if (!docPinOptions.some((option) => option.value === pin)) setPin(DOC_CURRENT_VERSION);
  }, [doc, docPinOptions, pin]);

  const turnOn = () => {
    if (busy !== null) return;
    setBusy("link");
    setLinkError(null);
    const tabs = defaultNewTabs;
    const run = async (): Promise<void> => {
      let pinnedRevisions: Record<string, string> | null = null;
      if (pin !== null && doc) {
        const snapshotted = await snapshotDocPinnedVersion(artifactId, {
          tabs,
          versionId: pin === DOC_CURRENT_VERSION ? null : pin,
        });
        if (!snapshotted.ok) {
          setBusy(null);
          setLinkError(`Could not pin this version (${snapshotted.error}).`);
          return;
        }
        pinnedRevisions = snapshotted.pinnedRevisions;
      }
      const input: CreateLinkInput = {
        tabs,
        downloads: newDownloads,
        showComments: newComments && commentsOffered,
        name: newName.trim() === "" ? null : newName.trim(),
        ...(pinnedRevisions === null ? { pinnedRevisionId: doc ? null : pin } : { pinnedRevisions }),
      };
      const result = await createLink(artifactId, input);
      setBusy(null);
      if (!result.ok) {
        setLinkError(result.error);
        return;
      }
      rememberRevealedLinkUrl(artifactId, result.value.linkId, result.value.url);
      setKnownUrl(result.value.url);
      setUrlField(false);
      setNewDeliveryOpen(false);
      setNewName("");
      setNewDownloads(false);
      setNewComments(false);
      setSelectedLinkId(result.value.linkId);
      void invalidateLinkList(client, artifactId);
      copyAddress(result.value.url);
      setFocusAfter("copy-link");
    };
    void run();
  };

  const previewNewDelivery = () => {
    const params = new URLSearchParams();
    params.set("tabs", defaultNewTabs.join(","));
    if (pin !== null) {
      params.set("mode", "pinned");
      if (doc) params.set("docVersion", pin);
      else if (pin !== "") params.set("revision", pin);
    }
    if (newDownloads) params.set("downloads", "1");
    if (newComments && commentsOffered) params.set("showComments", "1");
    setPreviewSrc(`/api/artifacts/${encodeURIComponent(artifactId)}/delivery-preview?${params.toString()}`);
  };

  return {
    pin,
    setPin,
    newDeliveryOpen,
    setNewDeliveryOpen,
    newName,
    setNewName,
    setNewTabs,
    newDownloads,
    setNewDownloads,
    newComments,
    setNewComments,
    defaultNewTabs,
    turnOn,
    previewNewDelivery,
  };
}
