import { useEffect, useState, type CSSProperties } from "react";

import type { GenerationPhase } from "../../generation-presence.ts";
import type { CanvasReservation } from "../canvas-live.ts";
import { Toolbar, ToolbarButton } from "@/components/ui/toolbar.tsx";
import { CANVAS_NOT_READY_REASON } from "../canvas-access.ts";

export type CanvasAgentView = {
  readonly reservations: readonly CanvasReservation[];
  readonly phase: GenerationPhase;
  readonly targetId: string | null;
  readonly following: boolean;
  readonly moving: boolean;
  readonly resume: () => void;
  readonly withdraw: ((reservationId: string) => void) | null;
  readonly notice: string | null;
};

type StageOrigin = { readonly x: number; readonly y: number };

const GLIDE_MS = 420;

export function AgentReservations({
  agent,
  origin,
  scale,
  creating,
}: {
  agent: CanvasAgentView;
  origin: StageOrigin;
  scale: number;
  creating: boolean;
}) {
  const unit = scale > 0 ? 1 / scale : 1;
  return (
    <>
      {agent.reservations.map((reservation) => {
        const active = reservation.id === agent.targetId;
        const shownWidth = reservation.w * scale;
        return (
          <div
            key={reservation.id}
            className="canvas-reservation"
            data-reservation-id={reservation.id}
            data-active={active ? "true" : "false"}
            role="group"
            aria-label={`Reserved screen: ${reservation.label}`}
            style={
              {
                left: reservation.x - origin.x,
                top: reservation.y - origin.y,
                width: reservation.w,
                height: reservation.h,
                borderWidth: unit,
                "--canvas-interior-inverse": String(unit),
              } as CSSProperties
            }
            onPointerDown={(event) => {
              if (creating && event.button === 0) event.stopPropagation();
            }}
            onDoubleClick={(event) => event.stopPropagation()}
          >
            <div
              className="canvas-artboard-header canvas-reservation-header"
              style={{ width: shownWidth }}
              onPointerDown={(event) => event.stopPropagation()}
              onDoubleClick={(event) => event.stopPropagation()}
            >
              <Toolbar label={`Reserved screen actions for ${reservation.label}`} className="canvas-artboard-actions">
                <span className="canvas-artboard-name canvas-reservation-name-text">
                  <span className="canvas-artboard-name-text">{reservation.label}</span>
                </span>
                <ToolbarButton
                  label="Interact here"
                  icon="interact"
                  iconClassName="size-4"
                  className="canvas-artboard-action"
                  size="sm"
                  disabledReason={CANVAS_NOT_READY_REASON}
                />
                <ToolbarButton
                  label="Play from here"
                  icon="play"
                  iconClassName="size-4"
                  className="canvas-artboard-action"
                  size="sm"
                  disabledReason={CANVAS_NOT_READY_REASON}
                />
              </Toolbar>
            </div>
            <div className="canvas-reservation-wait">
              <span>The agent is working here</span>
            </div>
          </div>
        );
      })}
    </>
  );
}

export function AgentCursor({ agent, origin, scale }: { agent: CanvasAgentView; origin: StageOrigin; scale: number }) {
  const target = agent.reservations.find((reservation) => reservation.id === agent.targetId) ?? null;
  const targetId = target?.id ?? null;
  const [at, setAt] = useState<{ id: string | null; gliding: boolean }>({ id: targetId, gliding: false });
  if (at.id !== targetId) setAt({ id: targetId, gliding: at.id !== null && targetId !== null });
  useEffect(() => {
    if (!at.gliding) return;
    const timer = window.setTimeout(() => setAt((current) => ({ ...current, gliding: false })), GLIDE_MS);
    return () => window.clearTimeout(timer);
  }, [at]);
  if (target === null) return null;
  return (
    <span
      className="canvas-agent-cursor"
      data-target={target.id}
      data-gliding={at.gliding ? "true" : "false"}
      aria-hidden="true"
      style={{ left: target.x - origin.x + target.w / 2, top: target.y - origin.y + target.h / 2 }}
    >
      <span className="canvas-agent-cursor-mark" style={{ transform: `scale(${scale > 0 ? 1 / scale : 1})` }}>
        <svg viewBox="0 0 16 18" width="16" height="18">
          <path d="M1.5 1.5 14 8.2 8.2 9.9 5.4 15.6Z" />
        </svg>
        <span className="canvas-agent-cursor-label">Agent</span>
      </span>
    </span>
  );
}
