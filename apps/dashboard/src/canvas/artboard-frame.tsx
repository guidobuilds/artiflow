import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";

import { encodeInteriorAppearanceCommand, type InteriorStylePatch } from "@artiflow/domain/interior-appearance";
import { encodeInteriorCommand } from "@artiflow/domain/interior-protocol";
import { encodeInteriorInsertCommand, encodeInteriorStructureCommand } from "@artiflow/domain/interior-insert";
import { frameHtmlOf, type SceneFrame } from "@artiflow/domain/scene";
import {
  artboardPinsOf,
  scenePinViewportOffset,
  type ScenePinFrameIdentity,
} from "@artiflow/domain/scene-thread-placement";

import { dismissTopLayer } from "@/components/ui/dismiss-stack.ts";

import {
  ARTBOARD_PREVIEW_LOADING,
  ARTBOARD_PREVIEW_UNAVAILABLE,
  artboardPreviewKeyOf,
  artboardPreviews,
  publishedArtboardPreviews,
  previewRetryDelayOf,
  previewScheduleOf,
  type ArtboardPreviewState,
} from "./artboard-preview.ts";
import {
  interiorBridgeReplyOf,
  interiorDocumentOf,
  type InteriorBridgeChannel,
  type InteriorBridgeReply,
} from "./interior-selection.ts";
import { artboardDraftAnchor, useScenePins } from "./scene-comments.tsx";
import {
  iframePointOf,
  SCENE_PIN_CHANNEL,
  SCENE_PIN_VERSION,
  scenePinBridgeScript,
  scenePinFrameEventOf,
  type ScenePinWire,
} from "./scene-pin-bridge.ts";

class PreviewUnavailable extends Error {}

const PREVIEW_UNAVAILABLE = new PreviewUnavailable("artboard preview unavailable");

