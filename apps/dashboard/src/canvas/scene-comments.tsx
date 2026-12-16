import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import { useQueryClient } from "@tanstack/react-query";

import type {
  AnyCommentAnchor,
  ArtboardPointAnchor,
  BoardPointAnchor,
  SlidePointAnchor,
} from "@artiflow/domain/comment-anchors";
import { frameHtmlOf, frameNodesOf, type Scene, type SceneFrame } from "@artiflow/domain/scene";
import {
  sceneCommentPermission,
  sceneNodeAnchorAt,
  sceneOrphanLine,
  sceneThreadPlacement,
  type SceneCommentPermission,
  type ScenePinFrameIdentity,
  type SceneThreadOrphan,
  type SceneThreadPin,
} from "@artiflow/domain/scene-thread-placement";
import { interiorThreadPlacement } from "@artiflow/domain/interior-anchors";

import { CommentsPanel } from "@/components/comments/comments-panel.tsx";
import { CommentField } from "@/components/comments/comment-field.tsx";
import { commentErrorMessage } from "@/components/comments/comment-errors.ts";
import type { CommentAnchorPosition } from "@/components/comments/comments-order.ts";
import type {
  CommentThread as PanelCommentThread,
  ThreadReply as PanelThreadReply,
} from "@/components/comments/comment-types.ts";
import { useArtifactComments } from "@/components/comments/use-artifact-comments.ts";
import type { ArtifactPanelController } from "@/components/chrome/use-artifact-panel.ts";
import { DISMISS_LEVEL } from "@/components/ui/dismiss-stack.ts";
import { Toolbar, ToolbarButton } from "@/components/ui/toolbar.tsx";
import { useDismissLayer } from "@/components/ui/use-dismiss-layer.ts";
import { useSessionUser } from "@/query/session.ts";

import { createComment, deleteComment, resolveComment, type CommentThread } from "../comments-api.ts";
import { invalidateComments } from "../query/comments.ts";
import { INTERIOR_COMMENT_CHANGED, interiorCommentResolveOf, interiorCommentThreadsOf } from "./interior-comments.ts";
import type { InteriorSession } from "./hooks/useInteriorSession.ts";
import type { ScenePinFrameEvent } from "./scene-pin-bridge.ts";

export type SceneCommentKind = "canvas" | "deck";

export type ScenePinDraft = {
  readonly frameId: string;
  readonly left: number;
  readonly top: number;
  readonly label: string;
  readonly anchor: BoardPointAnchor | SlidePointAnchor | ArtboardPointAnchor;
};

export type ArtboardOverlayPin = {
  readonly id: string;
  readonly number: number;
  readonly left: number;
  readonly top: number;
};

export type SceneInteriorPin = {
  readonly id: string;
  readonly number: number;
  readonly left: number;
  readonly top: number;
  readonly changed: boolean;
};

export type ScenePinContextValue = {
  readonly kind: SceneCommentKind;
  readonly permission: SceneCommentPermission;
  readonly selecting: boolean;
  readonly setSelecting: (on: boolean) => void;
  readonly threads: readonly CommentThread[];
  readonly panelThreads: readonly PanelCommentThread[];
  readonly placements: Readonly<Record<string, CommentAnchorPosition>>;
  readonly status: ReturnType<typeof useArtifactComments>["status"];
  readonly pins: readonly SceneThreadPin[];
  readonly orphans: readonly SceneThreadOrphan[];
  readonly artboardPins: Readonly<Record<string, readonly ArtboardOverlayPin[]>>;
  readonly reportArtboardPins: (frameId: string, pins: readonly ArtboardOverlayPin[]) => void;
  readonly interiorPins: readonly SceneInteriorPin[];
  readonly interiorChanged: ReadonlySet<string>;
  readonly interiorFrameId: string | null;
  readonly openId: string | null;
  readonly openThread: (id: string) => void;
  readonly closeThread: () => void;
  readonly draft: ScenePinDraft | null;
  readonly beginDraft: (draft: ScenePinDraft) => void;
  readonly cancelDraft: () => void;
  readonly submitDraft: (body: string) => Promise<string | null>;
  readonly createThread: (anchor: AnyCommentAnchor, body: string) => Promise<string | null>;
  readonly reply: (id: string, body: string) => Promise<string | null>;
  readonly resolveThread: (id: string, resolved: boolean) => Promise<string | null>;
  readonly removeThread: (id: string, replyId?: string) => Promise<string | null>;
  readonly refresh: () => Promise<void>;
  readonly busy: boolean;
  readonly notice: string | null;
  readonly layoutKey: string;
  readonly revisionId: string;
  readonly showResolved: boolean;
  readonly setShowResolved: (next: boolean) => void;
  readonly commentCount: number;
  readonly commentsOpen: boolean;
  readonly openComments: () => void;
  readonly toggleComments: () => void;
  readonly closeComments: () => void;
  readonly stageRef?: RefObject<HTMLElement | null>;
};

