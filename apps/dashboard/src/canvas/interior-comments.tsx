import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import type { InteriorPointAnchor } from "@artiflow/domain/comment-anchors";
import type { InteriorSnapshot } from "@artiflow/domain/interior-protocol";

import { CommentComposer } from "@/components/comments/comment-composer.tsx";
import { CommentThreadCard } from "@/components/comments/comment-thread-card.tsx";
import { commentErrorMessage } from "@/components/comments/comment-errors.ts";
import { useArtifactComments } from "@/components/comments/use-artifact-comments.ts";

import { createComment, deleteComment, resolveComment, type CommentThread } from "../comments-api.ts";
import { invalidateComments } from "../query/comments.ts";
import {
  INTERIOR_COMMENT_CHANGED,
  INTERIOR_COMMENT_UNAVAILABLE,
  commentDockAtOf,
  interiorCommentAnchorAtOf,
  interiorCommentChangedOf,
  interiorCommentPinAtOf,
  interiorCommentPinsOf,
  interiorCommentResolveOf,
  interiorCommentThreadsOf,
} from "./interior-comments.ts";

export type InteriorCommentRequest = {
  readonly serial: number;
  readonly point: { readonly x: number; readonly y: number };
};

type LayerProps = {
  readonly artifactId: string;
  readonly revisionId: string;
  readonly frameId: string;
  readonly frameW: number;
  readonly frameH: number;
  readonly placement: { readonly x: number; readonly y: number };
  readonly scale: number;
  readonly snapshot: InteriorSnapshot | null;
  readonly savedDigest: string | null;
  readonly readOnly: boolean;
  readonly picking: boolean;
  readonly request: InteriorCommentRequest | null;
  readonly onRequestSnapshot: () => void;
  readonly onDone: () => void;
  readonly onPickPoint: (point: { readonly x: number; readonly y: number }) => void;
};

