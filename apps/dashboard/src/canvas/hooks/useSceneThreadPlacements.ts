import { useCallback, useMemo, useState } from "react";

import type { Scene } from "@artiflow/domain/scene";
import { sceneOrphanLine, sceneThreadPlacement } from "@artiflow/domain/scene-thread-placement";
import { interiorThreadPlacement } from "@artiflow/domain/interior-anchors";

import type { CommentAnchorPosition } from "@/components/comments/comments-order.ts";
import type {
  CommentThread as PanelCommentThread,
  ThreadReply as PanelThreadReply,
} from "@/components/comments/comment-types.ts";

import type { CommentThread } from "../../lib/comments-api.ts";
import { INTERIOR_COMMENT_CHANGED, interiorCommentThreadsOf } from "../interior-comments.ts";
import type { ArtboardOverlayPin, SceneInteriorPin } from "../scene-comments.tsx";
import type { InteriorSession } from "./useInteriorSession.ts";

const quoteOf = (thread: CommentThread): string => {
  if (thread.quotedText !== "") return thread.quotedText;
  const anchor = thread.anchor;
  switch (anchor.kind) {
    case "artboard-point":
      return anchor.textHint || anchor.selector || "Artboard";
    case "interior-point":
      return anchor.tag || "Element";
    case "slide-point":
      return "Slide";
    case "board-point":
      return "Canvas";
    case "element":
      return anchor.textHint || anchor.selector;
    case "page-point":
      return "Page";
    case "doc":
      return anchor.quotedText;
  }
};

const toPanelReplies = (thread: CommentThread): PanelThreadReply[] =>
  thread.replies.map((reply) => ({
    id: reply.id,
    author: reply.author,
    body: reply.body,
    createdAt: reply.createdAt,
    canDelete: reply.canDelete,
  }));

export function useSceneThreadPlacements({
  scene,
  threads,
  showResolved,
  interior,
  interiorFrameId,
}: {
  scene: Scene;
  threads: readonly CommentThread[];
  showResolved: boolean;
  interior: InteriorSession | undefined;
  interiorFrameId: string | null;
}) {
  const placement = useMemo(() => sceneThreadPlacement(scene, threads), [scene, threads]);
  const [artboardPins, setArtboardPins] = useState<Readonly<Record<string, readonly ArtboardOverlayPin[]>>>({});
  const interiorSnapshot =
    interior !== undefined && interiorFrameId !== null && interior.interiorSnapshotFrame === interiorFrameId
      ? interior.interiorSnapshot
      : null;
  const interiorSavedDigest = interior?.interiorSavedDigest ?? null;
  const interiorThreads = useMemo(
    () => (interiorFrameId === null ? [] : interiorCommentThreadsOf(threads, interiorFrameId)),
    [interiorFrameId, threads],
  );
  const interiorPlacement = useMemo(
    () => interiorThreadPlacement(interiorSnapshot, interiorFrameId ?? "", interiorThreads),
    [interiorFrameId, interiorSnapshot, interiorThreads],
  );
  const interiorChanged = useMemo(
    () => new Set(interiorPlacement.changed.map((entry) => entry.id)),
    [interiorPlacement.changed],
  );
  const interiorPins: SceneInteriorPin[] = useMemo(() => {
    const openIds = new Set(interiorThreads.filter((thread) => thread.resolvedAt === null).map((thread) => thread.id));
    return interiorPlacement.pins
      .filter((pin) => showResolved || openIds.has(pin.id))
      .map((pin) => ({
        id: pin.id,
        number: pin.number,
        left: pin.left,
        top: pin.top,
        changed: pin.changed,
      }));
  }, [interiorPlacement.pins, interiorThreads, showResolved]);

  const reportArtboardPins = useCallback((frameId: string, pins: readonly ArtboardOverlayPin[]) => {
    setArtboardPins((current) => {
      const previous = current[frameId] ?? [];
      if (
        previous.length === pins.length &&
        previous.every((pin, index) => {
          const next = pins[index];
          return (
            next !== undefined &&
            pin.id === next.id &&
            pin.number === next.number &&
            pin.left === next.left &&
            pin.top === next.top
          );
        })
      )
        return current;
      return { ...current, [frameId]: pins };
    });
  }, []);

  const { panelThreads, placements } = useMemo(() => {
    const pinOf = new Map(placement.pins.map((pin) => [pin.id, pin]));
    const orphanOf = new Map(placement.orphans.map((orphan) => [orphan.id, orphan]));
    const artboardOf = new Map<string, number>();
    for (const pins of Object.values(artboardPins)) {
      for (const pin of pins) artboardOf.set(pin.id, pin.number);
    }
    const interiorOf = new Map(interiorPlacement.pins.map((pin) => [pin.id, pin]));
    const changed = new Set(interiorPlacement.changed.map((entry) => entry.id));
    const nextPlacements: Record<string, CommentAnchorPosition> = {};
    const entries = threads.map((thread, index): PanelCommentThread => {
      const pin = pinOf.get(thread.id);
      const orphan = orphanOf.get(thread.id);
      const artboard = artboardOf.get(thread.id);
      const interiorPin = interiorOf.get(thread.id);
      const number = pin?.number ?? orphan?.number ?? artboard ?? interiorPin?.number ?? index + 1;
      const placed = pin !== undefined || artboard !== undefined || interiorPin !== undefined;
      nextPlacements[thread.id] = { top: placed ? number : null, number };
      const anchorKind = thread.anchor.kind;
      const stale =
        changed.has(thread.id) ||
        orphan !== undefined ||
        (anchorKind === "artboard-point" && artboard === undefined) ||
        (anchorKind === "interior-point" && interiorPin === undefined);
      const staleLabel =
        orphan !== undefined
          ? sceneOrphanLine(orphan.number)
          : changed.has(thread.id) || anchorKind === "interior-point"
            ? INTERIOR_COMMENT_CHANGED
            : anchorKind === "artboard-point"
              ? "Element changed"
              : undefined;
      return {
        id: thread.id,
        author: thread.author,
        quotedText: quoteOf(thread),
        body: thread.body,
        createdAt: thread.createdAt,
        resolvedAt: thread.resolvedAt,
        canDelete: thread.canDelete,
        replies: toPanelReplies(thread),
        stale,
        staleLabel,
      };
    });
    return { panelThreads: entries, placements: nextPlacements };
  }, [artboardPins, interiorPlacement, placement.orphans, placement.pins, threads]);

  const visiblePins = useMemo(() => {
    if (showResolved) return placement.pins;
    const open = new Set(threads.filter((thread) => thread.resolvedAt === null).map((thread) => thread.id));
    return placement.pins.filter((pin) => open.has(pin.id));
  }, [placement.pins, showResolved, threads]);

  return {
    placement,
    artboardPins,
    reportArtboardPins,
    interiorSnapshot,
    interiorSavedDigest,
    interiorThreads,
    interiorChanged,
    interiorPins,
    panelThreads,
    placements,
    visiblePins,
  };
}
