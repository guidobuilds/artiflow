import {
  forwardRef,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import type { Editor } from "@tiptap/react";

import type { DocState } from "@artiflow/domain/doc";
import type { DocCommentAnchor } from "@artiflow/domain/doc-comments";
import { commentActionError, type CommentAction } from "@/components/comments/comment-errors.ts";
import { formatThreadHash, parseThreadHash } from "@/components/comments/comment-thread-navigation.ts";
import type { CommentThreadTools } from "@/components/comments/comment-thread-tools.ts";
import type { CommentAuthor, CommentThread as PanelThread, ThreadReply } from "@/components/comments/comment-types.ts";
import {
  browserCommentStorage,
  readCommentsVisible,
  writeCommentsVisible,
} from "@/components/comments/comment-visibility.ts";
import type { CommentAnchorPosition } from "@/components/comments/comments-order.ts";
import { CommentsPanel, type CommentsPanelHandle } from "@/components/comments/comments-panel.tsx";
import { useArtifactComments } from "@/components/comments/use-artifact-comments.ts";
import { useArtifactPeople } from "@/components/people/use-artifact-people.ts";
import { Button } from "@/components/ui/button.tsx";
import { DISMISS_LEVEL } from "@/components/ui/dismiss-stack.ts";
import { HintPopover } from "@/components/ui/hint.tsx";
import { ToolbarButton } from "@/components/ui/toolbar.tsx";
import { useDismissLayer } from "@/components/ui/use-dismiss-layer.ts";
import {
  assignComment,
  createComment,
  deleteComment,
  markCommentRead,
  reactToComment,
  relinkComment,
  resolveComment,
  updateComment,
  type CommentThread,
} from "../lib/comments-api.ts";
import {
  docAnchorAtSelection,
  docAnchorQuote,
  docAnchorTargetName,
  docImageAssetOf,
  docImageRegionAnchor,
} from "./doc-comment-anchors.ts";
import {
  createDocCommentMarksPlugin,
  DOC_COMMENT_MARKS_KEY,
  type DocCommentActiveMark,
  type DocCommentMarkThread,
} from "./doc-comment-marks.ts";
import { DOC_TOAST_KEYS, type DocHintState, type DocHintTarget, type DocNotify } from "./doc-feedback.ts";
import { DocImageRegionPicker } from "./doc-image-region.tsx";

export type DocCommentsProps = {
  artifactId: string;
  tabId: string;
  revisionId: string | null;
  canCreate: boolean;
  commentLocked: boolean;
  isOwner: boolean;
  editor: Editor | null;
  state: DocState;
  documentSeq?: number;
  currentUserId: string | null;
  panelHost: HTMLElement | null;
  onNotice?: DocNotify;
  hint?: DocHintState | null;
  onHintRequest?: (target: DocHintTarget, message: string) => void;
  onHintDismiss?: () => void;
  onStateChange?: (state: { visible: boolean; openCount: number; canWrite: boolean }) => void;
};

export type DocCommentsHandle = {
  toggleVisible: () => void;
  startDraft: () => void;
};

type Draft = { key: number; anchor: DocCommentAnchor };

const LEGACY_HASH = /^#comment-(.+)$/;
const PANEL_ID = "doc-comments-panel";
const NOTHING_SELECTED = "Select something to comment on.";

export const linkedDocThread = (hash: string): string | null => {
  const legacy = LEGACY_HASH.exec(hash);
  return parseThreadHash(legacy === null ? hash : `#c-${legacy[1]}`);
};

export const docThreadUnread = (thread: CommentThread, viewerId: string | null): boolean => {
  if (thread.unread !== true) return false;
  if (thread.read !== true && thread.authorId !== viewerId) return true;
  return thread.replies.some((reply) => reply.read !== true && reply.authorId !== viewerId);
};

const panelThreadOf = (thread: CommentThread, viewerId: string | null): PanelThread => ({
  id: thread.id,
  author: thread.author,
  quotedText: thread.quotedText.replaceAll("\uFFFC", ""),
  body: thread.body,
  createdAt: thread.createdAt,
  resolvedAt: thread.resolvedAt,
  canDelete: thread.canDelete,
  replies: thread.replies.map((reply) => ({
    id: reply.id,
    author: reply.author,
    body: reply.body,
    createdAt: reply.createdAt,
    canDelete: reply.canDelete,
    editedAt: reply.editedAt ?? null,
  })),
  editedAt: thread.editedAt ?? null,
  assignee: thread.assignee ?? null,
  reactions: thread.reactions ?? [],
  unread: docThreadUnread(thread, viewerId),
  removed: thread.orphaned === true,
});

export const DocComments = forwardRef<DocCommentsHandle, DocCommentsProps>(function DocComments(
  {
    artifactId,
    tabId,
    revisionId,
    canCreate,
    commentLocked,
    isOwner,
    editor,
    state,
    documentSeq,
    currentUserId,
    panelHost,
    onNotice,
    hint,
    onHintRequest,
    onHintDismiss,
    onStateChange,
  },
  ref,
) {
  const storage = useMemo(() => browserCommentStorage(), []);
  const [visible, setVisible] = useState<boolean>(
    () =>
      readCommentsVisible(storage, false) ||
      (typeof window !== "undefined" && linkedDocThread(window.location.hash) !== null),
  );
  const [focusTitle, setFocusTitle] = useState(false);
  const [showResolved, setShowResolved] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [draftBody, setDraftBody] = useState("");
  const [draftAssignee, setDraftAssignee] = useState<CommentAuthor | null>(null);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [regionPickerOpen, setRegionPickerOpen] = useState(false);
  const draftKey = useRef(0);
  const lastDocumentSeq = useRef<number | null>(null);
  const toggleRef = useRef<HTMLButtonElement | null>(null);
  const openedFromDocument = useRef(false);
  const panelRef = useRef<CommentsPanelHandle | null>(null);
  const emptyButtonRef = useRef<HTMLButtonElement>(null);
  const emptyHintId = useId();
  const { list, status, canComment, refetch } = useArtifactComments({
    artifactId,
    revisionId: revisionId ?? "v2-draft",
    tabId,
    commentLocked: commentLocked || !canCreate,
  });
  const canWrite = canCreate && !commentLocked && canComment;
  const artifactPeople = useArtifactPeople(artifactId, visible && canWrite);
  const people = useMemo(
    () => ({ ...artifactPeople, viewerId: currentUserId, isOwner }),
    [artifactPeople, currentUserId, isOwner],
  );

  useLayoutEffect(() => {
    const { hash, pathname, search } = window.location;
    const id = LEGACY_HASH.test(hash) ? linkedDocThread(hash) : null;
    if (id !== null)
      window.history.replaceState(window.history.state, "", `${pathname}${search}${formatThreadHash(id)}`);
  }, []);

  useEffect(() => {
    if (documentSeq === undefined) return;
    if (lastDocumentSeq.current === null) {
      lastDocumentSeq.current = documentSeq;
      return;
    }
    if (lastDocumentSeq.current === documentSeq) return;
    lastDocumentSeq.current = documentSeq;
    refetch();
  }, [documentSeq, refetch]);

  const threads = useMemo(
    () => list.comments.map((thread) => panelThreadOf(thread, currentUserId)),
    [currentUserId, list.comments],
  );
  const openCount = list.comments.filter((thread) => thread.resolvedAt === null).length;
  const placements = useMemo<Record<string, CommentAnchorPosition>>(() => {
    const order = new Map<string, number>();
    const visit = (node: unknown): void => {
      if (typeof node !== "object" || node === null) return;
      const { attrs, content } = node as { attrs?: { nodeId?: unknown }; content?: unknown };
      if (typeof attrs?.nodeId === "string") order.set(attrs.nodeId, order.size);
      if (Array.isArray(content)) content.forEach(visit);
    };
    if (visible) visit(state.doc);
    return Object.fromEntries(
      list.comments.map((thread, index) => {
        const at =
          thread.anchor.kind === "doc" && thread.orphaned !== true ? order.get(thread.anchor.nodeId) : undefined;
        const start = thread.anchor.kind === "doc" ? (thread.anchor.start ?? 0) : 0;
        return [thread.id, { top: at === undefined ? null : at + Math.min(start, 99_999) / 100_000, number: index }];
      }),
    );
  }, [list.comments, state, visible]);

  const marks = useRef<{ threads: readonly DocCommentMarkThread[]; active: DocCommentActiveMark | null }>({
    threads: [],
    active: null,
  });
  const activeMark = useMemo<DocCommentActiveMark | null>(
    () =>
      !visible
        ? null
        : draft !== null
          ? { kind: "draft", anchor: draft.anchor }
          : activeId !== null
            ? { kind: "thread", id: activeId }
            : null,
    [activeId, draft, visible],
  );
  marks.current = { threads: list.comments, active: activeMark };
  useEffect(() => {
    if (editor === null || editor.isDestroyed) return;
    editor.registerPlugin(
      createDocCommentMarksPlugin(
        () => marks.current.threads,
        tabId,
        () => marks.current.active,
      ),
    );
    return () => {
      if (!editor.isDestroyed) editor.unregisterPlugin(DOC_COMMENT_MARKS_KEY);
    };
  }, [editor, tabId]);
  useEffect(() => {
    if (editor === null || editor.isDestroyed) return;
    editor.view.dispatch(editor.state.tr.setMeta(DOC_COMMENT_MARKS_KEY, true));
  }, [activeMark, editor, list.comments]);

  useDismissLayer(regionPickerOpen, () => setRegionPickerOpen(false), DISMISS_LEVEL.commentConfirm);

  const show = (next: boolean) => {
    setVisible(next);
    writeCommentsVisible(storage, next);
  };
  const clearDraft = () => {
    setDraft(null);
    setDraftBody("");
    setDraftAssignee(null);
    setDraftError(null);
    setRegionPickerOpen(false);
  };
  const closePanel = () => {
    const active = document.activeElement;
    const inside = active === null || active === document.body || panelHost?.contains(active) === true;
    const toDocument = openedFromDocument.current;
    if (inside)
      window.requestAnimationFrame(() => {
        if (toDocument && editor !== null && !editor.isDestroyed) editor.view.focus();
        else toggleRef.current?.focus();
      });
    clearDraft();
    setActiveId(null);
    setAnnouncement("");
    show(false);
  };
  const toggleVisible = () => {
    if (visible) {
      if (panelRef.current === null) closePanel();
      else panelRef.current.requestClose();
      return;
    }
    openedFromDocument.current = false;
    setFocusTitle(true);
    show(true);
  };

  const startDraft = (source: DocHintTarget = "comment-header") => {
    const context = docAnchorAtSelection({ editor, state, tabId });
    if (context === null) {
      onHintRequest?.(source, NOTHING_SELECTED);
      return;
    }
    openedFromDocument.current = true;
    setFocusTitle(false);
    show(true);
    draftKey.current += 1;
    setDraft({ key: draftKey.current, anchor: context.anchor });
    setDraftError(null);
    setRegionPickerOpen(false);
    setActiveId(null);
  };

  useImperativeHandle(ref, () => ({
    toggleVisible,
    startDraft: () => {
      if (canWrite) startDraft("comment-header");
    },
  }));

  useEffect(() => {
    onStateChange?.({ visible, openCount, canWrite });
  }, [visible, openCount, canWrite, onStateChange]);

  const revealMark = (id: string, nodeId: string | null, block: ScrollLogicalPosition) => {
    const root = editor === null || editor.isDestroyed ? null : editor.view.dom;
    if (root === null) return;
    const mark =
      root.querySelector<HTMLElement>(`[data-comment-id="${CSS.escape(id)}"]`) ??
      (nodeId === null ? null : root.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(nodeId)}"]`));
    const narrow = (panelHost?.clientWidth ?? window.innerWidth) <= 680;
    mark?.scrollIntoView({ block: narrow && block === "center" ? "start" : block });
  };

  const activate = (id: string | null) => {
    setActiveId(id);
    const thread = id === null ? undefined : list.comments.find((entry) => entry.id === id);
    if (thread === undefined) return;
    if (thread.resolvedAt !== null) setShowResolved(true);
    window.requestAnimationFrame(() =>
      revealMark(thread.id, thread.anchor.kind === "doc" ? thread.anchor.nodeId : null, "nearest"),
    );
    if (canWrite && docThreadUnread(thread, currentUserId))
      void markCommentRead(artifactId, thread.id).then((result) => {
        if (result.ok) refetch();
      });
  };

  const followLink = useRef<() => void>(() => {});
  useLayoutEffect(() => {
    followLink.current = () => {
      const { hash, pathname, search } = window.location;
      const id = linkedDocThread(hash);
      if (id === null) return;
      if (LEGACY_HASH.test(hash))
        window.history.replaceState(window.history.state, "", `${pathname}${search}${formatThreadHash(id)}`);
      show(true);
      if (id === activeId) return;
      activate(id);
      refetch();
    };
  });
  useEffect(() => {
    const onHashChange = () => followLink.current();
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  const pickImageRegion = (region: NonNullable<DocCommentAnchor["region"]>): void => {
    if (draft === null || draft.anchor.targetKind !== "image") return;
    const context = docImageRegionAnchor({ state, tabId, nodeId: draft.anchor.nodeId, region });
    if (context === null) {
      setDraftError("The image region could not be placed on the current image.");
      return;
    }
    setDraft({ ...draft, anchor: context.anchor });
    setRegionPickerOpen(false);
  };

  const run = useCallback(
    async (
      action: CommentAction,
      request: Promise<{ ok: true } | { ok: false; code: string }>,
      done: string,
    ): Promise<string | null> => {
      const result = await request;
      if (!result.ok) {
        if (result.code === "comment_not_found") refetch();
        return commentActionError(action, result.code);
      }
      setAnnouncement(done);
      refetch();
      return null;
    },
    [refetch],
  );

  const submitDraft = async (body: string): Promise<string | null> => {
    if (draft === null) return null;
    setDraftError(null);
    const result = await createComment(artifactId, {
      anchor: draft.anchor,
      body,
      tabId: draft.anchor.tabId,
      ...(draftAssignee === null ? {} : { assigneeId: draftAssignee.id }),
    });
    if (!result.ok) return commentActionError("sent", result.code);
    refetch();
    clearDraft();
    setActiveId(result.value);
    setAnnouncement("Comment sent");
    panelRef.current?.focusTitle();
    return null;
  };

  const tools: CommentThreadTools = {
    people,
    canWrite,
    onEdit: (entryId, body) => run("saved", updateComment(artifactId, entryId, body), "Comment saved"),
    onAssign: (thread, person) =>
      run(
        "assigned",
        assignComment(artifactId, thread.id, person?.id ?? null),
        person === null ? "Thread unassigned" : `Assigned to ${person.name || person.id}`,
      ),
    onReact: (thread, emoji) => run("reaction", reactToComment(artifactId, thread.id, emoji), "Reaction updated"),
    onAttach: async (thread) => {
      const context = docAnchorAtSelection({ editor, state, tabId });
      if (context === null) return "Select text or a block in the doc, then attach the thread.";
      return run("attached", relinkComment(artifactId, thread.id, context.anchor), "Thread attached to the selection");
    },
    onCopyLink: (thread) => {
      const { origin, pathname, search } = window.location;
      const written = navigator.clipboard?.writeText(`${origin}${pathname}${search}${formatThreadHash(thread.id)}`);
      void Promise.resolve(written ?? Promise.reject(new Error("clipboard"))).then(
        () => onNotice?.("Comment link copied.", { tone: "success", key: DOC_TOAST_KEYS.copy }),
        () => onNotice?.("Could not copy the comment link.", { tone: "error", key: DOC_TOAST_KEYS.copy }),
      );
    },
    onQuote: (thread) => {
      activate(thread.id);
      const anchor = list.comments.find((entry) => entry.id === thread.id)?.anchor;
      window.requestAnimationFrame(() =>
        revealMark(thread.id, anchor?.kind === "doc" ? anchor.nodeId : null, "center"),
      );
    },
    targetName: (thread) => {
      const anchor = list.comments.find((entry) => entry.id === thread.id)?.anchor;
      return anchor?.kind === "doc" ? docAnchorQuote(state, anchor) : "Comment";
    },
  };

  const hintFor = (target: DocHintTarget) =>
    hint?.target === target ? { message: hint.message, onDismiss: onHintDismiss ?? (() => {}) } : undefined;
  const panelHint = hintFor("comment-panel");
  const region = draft?.anchor.region;
  const regionTools =
    draft === null || draft.anchor.targetKind !== "image" ? undefined : (
      <div className="mb-1 grid justify-items-start gap-1.5">
        {region === undefined ? null : <p className="m-0 text-[13px] text-fg-muted">Only the marked area</p>}
        <Button size="sm" className="@max-[681px]:h-11" onClick={() => setRegionPickerOpen(true)}>
          {region === undefined ? "Mark an area" : "Change the area"}
        </Button>
      </div>
    );
  const regionAsset = draft === null ? null : docImageAssetOf(state, draft.anchor.nodeId);

  return (
    <>
      <div role="group" aria-label="Comments" className="doc-header-controls flex items-center gap-0.5">
        <ToolbarButton
          ref={toggleRef}
          label={visible ? "Hide comments" : "Show comments"}
          icon="chat"
          size="sm"
          text={openCount > 0 ? String(openCount) : undefined}
          pressed={visible}
          aria-controls={PANEL_ID}
          aria-expanded={visible}
          onClick={toggleVisible}
        />
        {canWrite ? (
          <ToolbarButton
            label="New comment"
            icon="plus"
            size="sm"
            hint={hintFor("comment-header")}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => startDraft("comment-header")}
          />
        ) : null}
      </div>
      {visible && panelHost !== null
        ? createPortal(
            <div data-doc-comments="" className="contents">
              <CommentsPanel
                ref={panelRef}
                id={PANEL_ID}
                threads={threads}
                placements={placements}
                status={status}
                activeId={activeId}
                onActivate={activate}
                onClose={closePanel}
                onRetry={refetch}
                canComment={canWrite}
                viewerId={currentUserId}
                tools={tools}
                announcement={announcement}
                showResolved={showResolved}
                onShowResolvedChange={setShowResolved}
                focusTitleOnOpen={focusTitle}
                onResolve={(thread, resolved) =>
                  run(resolved ? "resolved" : "reopened", resolveComment(artifactId, thread.id, resolved), "")
                }
                onReply={(thread, body) =>
                  run("sent", createComment(artifactId, { body, parentId: thread.id }), "Reply sent")
                }
                onDelete={(thread, reply?: ThreadReply) =>
                  run("deleted", deleteComment(artifactId, reply?.id ?? thread.id), "")
                }
                draft={
                  draft === null || !canWrite
                    ? null
                    : {
                        key: String(draft.key),
                        heading: `On this ${docAnchorTargetName(state, draft.anchor)}`,
                        quotedText: docAnchorQuote(state, draft.anchor),
                        body: draftBody,
                        error: draftError,
                        onBodyChange: setDraftBody,
                        assign: { person: draftAssignee, onChange: setDraftAssignee },
                        onQuote: () => revealMark("draft", draft.anchor.nodeId, "center"),
                        extra: regionTools,
                      }
                }
                autoFocusDraft
                onSubmitDraft={submitDraft}
                onCancelDraft={() => {
                  clearDraft();
                  panelRef.current?.focusTitle();
                }}
                emptyAction={
                  canWrite ? (
                    <>
                      <p className="m-0">Select text or a block in the doc, then add a comment.</p>
                      <Button
                        ref={emptyButtonRef}
                        size="sm"
                        className="@max-[681px]:h-11"
                        aria-describedby={panelHint === undefined ? undefined : emptyHintId}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => startDraft("comment-panel")}
                      >
                        Comment on selection
                      </Button>
                      {panelHint === undefined ? null : (
                        <HintPopover hint={panelHint} anchorRef={emptyButtonRef} contentId={emptyHintId} />
                      )}
                    </>
                  ) : undefined
                }
              />
              {regionPickerOpen && draft !== null ? (
                <div className="pointer-events-auto">
                  <DocImageRegionPicker
                    imageSrc={
                      regionAsset === null || regionAsset.sha256 === ""
                        ? null
                        : `/artifact/${encodeURIComponent(artifactId)}/asset/${regionAsset.sha256}`
                    }
                    initialRegion={region}
                    onPick={pickImageRegion}
                    onCancel={() => setRegionPickerOpen(false)}
                  />
                </div>
              ) : null}
            </div>,
            panelHost,
          )
        : null}
    </>
  );
});