export function InteriorCommentLayer({
  artifactId,
  revisionId,
  frameId,
  frameW,
  frameH,
  placement,
  scale,
  snapshot,
  savedDigest,
  readOnly,
  picking,
  request,
  onRequestSnapshot,
  onDone,
  onPickPoint,
}: LayerProps) {
  const client = useQueryClient();
  const { list, status, canComment } = useArtifactComments({
    artifactId,
    revisionId,
    commentLocked: readOnly,
  });
  const threads = useMemo(() => interiorCommentThreadsOf<CommentThread>(list.comments, frameId), [list, frameId]);
  const openThreads = useMemo(() => threads.filter((thread) => thread.resolvedAt === null), [threads]);
  const pins = interiorCommentPinsOf({ snapshot, frameId, threads: openThreads });
  const changed = useMemo(
    () => new Set(interiorCommentChangedOf(snapshot, frameId, openThreads)),
    [snapshot, frameId, openThreads],
  );
  const [draft, setDraft] = useState<InteriorPointAnchor | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const resolving = useRef(new Set<string>());
  const handledRequest = useRef(0);
  const dock = useRef<HTMLDivElement>(null);
  const unit = scale > 0 && Number.isFinite(scale) ? scale : 1;
  const inverse = 1 / unit;
  const open = threads.find((thread) => thread.id === openId) ?? null;
  const draftAt = draft === null ? null : interiorCommentPinAtOf(snapshot, draft);
  const openAt = open === null ? null : interiorCommentPinAtOf(snapshot, open.anchor);

  const pickingBefore = useRef(picking);
  useEffect(() => {
    const ended = pickingBefore.current && !picking;
    pickingBefore.current = picking;
    if (!ended) return;
    setNotice(null);
    setDraft(null);
  }, [picking]);
  useEffect(() => {
    setDraft(null);
    setOpenId(null);
    setNotice(null);
  }, [frameId]);
  useEffect(() => {
    if (request === null || request.serial <= handledRequest.current) return;
    if (snapshot === null) return;
    handledRequest.current = request.serial;
    const anchor = interiorCommentAnchorAtOf({ snapshot, frameId, point: request.point });
    if (anchor === null) {
      setNotice(INTERIOR_COMMENT_UNAVAILABLE);
      return;
    }
    setNotice(null);
    setOpenId(null);
    setDraft(anchor);
  }, [frameId, request, snapshot]);
  useEffect(() => {
    if (openId === null) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && dock.current?.contains(event.target) === true) return;
      setOpenId(null);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [openId]);
  useEffect(() => {
    if (!canComment || snapshot !== null) return;
    onRequestSnapshot();
  }, [canComment, onRequestSnapshot, snapshot]);
  const autoResolve = useMutation({
    mutationFn: async (id: string) => {
      const result = await resolveComment(artifactId, id, true);
      if (result.ok) await invalidateComments(client, artifactId);
      return { id, ok: result.ok };
    },
    onSettled: (outcome, _error, id) => {
      if (outcome?.ok !== true) resolving.current.delete(id);
    },
  });
  const resolvePending = autoResolve.mutate;
  useEffect(() => {
    if (!canComment || status === "loading" || status === "error") return;
    for (const id of interiorCommentResolveOf({ snapshot, frameId, threads, savedDigest })) {
      if (resolving.current.has(id)) continue;
      resolving.current.add(id);
      resolvePending(id);
    }
  }, [canComment, frameId, resolvePending, savedDigest, snapshot, status, threads]);

  if (!canComment) return null;

  const fail = (code: string) => {
    setNotice(commentErrorMessage(code));
  };
  const create = async (anchor: InteriorPointAnchor, text: string, parentId?: string): Promise<boolean> => {
    if (text.trim() === "" || busy) return false;
    setBusy(true);
    setNotice(null);
    const result = await createComment(
      artifactId,
      parentId === undefined ? { anchor, body: text, expectedRevisionId: revisionId } : { body: text, parentId },
    );
    setBusy(false);
    if (!result.ok) {
      fail(result.code);
      return false;
    }
    await invalidateComments(client, artifactId);
    return true;
  };
  const sendDraft = async (text: string) => {
    if (draft === null) return;
    if (await create(draft, text)) {
      setDraft(null);
      onDone();
    }
  };
  const sendReply = async (id: string, text: string) => {
    const thread = threads.find((candidate) => candidate.id === id);
    if (thread === undefined) return;
    await create(thread.anchor, text, thread.id);
  };
  const resolveThread = async (id: string, resolved: boolean) => {
    setBusy(true);
    setNotice(null);
    const result = await resolveComment(artifactId, id, resolved);
    setBusy(false);
    if (!result.ok) {
      fail(result.code);
      return;
    }
    await invalidateComments(client, artifactId);
  };
  const removeThread = async (id: string, entryId: string | undefined) => {
    setBusy(true);
    setNotice(null);
    const result = await deleteComment(artifactId, entryId ?? id);
    setBusy(false);
    if (!result.ok) {
      fail(result.code);
      return;
    }
    if (entryId === undefined) setOpenId(null);
    await invalidateComments(client, artifactId);
  };
  const step = (delta: number) => {
    const index = threads.findIndex((thread) => thread.id === openId);
    if (index === -1) return;
    const next = threads[(index + delta + threads.length) % threads.length];
    if (next !== undefined) setOpenId(next.id);
  };
  const pick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!picking) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (!(rect.width > 0) || !(rect.height > 0)) return;
    setNotice(null);
    setOpenId(null);
    onPickPoint({
      x: (event.clientX - rect.left) * (frameW / rect.width),
      y: (event.clientY - rect.top) * (frameH / rect.height),
    });
  };
  const dockAt = (at: { x: number; y: number } | null): { x: number; y: number } | null =>
    at === null ? null : commentDockAtOf({ at, frameW, frameH, inverse });
  const dockStyle = (at: { x: number; y: number }): React.CSSProperties =>
    ({
      left: at.x,
      top: at.y,
      "--canvas-comment-max-h": `${Math.max(frameH * unit - 2 * 8, 120)}px`,
    }) as React.CSSProperties;
  const draftPosition = dockAt(draftAt);
  const openPosition = dockAt(openAt);
  const openIndex = Math.max(
    0,
    threads.findIndex((thread) => thread.id === openId),
  );

  return (
    <div
      className="canvas-comments"
      data-interior-frame={frameId}
      data-commenting={picking ? "true" : undefined}
      style={
        {
          left: placement.x,
          top: placement.y,
          width: frameW,
          height: frameH,
          "--canvas-interior-inverse": String(inverse),
        } as React.CSSProperties
      }
    >
      {picking ? (
        <div
          className="canvas-comments-catcher"
          role="button"
          tabIndex={0}
          aria-label="Pick the element under the cursor to comment on it"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={pick}
        />
      ) : null}
      {pins.map((pin) => (
        <div key={pin.id} className="canvas-comment-anchor" style={{ left: pin.left, top: pin.top }}>
          <button
            type="button"
            className="canvas-comment-pin"
            data-changed={pin.changed ? "true" : undefined}
            aria-label={`Comment ${pin.number}${pin.changed ? `, ${INTERIOR_COMMENT_CHANGED}` : ""}`}
            title={pin.changed ? `${INTERIOR_COMMENT_CHANGED} · Comment ${pin.number}` : `Comment ${pin.number}`}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              setNotice(null);
              setDraft(null);
              onDone();
              setOpenId(pin.id);
            }}
          >
            {pin.changed ? "!" : pin.number}
          </button>
        </div>
      ))}
      {draft === null || draftPosition === null ? null : (
        <div
          ref={dock}
          className="canvas-comment-dock"
          style={dockStyle(draftPosition)}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <CommentComposer
            key={`draft:${draft.nodeId}:${draft.point.x}:${draft.point.y}`}
            draft={{ quotedText: draft.tag, body: "", busy, error: notice }}
            autoFocus
            onSubmit={(text) => void sendDraft(text)}
            onCancel={() => {
              setNotice(null);
              setDraft(null);
            }}
          />
        </div>
      )}
      {open === null || openPosition === null ? null : (
        <div
          ref={dock}
          className="canvas-comment-dock"
          style={dockStyle(openPosition)}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <CommentThreadCard
            key={open.id}
            thread={{ ...open, stale: changed.has(open.id), staleLabel: INTERIOR_COMMENT_CHANGED }}
            canComment={canComment}
            navigation={{
              index: openIndex,
              total: threads.length,
              onPrevious: () => step(-1),
              onNext: () => step(1),
            }}
            onClose={() => setOpenId(null)}
            onResolve={(thread, resolved) => void resolveThread(thread.id, resolved)}
            onReply={(thread, text) => void sendReply(thread.id, text)}
            onDelete={(thread, reply) => void removeThread(thread.id, reply?.id)}
          />
        </div>
      )}
      {notice !== null && draft === null && open === null ? (
        <p className="canvas-comment-notice" role="status">
          {notice}
        </p>
      ) : null}
    </div>
  );
}
