import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import type { ArtboardPointAnchor, BoardPointAnchor, SlidePointAnchor } from "@artiflow/domain/comment-anchors";
import { frameHtmlOf, frameNodesOf, type Scene, type SceneFrame } from "@artiflow/domain/scene";
import {
  sceneCommentPermission,
  sceneNodeAnchorAt,
  sceneOrphanLine,
  sceneThreadPlacement,
  SCENE_ORPHAN_TITLE,
  type SceneCommentPermission,
  type ScenePinFrameIdentity,
  type SceneThreadOrphan,
  type SceneThreadPin,
} from "@artiflow/domain/scene-thread-placement";

import { CommentComposer } from "@/components/comments/comment-composer.tsx";
import { commentErrorMessage } from "@/components/comments/comment-errors.ts";
import { CommentThreadCard } from "@/components/comments/comment-thread-card.tsx";
import { useArtifactComments } from "@/components/comments/use-artifact-comments.ts";
import { DISMISS_LEVEL } from "@/components/ui/dismiss-stack.ts";
import { Toolbar, ToolbarButton } from "@/components/ui/toolbar.tsx";
import { useDismissLayer } from "@/components/ui/use-dismiss-layer.ts";

import { createComment, deleteComment, resolveComment, type CommentThread } from "../comments-api.ts";
import { invalidateComments } from "../query/comments.ts";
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

type ScenePinContextValue = {
  readonly kind: SceneCommentKind;
  readonly permission: SceneCommentPermission;
  readonly selecting: boolean;
  readonly setSelecting: (on: boolean) => void;
  readonly threads: readonly CommentThread[];
  readonly pins: readonly SceneThreadPin[];
  readonly orphans: readonly SceneThreadOrphan[];
  readonly artboardPins: Readonly<Record<string, readonly ArtboardOverlayPin[]>>;
  readonly reportArtboardPins: (frameId: string, pins: readonly ArtboardOverlayPin[]) => void;
  readonly openId: string | null;
  readonly openThread: (id: string) => void;
  readonly closeThread: () => void;
  readonly draft: ScenePinDraft | null;
  readonly beginDraft: (draft: ScenePinDraft) => void;
  readonly cancelDraft: () => void;
  readonly submitDraft: (body: string) => void;
  readonly reply: (id: string, body: string) => void;
  readonly resolveThread: (id: string, resolved: boolean) => void;
  readonly removeThread: (id: string) => void;
  readonly busy: boolean;
  readonly notice: string | null;
  readonly layoutKey: string;
  readonly revisionId: string;
};

const ScenePinContext = createContext<ScenePinContextValue | null>(null);

export const useScenePins = (): ScenePinContextValue | null => useContext(ScenePinContext);

export const toggleSceneCommenting = (pins: ScenePinContextValue): void => {
  pins.cancelDraft();
  pins.closeThread();
  pins.setSelecting(!pins.selecting);
};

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

const labelOf = (anchor: ScenePinDraft["anchor"]): string => {
  if (anchor.kind === "artboard-point") return anchor.textHint || anchor.selector || "Artboard";
  return anchor.kind === "slide-point" ? "Slide" : "Canvas";
};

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

