import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";

import {
  encodeInteriorAppearanceCommand,
  type InteriorAppearance,
  type InteriorStylePatch,
} from "@artiflow/domain/interior-appearance";
import { encodeInteriorCommand } from "@artiflow/domain/interior-protocol";
import { encodeInteriorInsertCommand } from "@artiflow/domain/interior-insert";
import type { SceneFrame } from "@artiflow/domain/scene";
import { sceneViewHref } from "@artiflow/domain/scene-link";

import { dismissTopLayer } from "@/components/ui/dismiss-stack.ts";

import {
  ARTBOARD_PREVIEW_LOADING,
  artboardPreviewKeyOf,
  loadArtboardPreview,
  type ArtboardPreviewState,
} from "./artboard-preview.ts";
import {
  interiorBridgeReplyOf,
  interiorDocumentOf,
  interiorPanelTargetOf,
  type InteriorBridgeChannel,
  type InteriorBridgeReply,
  type InteriorQuickAction,
} from "./interior-selection.ts";
import {
  INTERIOR_APPEARANCE_NO_ELEMENT,
  interiorAppearancePanelMarkup,
  interiorAppearanceSectionOf,
} from "./interior-appearance-panel.ts";

export function ArtboardCard({
  designId,
  frame,
  seq,
  interactive,
  textEditing,
  interiorChannel,
  onInteriorReply,
  onInteractionToggle,
}: {
  designId: string;
  frame: SceneFrame;
  seq: number;
  interactive: boolean;
  textEditing: boolean;
  interiorChannel?: RefObject<InteriorBridgeChannel | null>;
  onInteriorReply?: (reply: InteriorBridgeReply) => void;
  onInteractionToggle: () => void;
}) {
  const key = artboardPreviewKeyOf(designId, frame, seq);
  const [preview, setPreview] = useState<ArtboardPreviewState>(ARTBOARD_PREVIEW_LOADING);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const replyRef = useRef<((reply: InteriorBridgeReply) => void) | undefined>(onInteriorReply);
  useEffect(() => {
    replyRef.current = onInteriorReply;
  }, [onInteriorReply]);
  useEffect(() => {
    if (key === null) return;
    let cancelled = false;
    void loadArtboardPreview(designId, frame.id).then((next) => {
      if (!cancelled) setPreview(next);
    });
    return () => {
      cancelled = true;
    };
  }, [key, designId, frame.id]);
  const source = preview.status === "ready" ? preview.preview.html : "";
  const session = useMemo(() => ({ html: source, nonce: crypto.randomUUID() }), [source]);
  const srcDoc = useMemo(() => interiorDocumentOf(session.html, session.nonce), [session]);
  useEffect(() => {
    const channel = interiorChannel;
    if (channel === undefined) return;
    if (source === "") {
      channel.current = null;
      return;
    }
    const nonce = session.nonce;
    const post = (command: Parameters<typeof encodeInteriorCommand>[0]) => {
      frameRef.current?.contentWindow?.postMessage(encodeInteriorCommand(command, nonce), "*");
    };
    const onMessage = (event: MessageEvent) => {
      const reply = interiorBridgeReplyOf(event.data, {
        nonce,
        source: event.source,
        frame: frameRef.current?.contentWindow ?? null,
      });
      if (reply === null || reply.kind === "ready") return;
      if (reply.kind === "escape") {
        dismissTopLayer();
        return;
      }
      replyRef.current?.(reply);
    };
    const handler: InteriorBridgeChannel = {
      hitTest: (requestId, point) => {
        post({ type: "artboard:hit-test", requestId, x: point.x, y: point.y });
      },
      snapshot: (requestId) => {
        post({ type: "artboard:snapshot", requestId });
      },
      patch: (requestId, request) => {
        post({
          type: "artboard:patch",
          requestId,
          nodeId: request.nodeId,
          digest: request.digest,
          ops: request.ops,
        });
      },
      patchAppearance: (requestId: string, id: string, style: InteriorStylePatch) => {
        const message = encodeInteriorAppearanceCommand({ type: "artboard:patch", requestId, id, style }, nonce);
        frameRef.current?.contentWindow?.postMessage(message, "*");
      },
      move: (requestId, request) => {
        post({
          type: "artboard:move",
          requestId,
          nodeId: request.nodeId,
          parentId: request.parentId,
          index: request.index,
        });
      },
      editText: (requestId, command) => {
        post(
          command.on
            ? { type: "artboard:edit-text:start", requestId, id: command.id }
            : { type: "artboard:edit-text:stop", requestId },
        );
      },
      format: (requestId, format) => {
        post({ type: "artboard:format", requestId, format });
      },
      insert: (requestId, request) => {
        frameRef.current?.contentWindow?.postMessage(
          encodeInteriorInsertCommand(
            {
              type: "artboard:insert",
              requestId,
              kind: request.kind,
              anchorNodeId: request.anchorNodeId,
              position: request.position,
            },
            nonce,
          ),
          "*",
        );
      },
      focus: () => {
        frameRef.current?.focus();
      },
    };
    channel.current = handler;
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
      if (channel.current === handler) channel.current = null;
    };
  }, [interiorChannel, session, source]);
  if (frame.source === undefined) return null;
  const viewerPath = `/artifact/${encodeURIComponent(designId)}`;
  const live = interactive && preview.status === "ready";
  return (
    <div
      className="canvas-artboard"
      aria-label={`Live artboard ${frame.name}`}
      data-artboard-preview={preview.status}
      data-interactive={live ? "true" : "false"}
      data-text-editing={textEditing ? "true" : "false"}
      onPointerDown={(event) => {
        if (live) event.stopPropagation();
      }}
    >
      {preview.status === "ready" ? (
        <iframe
          ref={frameRef}
          className="canvas-artboard-preview"
          title={`Artboard ${frame.name}`}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          loading="lazy"
          tabIndex={live ? 0 : -1}
          style={{ width: frame.w, height: frame.h }}
          srcDoc={srcDoc}
        />
      ) : (
        <p className="canvas-artboard-status" role="status">
          {preview.status === "loading"
            ? "Rendering this artboard…"
            : "This artboard could not be rendered here; open it with Focus or Play."}
        </p>
      )}
      <div className="canvas-artboard-links" onPointerDown={(event) => event.stopPropagation()}>
        <button
          type="button"
          className="canvas-artboard-link canvas-artboard-interact"
          aria-pressed={live}
          disabled={preview.status !== "ready"}
          title={
            live
              ? "Back to editing: the artboard stops receiving clicks and keys."
              : "Interact: clicks and keys reach the artboard HTML instead of the canvas."
          }
          onClick={onInteractionToggle}
        >
          {live ? "Back to editing" : "Interact"}
        </button>
        <a
          className="canvas-artboard-link"
          href={sceneViewHref(viewerPath, { view: "focus", frameId: frame.id, width: 390, page: null })}
        >
          Focus
        </a>
        <a
          className="canvas-artboard-link"
          href={sceneViewHref(viewerPath, { view: "play", frameId: frame.id, width: 390, page: null })}
        >
          Play
        </a>
      </div>
    </div>
  );
}

