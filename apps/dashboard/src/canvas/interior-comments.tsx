import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import type { InteriorPointAnchor } from "@artiflow/domain/comment-anchors";
import type { InteriorSnapshot } from "@artiflow/domain/interior-protocol";

import { createComment, resolveComment } from "../comments-api.ts";
import { commentsQuery, invalidateComments } from "../query/comments.ts";
import {
  INTERIOR_COMMENT_CHANGED,
  INTERIOR_COMMENT_CONFLICT,
  INTERIOR_COMMENT_FAILED,
  INTERIOR_COMMENT_UNAVAILABLE,
  interiorCommentAnchorAtOf,
  interiorCommentChangedOf,
  interiorCommentPinAtOf,
  interiorCommentPinsOf,
  interiorCommentResolveOf,
  interiorCommentThreadsOf,
} from "./interior-comments.ts";

const noticeOf = (code: string): string =>
  code === "revision_conflict" ? INTERIOR_COMMENT_CONFLICT : INTERIOR_COMMENT_FAILED;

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
  readonly onRequestSnapshot: () => void;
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
  onRequestSnapshot,
}: LayerProps) {
  const client = useQueryClient();
  const comments = useQuery(commentsQuery(artifactId, revisionId));
  const list = comments.data?.ok === true ? comments.data.value : null;
  const canComment = list?.canComment === true;
  const threads = useMemo(
    () => (list === null ? [] : interiorCommentThreadsOf(list.comments, frameId)),
    [list, frameId],
  );
  const openThreads = useMemo(() => threads.filter((thread) => thread.resolvedAt === null), [threads]);
  const pins = interiorCommentPinsOf({ snapshot, frameId, threads: openThreads });
  const changed = useMemo(
    () => new Set(interiorCommentChangedOf(snapshot, frameId, openThreads)),
    [snapshot, frameId, openThreads],
  );
  const [mode, setMode] = useState(false);
  const [draft, setDraft] = useState<InteriorPointAnchor | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [body, setBody] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const resolving = useRef(new Set<string>());
  const inverse = scale > 0 && Number.isFinite(scale) ? 1 / scale : 1;
  const open = threads.find((thread) => thread.id === openId) ?? null;
  const draftAt = draft === null ? null : interiorCommentPinAtOf(snapshot, draft);
  const openAt = open === null ? null : interiorCommentPinAtOf(snapshot, open.anchor);

  useEffect(() => {
    if (!mode) setDraft(null);
  }, [mode]);
  useEffect(() => {
    if (!canComment || snapshot !== null) return;
    onRequestSnapshot();
  }, [canComment, onRequestSnapshot, snapshot]);
  useEffect(() => {
    if (!canComment || list === null) return;
    for (const id of interiorCommentResolveOf({ snapshot, frameId, threads, savedDigest })) {
      if (resolving.current.has(id)) continue;
      resolving.current.add(id);
      void resolveComment(artifactId, id, true).then(async (result) => {
        if (result.ok) await invalidateComments(client, artifactId);
        else resolving.current.delete(id);
      });
    }
  }, [artifactId, canComment, client, frameId, list, savedDigest, snapshot, threads]);

  if (!canComment) return null;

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
      setNotice(noticeOf(result.code));
      return false;
    }
    await invalidateComments(client, artifactId);
    return true;
  };
  const sendDraft = async () => {
    if (draft === null) return;
    if (await create(draft, body)) {
      setBody("");
      setDraft(null);
      setMode(false);
    }
  };
  const sendReply = async () => {
    if (open === null) return;
    if (await create(open.anchor, body, open.id)) setBody("");
  };
  const resolve = async (id: string) => {
    setBusy(true);
    setNotice(null);
    const result = await resolveComment(artifactId, id, true);
    setBusy(false);
    if (!result.ok) {
      setNotice(noticeOf(result.code));
      return;
    }
    setOpenId(null);
    setBody("");
    await invalidateComments(client, artifactId);
  };
  const pick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!mode || snapshot === null) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (!(rect.width > 0) || !(rect.height > 0)) return;
    const anchor = interiorCommentAnchorAtOf({
      snapshot,
      frameId,
      point: {
        x: (event.clientX - rect.left) * (frameW / rect.width),
        y: (event.clientY - rect.top) * (frameH / rect.height),
      },
    });
    if (anchor === null) {
      setNotice(INTERIOR_COMMENT_UNAVAILABLE);
      return;
    }
    setNotice(null);
    setBody("");
    setOpenId(null);
    setDraft(anchor);
  };
  const composer = (at: { x: number; y: number } | null, onSend: () => void, onCancel: () => void) =>
    at === null ? null : (
      <div className="canvas-comment-composer" style={{ left: at.x, top: at.y }} data-interior-comment-composer="">
        <form
          className="canvas-comment-panel"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
          onSubmit={(event) => {
            event.preventDefault();
            onSend();
          }}
        >
          <textarea
            aria-label="Comment"
            className="canvas-comment-input"
            rows={3}
            value={body}
            onChange={(event) => setBody(event.target.value)}
            placeholder={draft === null ? "Reply to this thread" : "Comment on this element"}
          />
          {notice === null ? null : (
            <p className="canvas-comment-notice" role="status">
              {notice}
            </p>
          )}
          <div className="canvas-comment-actions">
            <button type="submit" className="canvas-comment-send" disabled={busy || readOnly || body.trim() === ""}>
              Comment
            </button>
            <button
              type="button"
              className="canvas-comment-cancel"
              onClick={() => {
                setBody("");
                setNotice(null);
                onCancel();
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      </div>
    );

  return (
    <div
      className="canvas-comments"
      data-interior-frame={frameId}
      data-commenting={mode ? "true" : undefined}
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
      <div className="canvas-comments-toolbar">
        <button
          type="button"
          className="canvas-comments-mode"
          aria-pressed={mode}
          disabled={snapshot === null || readOnly}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={() => {
            setNotice(null);
            setDraft(null);
            setOpenId(null);
            setMode((current) => !current);
          }}
        >
          {mode ? "Done" : "Comment"}
        </button>
      </div>
      {mode ? (
        <div
          className="canvas-comments-catcher"
          role="button"
          tabIndex={0}
          aria-label="Pick an element to comment on"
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
              setBody("");
              setDraft(null);
              setMode(false);
              setOpenId(pin.id);
            }}
          >
            {pin.changed ? "!" : pin.number}
          </button>
        </div>
      ))}
      {draftAt === null ? null : composer(draftAt, sendDraft, () => setDraft(null))}
      {open === null ? null : (
        <div className="canvas-comment-thread" style={openAt === null ? undefined : { left: openAt.x, top: openAt.y }}>
          <div
            className="canvas-comment-panel"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
          >
            <p className="canvas-comment-body">{open.body}</p>
            {open.replies.map((entry) => (
              <p key={entry.id} className="canvas-comment-reply">
                {entry.body}
              </p>
            ))}
            {changed.has(open.id) ? (
              <p className="canvas-comment-state" role="status">
                {INTERIOR_COMMENT_CHANGED}
              </p>
            ) : null}
            <form
              className="canvas-comment-reply-form"
              onSubmit={(event) => {
                event.preventDefault();
                void sendReply();
              }}
            >
              <textarea
                aria-label="Reply"
                className="canvas-comment-input"
                rows={2}
                value={body}
                onChange={(event) => setBody(event.target.value)}
                placeholder="Reply to this thread"
              />
              {notice === null ? null : (
                <p className="canvas-comment-notice" role="status">
                  {notice}
                </p>
              )}
              <button type="submit" className="canvas-comment-send" disabled={busy || readOnly || body.trim() === ""}>
                Reply
              </button>
            </form>
            <div className="canvas-comment-actions">
              <button
                type="button"
                className="canvas-comment-resolve"
                disabled={busy || readOnly}
                onClick={() => void resolve(open.id)}
              >
                Resolve
              </button>
              <button type="button" className="canvas-comment-cancel" onClick={() => setOpenId(null)}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}
      {notice !== null && draft === null && open === null ? (
        <p className="canvas-comment-notice canvas-comment-notice-floating" role="status">
          {notice}
        </p>
      ) : null}
    </div>
  );
}
