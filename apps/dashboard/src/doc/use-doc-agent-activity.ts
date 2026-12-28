import { useMemo, useRef } from "react";

import { useActiveAnnouncement, useGenerationLive } from "../components/chrome/agent-presence.tsx";
import { docAnnouncementTargetIdOf, docAnnouncementView, type DocEditAnnouncement } from "./doc-announcement.ts";
import { docPresenceTargetId } from "./doc-presence.ts";
import type { DocReservationInfo } from "./doc-reservations.ts";

export type DocAgentActivityInput = {
  artifactId: string;
  tabId: string;
  canEdit: boolean;
  embed: boolean;
  localPermissionLost: boolean;
};

export function useDocAgentActivity({ artifactId, tabId, canEdit, embed, localPermissionLost }: DocAgentActivityInput) {
  const generationLive = useGenerationLive({
    artifactId,
    tabId,
    enabled: canEdit && !embed,
    probe: 0,
    kind: "doc",
  });
  const liveSnapshot = generationLive?.snapshot ?? null;
  const activeDocAnnouncement = useActiveAnnouncement(liveSnapshot, "doc", tabId);
  const liveReservations: readonly DocReservationInfo[] = useMemo(
    () =>
      (liveSnapshot?.generation?.reservations ?? []).map((entry) => ({
        id: entry.id,
        label: entry.label,
        state: entry.state,
        ...(entry.withdrawnExplicitly === true ? { withdrawnExplicitly: true } : {}),
      })),
    [liveSnapshot],
  );
  const generationActive = liveSnapshot?.generation?.status === "active";
  const pendingReservations = useMemo(
    () => liveReservations.filter((entry) => entry.state === "pending"),
    [liveReservations],
  );
  const activeReservationId = docPresenceTargetId(liveSnapshot);
  const docAnnouncementRef = useRef<DocEditAnnouncement | null>(null);
  const reservationInfoRef = useRef<{
    pending: readonly DocReservationInfo[];
    all: readonly DocReservationInfo[];
    activeReservationId: string | null;
    generationActive: boolean;
  }>({ pending: [], all: [], activeReservationId: null, generationActive: false });
  const docAnnouncement = canEdit && !embed && !localPermissionLost ? docAnnouncementView(activeDocAnnouncement) : null;
  docAnnouncementRef.current = docAnnouncement;
  const docAnnouncementTargetId = docAnnouncementTargetIdOf(docAnnouncement);
  const presenceTargetId = docAnnouncementTargetId ?? activeReservationId;
  const reservationActiveId = docAnnouncement === null ? activeReservationId : null;
  reservationInfoRef.current = {
    pending: pendingReservations,
    all: liveReservations,
    activeReservationId: reservationActiveId,
    generationActive,
  };
  const reservationSignature = `${liveReservations.map((entry) => `${entry.id}:${entry.label}:${entry.state}:${entry.withdrawnExplicitly === true ? "explicit" : ""}`).join("|")}|${generationActive ? "active" : "idle"}|${reservationActiveId ?? ""}`;
  const docAnnouncementKey =
    docAnnouncement === null
      ? ""
      : `${docAnnouncement.announcementId}|${docAnnouncement.expiresAt}|${JSON.stringify(docAnnouncement.target)}`;

  return {
    liveSnapshot,
    pendingReservations,
    docAnnouncementRef,
    reservationInfoRef,
    presenceTargetId,
    reservationSignature,
    docAnnouncementKey,
  };
}