export function SceneComments({
  artifactId,
  revisionId,
  scene,
  kind,
  layoutKey,
  children,
}: {
  artifactId: string;
  revisionId: string;
  scene: Scene;
  kind: SceneCommentKind;
  layoutKey: string;
  children: React.ReactNode;
}) {
  const client = useQueryClient();
  const revision = revisionId === "" ? null : revisionId;
  const comments = useArtifactComments({ artifactId, revisionId: revision, commentLocked: false });
  const permission = useMemo(() => sceneCommentPermission(comments.canComment), [comments.canComment]);
  const threads = comments.list.comments;
  const placement = useMemo(() => sceneThreadPlacement(scene, threads), [scene, threads]);
  const [selecting, setSelecting] = useState(false);
  const [artboardPins, setArtboardPins] = useState<Readonly<Record<string, readonly ArtboardOverlayPin[]>>>({});
  const [openId, setOpenId] = useState<string | null>(null);
  const [draft, setDraft] = useState<ScenePinDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const dock = useRef<HTMLDivElement | null>(null);
  const showSelecting = permission.create && selecting;
  const openDraft = permission.create ? draft : null;
  const [permitted, setPermitted] = useState(permission.create);
  if (permitted !== permission.create) {
    setPermitted(permission.create);
    setSelecting(false);
    setDraft(null);
  }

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

  const fail = (code: string) => setNotice(commentErrorMessage(code));
  const refresh = async () => {
    await invalidateComments(client, artifactId);
  };
  const openThread = (id: string) => {
    setNotice(null);
    setDraft(null);
    setSelecting(false);
    setOpenId(id);
  };
  const closeThread = () => setOpenId(null);
  const beginDraft = (next: ScenePinDraft) => {
    if (!permission.create) return;
    setNotice(null);
    setOpenId(null);
    setDraft(next);
  };
  const cancelDraft = () => {
    setNotice(null);
    setDraft(null);
  };
  const submitDraft = (body: string) => {
    if (draft === null || revision === null || !permission.create || busy || body.trim() === "") return;
    setBusy(true);
    setNotice(null);
    void createComment(artifactId, { anchor: draft.anchor, body, expectedRevisionId: revision }).then(
      async (result) => {
        setBusy(false);
        if (!result.ok) {
          fail(result.code);
          return;
        }
        setDraft(null);
        setSelecting(false);
        await refresh();
      },
    );
  };
  const reply = (id: string, body: string) => {
    if (!permission.reply || busy || body.trim() === "") return;
    setBusy(true);
    setNotice(null);
    void createComment(artifactId, { body, parentId: id }).then(async (result) => {
      setBusy(false);
      if (!result.ok) {
        fail(result.code);
        return;
      }
      await refresh();
    });
  };
  const resolveThread = (id: string, resolved: boolean) => {
    if (!permission.resolve || busy) return;
    setBusy(true);
    setNotice(null);
    void resolveComment(artifactId, id, resolved).then(async (result) => {
      setBusy(false);
      if (!result.ok) {
        fail(result.code);
        return;
      }
      await refresh();
    });
  };
  const removeThread = (id: string) => {
    if (!permission.reply || busy) return;
    setBusy(true);
    setNotice(null);
    void deleteComment(artifactId, id).then(async (result) => {
      setBusy(false);
      if (!result.ok) {
        fail(result.code);
        return;
      }
      if (openId === id) setOpenId(null);
      await refresh();
    });
  };

  useEffect(() => {
    if (openId === null && openDraft === null) return;
    const outside = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (dock.current?.contains(target) === true) return;
      if (target.closest("[data-scene-pin],[data-scene-draft],[data-scene-comment-toggle]") !== null) return;
      setOpenId(null);
      if (openDraft !== null && target.closest(".comment-thread-draft") === null) setDraft(null);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [openDraft, openId]);

  const value = useMemo<ScenePinContextValue>(
    () => ({
      kind,
      permission,
      selecting: showSelecting,
      setSelecting,
      threads,
      pins: placement.pins,
      orphans: placement.orphans,
      artboardPins,
      reportArtboardPins,
      openId,
      openThread,
      closeThread,
      draft: openDraft,
      beginDraft,
      cancelDraft,
      submitDraft,
      reply,
      resolveThread,
      removeThread,
      busy,
      notice,
      layoutKey,
      revisionId: revision ?? "",
    }),
    [
      artboardPins,
      busy,
      kind,
      layoutKey,
      notice,
      openDraft,
      openId,
      permission,
      placement.orphans,
      placement.pins,
      reportArtboardPins,
      revision,
      showSelecting,
      threads,
    ],
  );

  return (
    <ScenePinContext.Provider value={value}>
      {children}
      <SceneCommentDock dockRef={dock} />
    </ScenePinContext.Provider>
  );
}

function SceneCommentDock({ dockRef }: { dockRef: React.RefObject<HTMLDivElement | null> }) {
  const pins = useScenePins();
  const [style, setStyle] = useState<React.CSSProperties | null>(null);
  const open = pins?.threads.find((thread) => thread.id === pins.openId) ?? null;
  const draft = pins?.draft ?? null;
  const marker =
    open !== null ? `[data-scene-pin="${open.id.replace(/"/g, "")}"]` : draft !== null ? "[data-scene-draft]" : null;
  useLayoutEffect(() => {
    if (pins === null || marker === null) {
      setStyle(null);
      return;
    }
    const place = () => {
      const node = document.querySelector(marker);
      if (node === null) {
        setStyle(null);
        return;
      }
      const rect = node.getBoundingClientRect();
      const width = 300;
      setStyle({
        position: "fixed",
        left: Math.max(8, Math.min(rect.right + 8, window.innerWidth - width - 8)),
        top: Math.max(8, Math.min(rect.top, window.innerHeight - 120)),
        width,
        zIndex: 40,
      });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [marker, pins, pins?.layoutKey, open?.id, draft?.left, draft?.top]);
  if (pins === null) return null;
  if (draft !== null && pins.permission.create) {
    return (
      <div ref={dockRef} className="scene-comment-dock" style={style ?? undefined}>
        <CommentComposer
          key={`${draft.anchor.kind}:${draft.left}:${draft.top}`}
          draft={{ quotedText: draft.label, body: "", busy: pins.busy, error: pins.notice }}
          autoFocus
          onSubmit={pins.submitDraft}
          onCancel={pins.cancelDraft}
        />
      </div>
    );
  }
  if (open === null) return null;
  const quoted = open.quotedText || labelOf(open.anchor as ScenePinDraft["anchor"]);
  return (
    <div ref={dockRef} className="scene-comment-dock" style={style ?? undefined}>
      <CommentThreadCard
        key={open.id}
        thread={{ ...open, quotedText: quoted }}
        canComment={pins.permission.reply}
        onClose={pins.closeThread}
        onResolve={pins.permission.resolve ? (thread, resolved) => pins.resolveThread(thread.id, resolved) : undefined}
        onReply={pins.permission.reply ? (thread, text) => pins.reply(thread.id, text) : undefined}
        onDelete={pins.permission.reply ? (thread) => pins.removeThread(thread.id) : undefined}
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
  onOpen,
}: {
  id: string;
  number: number;
  left: number;
  top: number;
  nodeId?: string;
  onOpen: (id: string) => void;
}) {
  return (
    <button
      type="button"
      className="scene-comment-pin"
      data-scene-pin={id}
      data-thread-id={id}
      data-node-id={nodeId}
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
    DISMISS_LEVEL.interaction,
  );
  if (pins === null) return null;
  const openOrphan = pins.orphans.find((orphan) => orphan.id === pins.openId) ?? null;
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
      {pins.orphans.length === 0 ? null : (
        <aside className="scene-comment-orphans" aria-label="Comment threads without a node">
          <p className="scene-comment-orphans-title">{SCENE_ORPHAN_TITLE}</p>
          <ul>
            {pins.orphans.map((orphan) => (
              <li key={orphan.id}>
                <button type="button" data-scene-pin={orphan.id} onClick={() => pins.openThread(orphan.id)}>
                  {sceneOrphanLine(orphan.number)}
                </button>
              </li>
            ))}
          </ul>
          {openOrphan === null ? null : <span className="scene-comment-marker" data-scene-pin={openOrphan.id} />}
        </aside>
      )}
      {pins.notice !== null && pins.draft === null && pins.openId === null ? (
        <p className="scene-comment-notice" role="status">
          {pins.notice}
        </p>
      ) : null}
    </>
  );
}