const ScenePinContext = createContext<ScenePinContextValue | null>(null);

export const useScenePins = (): ScenePinContextValue | null => useContext(ScenePinContext);

export const toggleSceneCommenting = (pins: ScenePinContextValue): void => {
  pins.cancelDraft();
  pins.closeThread();
  pins.setSelecting(!pins.selecting);
};

export function SceneComments({ value, children }: { value: ScenePinContextValue; children: ReactNode }) {
  return <ScenePinContext.Provider value={value}>{children}</ScenePinContext.Provider>;
}

export function ScenePinsSuppressed({ children }: { children: ReactNode }) {
  return <ScenePinContext.Provider value={null}>{children}</ScenePinContext.Provider>;
}

export function SceneCommentReadingBar() {
  const pins = useScenePins();
  if (pins === null || !pins.permission.create) return null;
  return (
    <Toolbar label="Comment" floating className="canvas-pill">
      <ToolbarButton
        label={pins.selecting ? "Done" : "Comment"}
        icon="chat"
        pressed={pins.selecting}
        data-scene-comment-toggle=""
        onClick={() => toggleSceneCommenting(pins)}
        size="sm"
      />
    </Toolbar>
  );
}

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
    case "text-range":
    case "block":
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

export function artboardDraftAnchor(
  frameId: string,
  identity: ScenePinFrameIdentity,
  selection: Extract<ScenePinFrameEvent, { type: "select" }>,
): ArtboardPointAnchor {
  const shared = {
    kind: "artboard-point" as const,
    boardId: frameId,
    selector: selection.selector,
    textHint: selection.textHint,
    x: selection.x,
    y: selection.y,
    viewportWidth: selection.viewportWidth,
  };
  return identity.kind === "inline"
    ? { ...shared, htmlDigest: identity.htmlDigest }
    : { ...shared, revisionId: identity.revisionId };
}

export type SceneCommentsOptions = {
  artifactId: string;
  revisionId: string;
  scene: Scene;
  kind: SceneCommentKind;
  layoutKey: string;
  panel: ArtifactPanelController;
  showResolved: boolean;
  onShowResolvedChange: (next: boolean) => void;
  canCreate: boolean;
  autoResolve?: boolean;
  interior?: InteriorSession;
  stageRef?: RefObject<HTMLElement | null>;
};

