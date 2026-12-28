import { useState } from "react";
import type { QueryClient } from "@tanstack/react-query";

import { patchLink, type LinkPatch, type PublicLinkRow } from "../lib/auth-client.ts";
import { snapshotDocPinnedVersion } from "../doc/doc-api.ts";
import { DOC_CURRENT_VERSION } from "../doc/doc-pin-options.ts";
import type { useToast } from "../components/ui/toast.tsx";
import { invalidateLinkList } from "../query/shares.ts";
import { tabsOfLink } from "./link-delivery.ts";
import type { useShareableContent } from "./shareable-content.ts";

export function useDeliveryEdit({
  artifactId,
  client,
  toast,
  busy,
  setBusy,
  activeLink,
  setLinkError,
  patchSelected,
  tabsOffered,
  revisions,
  knownTabs,
  knownTabIds,
  tabNameOf,
}: {
  artifactId: string;
  client: QueryClient;
  toast: ReturnType<typeof useToast>;
  busy: string | null;
  setBusy: (value: string | null) => void;
  activeLink: PublicLinkRow | undefined;
  setLinkError: (value: string | null) => void;
  patchSelected: (patch: LinkPatch, onDone?: () => void) => void;
  tabsOffered: boolean;
  revisions: ReturnType<typeof useShareableContent>["revisions"];
  knownTabs: ReturnType<typeof useShareableContent>["knownTabs"];
  knownTabIds: string[];
  tabNameOf: (tabId: string) => string;
}) {
  const [editOpen, setEditOpen] = useState(false);
  const [editName, setEditName] = useState("");
  const [editTabs, setEditTabs] = useState<string[]>([]);
  const [editPin, setEditPin] = useState<string>(DOC_CURRENT_VERSION);
  const [widenConfirm, setWidenConfirm] = useState<{ patch: LinkPatch; added: string[] } | null>(null);

  const selectedEditTabs = (() => {
    if (!tabsOffered) return ["main"];
    const valid = editTabs.filter((tabId) => tabId === "main" || knownTabIds.includes(tabId));
    return valid.length === 0 ? ["main"] : valid;
  })();

  const saveEditDelivery = () => {
    if (!activeLink || busy !== null) return;
    const currentTabs = tabsOfLink(activeLink) ?? ["main"];
    const nextTabs = selectedEditTabs;
    const added = nextTabs.filter((tabId) => !currentTabs.includes(tabId));
    const patch: LinkPatch = {
      name: editName.trim() === "" ? null : editName.trim(),
      tabs: nextTabs,
    };
    if (added.length > 0) {
      setWidenConfirm({ patch, added });
      return;
    }
    patchSelected(patch, () => {
      setEditOpen(false);
      toast.toast("Delivery updated");
    });
  };

  const pinCurrentSelection = () => {
    if (!activeLink || busy !== null) return;
    const selectedTabs = tabsOfLink(activeLink) ?? ["main"];
    const map: Record<string, string> = {};
    for (const tabId of selectedTabs) {
      if (tabId === "main") {
        const latest = revisions[0]?.id ?? knownTabs.find((tab) => tab.tabId === "main")?.currentRevisionId ?? null;
        if (latest === null) {
          setLinkError("Publish a version before pinning this delivery.");
          return;
        }
        map[tabId] = latest;
      } else {
        const tab = knownTabs.find((entry) => entry.tabId === tabId);
        if (tab === undefined || tab.currentRevisionId === null) {
          setLinkError(`Publish ${tabNameOf(tabId)} before pinning this delivery.`);
          return;
        }
        map[tabId] = tab.currentRevisionId;
      }
    }
    patchSelected({ pinnedRevisions: map }, () => {
      setEditOpen(false);
      toast.toast("Delivery pinned");
    });
  };

  const pinDocSelection = async (version: string, done: () => void): Promise<void> => {
    if (!activeLink || busy !== null) return;
    setBusy("link");
    setLinkError(null);
    const snapshotted = await snapshotDocPinnedVersion(artifactId, {
      tabs: selectedEditTabs,
      versionId: version === DOC_CURRENT_VERSION ? null : version,
    });
    if (!snapshotted.ok) {
      setBusy(null);
      setLinkError(`Could not pin this version (${snapshotted.error}).`);
      return;
    }
    const patched = await patchLink(artifactId, activeLink.id, { pinnedRevisions: snapshotted.pinnedRevisions });
    setBusy(null);
    if (!patched.ok) {
      setLinkError(patched.error);
      return;
    }
    void invalidateLinkList(client, artifactId);
    done();
  };

  return {
    editOpen,
    setEditOpen,
    editName,
    setEditName,
    setEditTabs,
    editPin,
    setEditPin,
    widenConfirm,
    setWidenConfirm,
    selectedEditTabs,
    saveEditDelivery,
    pinCurrentSelection,
    pinDocSelection,
  };
}
