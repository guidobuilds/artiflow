import { useEffect, useState } from "react";

import type { GenerationPhase } from "../../generation-presence.ts";
import type { CanvasReservation } from "../canvas-live.ts";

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
const NOTE_MIN_WIDTH = 200;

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
  const { withdraw } = agent;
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
            style={{
              left: reservation.x - origin.x,
              top: reservation.y - origin.y,
              width: reservation.w,
              height: reservation.h,
              borderWidth: unit,
            }}
            onPointerDown={(event) => {
              if (creating && event.button === 0) event.stopPropagation();
            }}
            onDoubleClick={(event) => event.stopPropagation()}
          >
            <div className="canvas-reservation-copy" style={{ transform: `scale(${unit})`, width: shownWidth }}>
              <span className="canvas-reservation-name">{reservation.label}</span>
              {shownWidth < NOTE_MIN_WIDTH ? null : (
                <span className="canvas-reservation-note">
                  {active ? "Being designed now" : "Reserved for the Agent"}
                </span>
              )}
            </div>
            {withdraw === null ? null : (
              <button
                type="button"
                className="canvas-reservation-remove"
                aria-label={`Remove reserved screen ${reservation.label}`}
                title="Remove reserved screen"
                style={{ transform: `scale(${unit})` }}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation();
                  withdraw(reservation.id);
                }}
              >
                <svg viewBox="0 0 13 13" width="13" height="13" aria-hidden="true">
                  <path d="M3 3l7 7M10 3l-7 7" />
                </svg>
              </button>
            )}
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
