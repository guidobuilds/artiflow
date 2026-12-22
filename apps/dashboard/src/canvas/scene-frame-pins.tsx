import { frameHtmlOf, type SceneFrame } from "@artiflow/domain/scene";

import { useScenePins } from "./scene-comments.tsx";
import { sceneFrameDraftAt } from "./scene-pin-drafts.ts";

export function FrameScenePins({ frame }: { frame: SceneFrame }) {
  const pins = useScenePins();
  if (pins === null) return null;
  const artboard = frameHtmlOf(frame) !== null;
  const nodePins = pins.pins.filter((pin) => pin.frameId === frame.id);
  const artboardPins = pins.artboardPins[frame.id] ?? [];
  const draftHere = pins.draft?.frameId === frame.id ? pins.draft : null;
  const pick = (event: React.MouseEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (!(rect.width > 0) || !(rect.height > 0)) return;
    const point = {
      x: (event.clientX - rect.left) * (frame.w / rect.width),
      y: (event.clientY - rect.top) * (frame.h / rect.height),
    };
    const draft = sceneFrameDraftAt({ pins, frame, point });
    if (draft === null) return;
    pins.beginDraft(draft);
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