export function ArtboardElementInspector({
  disabled,
  interiorAction,
  interiorNode,
  interiorAppearance,
  onInteriorAppearance,
  children,
}: {
  disabled: boolean;
  interiorAction: InteriorQuickAction | null;
  interiorNode: { readonly id: string; readonly tag: string } | null;
  interiorAppearance: InteriorAppearance | null;
  onInteriorAppearance: (next: InteriorAppearance) => void;
  children?: ReactNode;
}) {
  const interiorPanel = useRef<HTMLDivElement | null>(null);
  const interiorTarget = interiorPanelTargetOf(interiorAction);
  const interiorSection = interiorAppearanceSectionOf(interiorTarget?.action ?? null);
  useEffect(() => {
    if (interiorAction === null) return;
    const node = interiorPanel.current;
    if (node === null) return;
    if (typeof node.scrollIntoView === "function") node.scrollIntoView({ block: "nearest" });
    node.focus({ preventScroll: true });
  }, [interiorAction]);
  if (interiorSection === null && !children) return null;
  return (
    <aside aria-label="Element inspector" className="canvas-inspector">
      {interiorTarget === null || interiorSection === null ? null : (
        <div
          key={interiorTarget.action}
          ref={interiorPanel}
          className="canvas-interior-panel"
          data-interior-section={interiorTarget.section}
          data-interior-action={interiorTarget.action}
          role="group"
          tabIndex={-1}
          aria-label={`${interiorTarget.label} for the selected element`}
        >
          <p className="canvas-interior-panel-title">{interiorTarget.label}</p>
          {interiorAppearance === null || interiorNode === null ? (
            <p className="canvas-interior-panel-note">{INTERIOR_APPEARANCE_NO_ELEMENT}</p>
          ) : (
            interiorAppearancePanelMarkup({
              appearance: interiorAppearance,
              node: interiorNode,
              focus: interiorSection,
              disabled,
              onChange: onInteriorAppearance,
            })
          )}
        </div>
      )}
      {children}
    </aside>
  );
}