export function useSceneComments({
  artifactId,
  revisionId,
  scene,
  kind,
  layoutKey,
  panel,
  showResolved,
  onShowResolvedChange,
  canCreate,
  autoResolve = false,
  interior,
  stageRef,
}: SceneCommentsOptions): ScenePinContextValue {
  const client = useQueryClient();
  const revision = revisionId === "" ? null : revisionId;
  const comments = useArtifactComments({ artifactId, revisionId: revision, commentLocked: false });
  const basePermission = useMemo(() => sceneCommentPermission(comments.canComment), [comments.canComment]);
  const permission = useMemo<SceneCommentPermission>(
    () => ({
      create: basePermission.create && canCreate,
      reply: basePermission.reply,
      resolve: basePermission.resolve,
    }),
    [basePermission, canCreate],
  );
  const threads = comments.list.comments;
  const placement = useMemo(() => sceneThreadPlacement(scene, threads), [scene, threads]);
  const [selecting, setSelecting] = useState(false);
  const [artboardPins, setArtboardPins] = useState<Readonly<Record<string, readonly ArtboardOverlayPin[]>>>({});
  const [openId, setOpenId] = useState<string | null>(null);
  const [draft, setDraft] = useState<ScenePinDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const panelRef = useRef(panel);
  panelRef.current = panel;
  const showSelecting = permission.create && selecting;
  const openDraft = permission.create ? draft : null;
  const [permitted, setPermitted] = useState(permission.create);
  if (permitted !== permission.create) {
    setPermitted(permission.create);
    setSelecting(false);
    setDraft(null);
  }

  const interiorFrameId = interior?.artboardFrame?.id ?? null;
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

  const refresh = useCallback(async () => {
    await invalidateComments(client, artifactId);
  }, [artifactId, client]);

  const createThread = useCallback(
    async (anchor: AnyCommentAnchor, body: string): Promise<string | null> => {
      if (!permission.create || revision === null || body.trim() === "") return null;
      setBusy(true);
      setNotice(null);
      const result = await createComment(artifactId, { anchor, body, expectedRevisionId: revision });
      setBusy(false);
      if (!result.ok) {
        const message = commentErrorMessage(result.code);
        setNotice(message);
        return message;
      }
      await refresh();
      setOpenId(result.value);
      setSelecting(false);
      panelRef.current.open("comments");
      return null;
    },
    [artifactId, permission.create, refresh, revision],
  );

  const submitDraft = useCallback(
    async (body: string): Promise<string | null> => {
      if (draft === null) return null;
      const failure = await createThread(draft.anchor, body);
      if (failure === null) setDraft(null);
      return failure;
    },
    [createThread, draft],
  );

  const reply = useCallback(
    async (id: string, body: string): Promise<string | null> => {
      if (!permission.reply || body.trim() === "") return null;
      setNotice(null);
      const result = await createComment(artifactId, { body, parentId: id });
      if (!result.ok) {
        const message = commentErrorMessage(result.code);
        setNotice(message);
        return message;
      }
      await refresh();
      return null;
    },
    [artifactId, permission.reply, refresh],
  );

  const resolveThread = useCallback(
    async (id: string, resolved: boolean): Promise<string | null> => {
      if (!permission.resolve) return null;
      setNotice(null);
      const result = await resolveComment(artifactId, id, resolved);
      if (!result.ok) {
        const message = commentErrorMessage(result.code);
        setNotice(message);
        return message;
      }
      if (resolved && !showResolved) setOpenId((current) => (current === id ? null : current));
      await refresh();
      return null;
    },
    [artifactId, permission.resolve, refresh, showResolved],
  );

  const removeThread = useCallback(
    async (id: string, replyId?: string): Promise<string | null> => {
      if (!permission.reply) return null;
      setNotice(null);
      const result = await deleteComment(artifactId, replyId ?? id);
      if (!result.ok) {
        const message = commentErrorMessage(result.code);
        setNotice(message);
        return message;
      }
      if (replyId === undefined) setOpenId((current) => (current === id ? null : current));
      await refresh();
      return null;
    },
    [artifactId, permission.reply, refresh],
  );

  const resolving = useRef(new Set<string>());
  useEffect(() => {
    if (!autoResolve || !permission.resolve || interiorFrameId === null) return;
    if (comments.status === "loading" || comments.status === "error") return;
    for (const id of interiorCommentResolveOf({
      snapshot: interiorSnapshot,
      frameId: interiorFrameId,
      threads: interiorThreads,
      savedDigest: interiorSavedDigest,
    })) {
      if (resolving.current.has(id)) continue;
      resolving.current.add(id);
      void resolveThread(id, true).then((failure) => {
        if (failure !== null) resolving.current.delete(id);
      });
    }
  }, [
    comments.status,
    interiorFrameId,
    interiorSavedDigest,
    interiorSnapshot,
    interiorThreads,
    permission.resolve,
    resolveThread,
  ]);

  const openThread = useCallback((id: string) => {
    setNotice(null);
    setDraft(null);
    setSelecting(false);
    setOpenId(id);
    panelRef.current.open("comments");
  }, []);
  const closeThread = useCallback(() => setOpenId(null), []);
  const beginDraft = useCallback(
    (next: ScenePinDraft) => {
      if (!permission.create) return;
      setNotice(null);
      setOpenId(null);
      setDraft(next);
    },
    [permission.create],
  );
  const cancelDraft = useCallback(() => {
    setNotice(null);
    setDraft(null);
  }, []);
  const openComments = useCallback(() => panelRef.current.open("comments"), []);
  const closeComments = useCallback(() => {
    panelRef.current.close();
    setOpenId(null);
  }, []);
  const toggleComments = useCallback(() => {
    if (panelRef.current.panel === "comments") {
      closeComments();
      return;
    }
    openComments();
  }, [closeComments, openComments]);

  useEffect(() => {
    if (openId === null) return;
    const escaped = openId.replace(/["\\]/g, "\\$&");
    const node = document.querySelector<HTMLElement>(`[data-scene-pin="${escaped}"], [data-thread-id="${escaped}"]`);
    if (node === null) return;
    node.classList.remove("comment-flash");
    void node.offsetWidth;
    node.classList.add("comment-flash");
    node.scrollIntoView?.({ block: "nearest" });
  }, [openId]);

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

  const value = useMemo<ScenePinContextValue>(
    () => ({
      kind,
      permission,
      selecting: showSelecting,
      setSelecting,
      threads,
      panelThreads,
      placements,
      status: comments.status,
      pins: visiblePins,
      orphans: placement.orphans,
      artboardPins,
      reportArtboardPins,
      interiorPins,
      interiorChanged,
      interiorFrameId,
      openId,
      openThread,
      closeThread,
      draft: openDraft,
      beginDraft,
      cancelDraft,
      submitDraft,
      createThread,
      reply,
      resolveThread,
      removeThread,
      refresh,
      busy,
      notice,
      layoutKey,
      revisionId: revision ?? "",
      showResolved,
      setShowResolved: onShowResolvedChange,
      commentCount: threads.filter((thread) => thread.resolvedAt === null).length,
      commentsOpen: panel.panel === "comments",
      openComments,
      toggleComments,
      closeComments,
      stageRef,
    }),
    [
      artboardPins,
      beginDraft,
      busy,
      cancelDraft,
      closeComments,
      closeThread,
      comments.status,
      createThread,
      draft,
      interiorChanged,
      interiorFrameId,
      interiorPins,
      kind,
      layoutKey,
      notice,
      onShowResolvedChange,
      openComments,
      openDraft,
      openId,
      openThread,
      panel.panel,
      panelThreads,
      placements,
      permission,
      placement.orphans,
      refresh,
      removeThread,
      reply,
      reportArtboardPins,
      resolveThread,
      revision,
      showResolved,
      showSelecting,
      stageRef,
      submitDraft,
      threads,
      toggleComments,
      visiblePins,
    ],
  );

  return value;
}

export function SceneCommentsPanel() {
  const pins = useScenePins();
  const viewerId = useSessionUser()?.id ?? null;
  if (pins === null) return null;
  return (
    <CommentsPanel
      threads={pins.panelThreads}
      placements={pins.placements}
      status={pins.status}
      activeId={pins.openId}
      onActivate={(id) => {
        if (id === null) pins.closeThread();
        else pins.openThread(id);
      }}
      onResolve={pins.permission.resolve ? (thread, resolved) => pins.resolveThread(thread.id, resolved) : undefined}
      onReply={pins.permission.reply ? (thread, body) => pins.reply(thread.id, body) : undefined}
      onDelete={pins.permission.reply ? (thread, reply) => pins.removeThread(thread.id, reply?.id) : undefined}
      onRetry={() => {
        void pins.refresh();
      }}
      canComment={pins.permission.reply}
      showResolved={pins.showResolved}
      onShowResolvedChange={pins.setShowResolved}
      onClose={pins.closeComments}
      viewerId={viewerId}
    />
  );
}

export function SceneCommentDock() {
  const pins = useScenePins();
  const [style, setStyle] = useState<CSSProperties | null>(null);
  const draft = pins?.draft ?? null;
  const stage = pins?.stageRef?.current ?? null;
  useLayoutEffect(() => {
    if (pins === null || draft === null) {
      setStyle(null);
      return;
    }
    const place = () => {
      const node = document.querySelector<HTMLElement>("[data-scene-draft]");
      if (node === null) {
        setStyle(null);
        return;
      }
      const rect = node.getBoundingClientRect();
      const bounds = stage?.getBoundingClientRect();
      const left = bounds?.left ?? 0;
      const top = bounds?.top ?? 0;
      const right = bounds?.right ?? window.innerWidth;
      const bottom = bounds?.bottom ?? window.innerHeight;
      const width = Math.min(270, Math.max(180, right - left - 16));
      const maxLeft = Math.max(left + 8, right - width - 8);
      const maxTop = Math.max(top + 8, bottom - 120);
      setStyle({
        position: "fixed",
        left: Math.max(left + 8, Math.min(rect.right + 8, maxLeft)),
        top: Math.max(top + 8, Math.min(rect.top, maxTop)),
        width,
        zIndex: 40,
      });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [draft, pins, pins?.layoutKey, stage]);
  if (pins === null || draft === null || !pins.permission.create) return null;
  return (
    <div data-scene-comment-dock="" className="comment-new-box" style={style ?? undefined}>
      <CommentField
        key={`${draft.anchor.kind}:${draft.left}:${draft.top}`}
        mode="new"
        bare
        autoFocus
        onSubmit={pins.submitDraft}
        onCancel={pins.cancelDraft}
      />
    </div>
  );
}

export function FrameScenePins({ frame }: { frame: SceneFrame }) {
  const pins = useScenePins();
  if (pins === null) return null;
  const artboard = frameHtmlOf(frame) !== null;
  const nodePins = pins.pins.filter((pin) => pin.frameId === frame.id);
  const artboardPins = pins.artboardPins[frame.id] ?? [];
  const draftHere = pins.draft?.frameId === frame.id ? pins.draft : null;
  const pick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!pins.selecting || !pins.permission.create || artboard) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (!(rect.width > 0) || !(rect.height > 0)) return;
    const point = {
      x: (event.clientX - rect.left) * (frame.w / rect.width),
      y: (event.clientY - rect.top) * (frame.h / rect.height),
    };
    const anchor = sceneNodeAnchorAt(
      pins.kind === "deck" ? "slide-point" : "board-point",
      frame.id,
      frameNodesOf(frame),
      point,
    );
    if (anchor === null) return;
    const placed = sceneThreadPlacement({ frames: [frame] }, [{ id: "draft", anchor }]).pins[0];
    pins.beginDraft({
      frameId: frame.id,
      left: placed?.left ?? point.x,
      top: placed?.top ?? point.y,
      label: pins.kind === "deck" ? "Slide" : "Canvas",
      anchor,
    });
  };
  return (
    <>
      {pins.selecting && pins.permission.create && !artboard ? (
        <div
          className="scene-comment-catcher"
          role="button"
          tabIndex={0}
          aria-label={pins.kind === "deck" ? "Pick a point on this slide" : "Pick a point on this frame"}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={pick}
        />
      ) : null}
      {nodePins.map((pin) => (
        <ScenePinButton
          key={pin.id}
          id={pin.id}
          number={pin.number}
          left={pin.left}
          top={pin.top}
          nodeId={pin.nodeId}
          active={pins.openId === pin.id}
          onOpen={pins.openThread}
        />
      ))}
      {artboardPins.map((pin) => (
        <ScenePinButton
          key={pin.id}
          id={pin.id}
          number={pin.number}
          left={pin.left}
          top={pin.top}
          active={pins.openId === pin.id}
          onOpen={pins.openThread}
        />
      ))}
      {draftHere === null ? null : (
        <span
          className="scene-comment-marker"
          data-scene-draft=""
          style={{ left: draftHere.left, top: draftHere.top }}
        />
      )}
    </>
  );
}

function ScenePinButton({
  id,
  number,
  left,
  top,
  nodeId,
  active,
  onOpen,
}: {
  id: string;
  number: number;
  left: number;
  top: number;
  nodeId?: string;
  active: boolean;
  onOpen: (id: string) => void;
}) {
  return (
    <button
      type="button"
      className="scene-comment-pin"
      data-scene-pin={id}
      data-thread-id={id}
      data-node-id={nodeId}
      data-active={active ? "true" : undefined}
      aria-label={`Comment thread ${number}`}
      style={{ left, top }}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        onOpen(id);
      }}
    >
      {number}
    </button>
  );
}

export function SceneCommentChrome() {
  const pins = useScenePins();
  useDismissLayer(
    pins?.selecting === true && pins.openId === null && pins.draft === null,
    () => pins?.setSelecting(false),
    DISMISS_LEVEL.commentPick,
  );
  if (pins === null) return null;
  return (
    <>
      {pins.kind === "deck" && pins.permission.create ? (
        <div className="scene-comment-tools">
          <button
            type="button"
            className="scene-comment-toggle"
            data-scene-comment-toggle=""
            aria-pressed={pins.selecting}
            onClick={() => toggleSceneCommenting(pins)}
          >
            {pins.selecting ? "Done" : "Comment"}
          </button>
        </div>
      ) : null}
      {pins.notice !== null && pins.draft === null && pins.openId === null ? (
        <p className="scene-comment-notice" role="status">
          {pins.notice}
        </p>
      ) : null}
    </>
  );
}