export function ArtboardCard({
  designId,
  frame,
  systemSignature,
  interactive,
  textEditing,
  held = false,
  interiorChannel,
  onInteriorReply,
  suppressed = false,
  interiorPicking = false,
  viewportWidth,
  published = false,
  publishedRevision = null,
}: {
  designId: string;
  frame: SceneFrame;
  systemSignature: string;
  interactive: boolean;
  textEditing: boolean;
  held?: boolean;
  interiorChannel?: RefObject<InteriorBridgeChannel | null>;
  onInteriorReply?: (reply: InteriorBridgeReply) => void;
  suppressed?: boolean;
  interiorPicking?: boolean;
  viewportWidth?: number;
  published?: boolean;
  publishedRevision?: string | null;
}) {
  const pinnedRevision = published ? publishedRevision : null;
  const key = artboardPreviewKeyOf(designId, frame, systemSignature, pinnedRevision);
  const incomingKey = suppressed ? null : key;
  const [appliedKey, setAppliedKey] = useState<string | null>(incomingKey);
  const previews = published ? publishedArtboardPreviews : artboardPreviews;
  const previewQuery = useQuery({
    queryKey: ["canvas", "artboard-preview", appliedKey, designId, frame.id, pinnedRevision],
    queryFn: () => {
      if (appliedKey === null) return Promise.resolve(ARTBOARD_PREVIEW_LOADING);
      return previews.request(appliedKey, designId, frame.id, pinnedRevision).then((next) => {
        if (next.status === "unavailable") throw PREVIEW_UNAVAILABLE;
        return next;
      });
    },
    enabled: appliedKey !== null,
    placeholderData: keepPreviousData,
    retry: (failureCount) => previewRetryDelayOf(failureCount) !== null,
    retryDelay: (failureCount) => previewRetryDelayOf(failureCount) ?? 0,
  });
  const preview: ArtboardPreviewState = previewQuery.isError
    ? ARTBOARD_PREVIEW_UNAVAILABLE
    : (previewQuery.data ?? ARTBOARD_PREVIEW_LOADING);
  useEffect(() => {
    const next = previewScheduleOf(appliedKey, incomingKey, held);
    if (next.applied !== appliedKey) setAppliedKey(next.applied);
  }, [appliedKey, incomingKey, held]);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const replyRef = useRef<((reply: InteriorBridgeReply) => void) | undefined>(onInteriorReply);
  useEffect(() => {
    replyRef.current = onInteriorReply;
  }, [onInteriorReply]);
  const source = preview.status === "ready" ? preview.preview.html : "";
  const session = useMemo(() => ({ html: source, nonce: crypto.randomUUID() }), [source]);
  const srcDoc = useMemo(() => {
    const page = interiorDocumentOf(session.html, session.nonce);
    return page === "" ? "" : `${page}${scenePinBridgeScript(session.nonce)}`;
  }, [session]);
  const scenePins = useScenePins();
  const identity: ScenePinFrameIdentity | null =
    preview.status !== "ready"
      ? null
      : preview.preview.revisionId !== null
        ? { kind: "source", revisionId: preview.preview.revisionId }
        : preview.preview.htmlSha256 !== null
          ? { kind: "inline", htmlDigest: preview.preview.htmlSha256 }
          : null;
  const reportPins = useRef(scenePins?.reportArtboardPins);
  const beginDraft = useRef(scenePins?.beginDraft);
  reportPins.current = scenePins?.reportArtboardPins;
  beginDraft.current = scenePins?.beginDraft;
  const identityRef = useRef(identity);
  identityRef.current = identity;
  const sendPins = useRef<(message: object) => void>(() => {});
  const hitAt = useRef<{ x: number; y: number } | null>(null);
  const [pinHost, setPinHost] = useState(0);
  const identityKey =
    identity === null
      ? ""
      : identity.kind === "inline"
        ? `inline:${identity.htmlDigest}`
        : `source:${identity.revisionId}`;
  const threadKey =
    scenePins === null
      ? ""
      : scenePins.threads.map((thread) => `${thread.id}:${JSON.stringify(thread.anchor)}`).join("\n");
  const showResolved = scenePins?.showResolved === true;
  const selecting = scenePins?.selecting === true && scenePins.permission.create;
  const wire = useMemo((): ScenePinWire[] => {
    if (scenePins === null || identity === null) return [];
    const rows = showResolved ? scenePins.threads : scenePins.threads.filter((thread) => thread.resolvedAt === null);
    return artboardPinsOf(rows, frame.id, identity).map(({ id, number, selector, textHint, x, y }) => ({
      id,
      number,
      selector,
      textHint,
      x,
      y,
    }));
  }, [frame.id, identityKey, showResolved, threadKey]);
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
      if (reply === null) return;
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
            ? {
                type: "artboard:edit-text:start",
                requestId,
                id: command.id,
                x: command.x,
                y: command.y,
              }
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
      structure: (requestId, op, nodeId) => {
        frameRef.current?.contentWindow?.postMessage(
          encodeInteriorStructureCommand({ type: "artboard:structure", requestId, op, nodeId }, nonce),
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
  useEffect(() => {
    const target = frameRef.current?.contentWindow;
    if (target === null || target === undefined) {
      if (wire.length === 0) reportPins.current?.(frame.id, []);
      return;
    }
    const nonce = session.nonce;
    const send = (message: object) => {
      target.postMessage({ channel: SCENE_PIN_CHANNEL, version: SCENE_PIN_VERSION, nonce, ...message }, "*");
    };
    sendPins.current = send;
    send({ type: "pins", pins: wire, selecting });
    const onMessage = (event: MessageEvent) => {
      if (event.source !== target) return;
      const parsed = scenePinFrameEventOf(event.data, nonce);
      const currentIdentity = identityRef.current;
      if (parsed === null || currentIdentity === null) return;
      if (parsed.type === "placed") {
        const visible = parsed.pins.flatMap((pin) => {
          if (!pin.visible) return [];
          const known = wire.find((entry) => entry.id === pin.id);
          if (known === undefined) return [];
          const at = scenePinViewportOffset(pin, { x: parsed.scrollX, y: parsed.scrollY });
          return [{ id: pin.id, number: known.number, left: at.left, top: at.top }];
        });
        reportPins.current?.(frame.id, visible);
        return;
      }
      const at = hitAt.current;
      beginDraft.current?.({
        frameId: frame.id,
        left: at?.x ?? frame.w / 2,
        top: at?.y ?? frame.h / 2,
        label: parsed.textHint || parsed.selector || "Artboard",
        anchor: artboardDraftAnchor(frame.id, currentIdentity, parsed),
      });
    };
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
      if (sendPins.current === send) sendPins.current = () => {};
    };
  }, [frame, identityKey, pinHost, selecting, session.nonce, wire]);
  if (frameHtmlOf(frame) === null) return null;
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
          style={{ width: viewportWidth ?? frame.w, height: frame.h }}
          srcDoc={srcDoc}
          onLoad={() => setPinHost((count) => count + 1)}
        />
      ) : null}
      {selecting && !interiorPicking && preview.status === "ready" ? (
        <div
          className="scene-comment-catcher"
          role="button"
          tabIndex={0}
          aria-label={`Pick a point in ${frame.name}`}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            const iframe = frameRef.current;
            const host = event.currentTarget.getBoundingClientRect();
            if (iframe === null || !(host.width > 0) || !(host.height > 0)) return;
            hitAt.current = {
              x: (event.clientX - host.left) * (frame.w / host.width),
              y: (event.clientY - host.top) * (frame.h / host.height),
            };
            const rect = iframe.getBoundingClientRect();
            const point = iframePointOf(
              rect,
              { x: event.clientX, y: event.clientY },
              {
                w: iframe.clientWidth,
                h: iframe.clientHeight,
              },
            );
            if (point === null) return;
            sendPins.current({ type: "hit", x: point.x, y: point.y });
          }}
        />
      ) : null}
      {preview.status === "ready" ? null : (
        <p className="canvas-artboard-status" role="status">
          {preview.status === "loading"
            ? "Rendering this artboard…"
            : "This artboard could not be rendered here; open it with Focus or Play."}
        </p>
      )}
    </div>
  );
}
