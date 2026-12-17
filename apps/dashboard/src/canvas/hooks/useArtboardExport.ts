import { useEffect, useRef } from "react";

import type { InteriorSession } from "./useInteriorSession.ts";
import { artboardExportPngOf } from "../artboard-export-png.ts";
import { ARTBOARD_EXPORT_FAILED, ARTBOARD_EXPORT_UNAVAILABLE } from "../artboard-export.ts";
import { fetchArtboardPick } from "../artboard-source.ts";
import { artboardPreviewExpectationOf, artboardPreviewIdentityMatchesOf } from "../artboard-preview.ts";
import { interiorPropertiesNodeOf, type InteriorExportRequest } from "../interior-properties.ts";

export function useArtboardExport({
  artifactId,
  documentTitle,
  publishedArtboards,
  publishedRevision,
  liveShareable = false,
  liveFrameDigests,
  liveHtml = null,
  sourceKey,
  interior,
}: {
  artifactId: string;
  documentTitle: string;
  publishedArtboards: boolean;
  publishedRevision: string | null;
  liveShareable?: boolean;
  liveFrameDigests?: Readonly<Record<string, string | null>>;
  liveHtml?: string | null;
  sourceKey: string | null;
  interior: InteriorSession;
}) {
  const {
    artboardFrame,
    interiorSnapshot,
    interiorSnapshotFrame,
    interiorSnapshotRef,
    interiorSelection,
    setInteriorExport,
  } = interior;
  const snapshotSource = (interior as { readonly interiorSnapshotSource?: string | null }).interiorSnapshotSource;
  const requestRef = useRef(0);
  const invalidationKey = `${artifactId}\u0000${publishedArtboards ? "published" : "draft"}\u0000${publishedRevision ?? ""}\u0000${sourceKey ?? ""}`;
  const frameId = artboardFrame?.id ?? null;
  const selectionId =
    interiorSelection !== null && interiorSelection.frameId === frameId ? interiorSelection.hit.id : null;
  const sourceMatches = snapshotSource === undefined ? true : snapshotSource === sourceKey;
  const live = publishedArtboards && liveShareable;
  const expected =
    artboardFrame === null || !live
      ? null
      : artboardPreviewExpectationOf(artboardFrame, liveFrameDigests?.[artboardFrame.id] ?? null);
  const matchingSnapshot =
    frameId !== null &&
    interiorSnapshotFrame === frameId &&
    interiorSnapshot !== null &&
    interiorSnapshotRef.current === interiorSnapshot &&
    sourceMatches
      ? interiorSnapshot
      : null;
  const identity = {
    invalidationKey,
    artifactId,
    publishedArtboards,
    publishedRevision,
    sourceKey,
    frameId,
    snapshot: matchingSnapshot,
    snapshotSource,
    selectionId,
  };
  const currentRef = useRef(identity);
  currentRef.current = identity;
  const invalidationRef = useRef(invalidationKey);
  const activeRef = useRef<{
    readonly token: number;
    readonly invalidationKey: string;
    readonly artifactId: string;
    readonly publishedArtboards: boolean;
    readonly publishedRevision: string | null;
    readonly sourceKey: string | null;
    readonly frameId: string | null;
    readonly snapshot: unknown;
    readonly selectionId: string | null;
  } | null>(null);
  useEffect(() => {
    if (invalidationRef.current === invalidationKey) return;
    invalidationRef.current = invalidationKey;
    const active = activeRef.current;
    activeRef.current = null;
    requestRef.current += 1;
    if (active === null || active.invalidationKey !== invalidationKey) {
      setInteriorExport({ pending: false, notice: null, error: null });
    }
  }, [invalidationKey, setInteriorExport]);
  useEffect(() => {
    const active = activeRef.current;
    if (active === null) return;
    const current = currentRef.current;
    if (
      active.invalidationKey === current.invalidationKey &&
      active.sourceKey === current.sourceKey &&
      active.frameId === current.frameId &&
      active.snapshot === current.snapshot &&
      active.selectionId === current.selectionId
    )
      return;
    activeRef.current = null;
    requestRef.current += 1;
    setInteriorExport({ pending: false, notice: null, error: null });
  }, [
    artifactId,
    frameId,
    interiorSnapshot,
    interiorSnapshotFrame,
    snapshotSource,
    publishedArtboards,
    publishedRevision,
    selectionId,
    sourceKey,
    setInteriorExport,
  ]);
  useEffect(
    () => () => {
      activeRef.current = null;
      requestRef.current += 1;
    },
    [],
  );
  const runInteriorExport = async (request: InteriorExportRequest) => {
    const current = currentRef.current;
    const target = artboardFrame;
    const snapshot = current.snapshot;
    const selected = interiorSelection !== null && interiorSelection.frameId === target?.id ? interiorSelection : null;
    const selection = current.selectionId;
    requestRef.current += 1;
    const token = requestRef.current;
    if (target === null || snapshot === null) {
      activeRef.current = null;
      setInteriorExport({ pending: false, notice: null, error: ARTBOARD_EXPORT_UNAVAILABLE });
      return;
    }
    if (publishedArtboards && !live && (publishedRevision === null || publishedRevision === "")) {
      activeRef.current = null;
      setInteriorExport({ pending: false, notice: null, error: ARTBOARD_EXPORT_FAILED });
      return;
    }
    if (live && expected === null) {
      activeRef.current = null;
      setInteriorExport({ pending: false, notice: null, error: ARTBOARD_EXPORT_FAILED });
      return;
    }
    const base = {
      token,
      invalidationKey: current.invalidationKey,
      artifactId: current.artifactId,
      publishedArtboards: current.publishedArtboards,
      publishedRevision: current.publishedRevision,
      sourceKey: current.sourceKey,
      frameId: current.frameId,
      snapshot,
      selectionId: selection,
    };
    activeRef.current = base;
    const stale = () => {
      const now = currentRef.current;
      return (
        requestRef.current !== token ||
        now.invalidationKey !== base.invalidationKey ||
        now.artifactId !== base.artifactId ||
        now.publishedArtboards !== base.publishedArtboards ||
        now.publishedRevision !== base.publishedRevision ||
        now.sourceKey !== base.sourceKey ||
        now.frameId !== base.frameId ||
        now.snapshot !== base.snapshot ||
        now.selectionId !== base.selectionId ||
        interior.interiorSnapshotRef.current !== base.snapshot ||
        interior.interiorView.current.frameId !== base.frameId
      );
    };
    const clearOwn = () => {
      if (activeRef.current?.token !== token) return;
      activeRef.current = null;
      setInteriorExport({ pending: false, notice: null, error: null });
    };
    setInteriorExport({ pending: true, notice: null, error: null });
    let html = "";
    if (live) {
      if (liveHtml === null || liveHtml === "") {
        if (activeRef.current?.token === token) activeRef.current = null;
        setInteriorExport({ pending: false, notice: null, error: ARTBOARD_EXPORT_FAILED });
        return;
      }
      html = liveHtml;
    } else {
      const pick = await fetchArtboardPick(
        artifactId,
        target.id,
        publishedArtboards,
        publishedArtboards ? publishedRevision : null,
      );
      if (stale()) {
        clearOwn();
        return;
      }
      if (pick === null || (expected !== null && !artboardPreviewIdentityMatchesOf(pick, expected))) {
        if (activeRef.current?.token === token) activeRef.current = null;
        setInteriorExport({ pending: false, notice: null, error: ARTBOARD_EXPORT_FAILED });
        return;
      }
      html = pick.html;
    }
    const selectionBox =
      selection === null ? null : (interiorPropertiesNodeOf(snapshot, selection)?.box ?? selected?.hit.box ?? null);
    const outcome = await artboardExportPngOf({
      html,
      snapshot,
      selection: selectionBox,
      selectionId: selection,
      target: request.target,
      scale: request.scale,
      title: documentTitle,
      frameName: target.name,
      stillCurrent: () => !stale(),
    });
    if (outcome.status === "cancelled" || stale()) {
      clearOwn();
      return;
    }
    if (activeRef.current?.token === token) activeRef.current = null;
    setInteriorExport(
      outcome.status === "saved"
        ? { pending: false, notice: `Saved ${outcome.filename}.`, error: null }
        : { pending: false, notice: null, error: outcome.message },
    );
  };
  return { runInteriorExport };
}
