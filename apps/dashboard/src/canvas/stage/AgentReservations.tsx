import { useEffect, useState, type CSSProperties } from "react";

import type { GenerationPhase } from "../../lib/generation-presence.ts";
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

const reservationLabelOf = (reservation: CanvasReservation): string => {
  if (reservation.announcement === "edit-frame") return "Agent editing a screen";
  if (reservation.announcement === "move-frame") return "Agent moving a screen";
  return "Agent adding a screen";
};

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
        const announcement = reservation.announcement;
        return (
          <div
            key={reservation.id}
            className={`canvas-reservation${announcement === undefined ? "" : " canvas-reservation-announcement"}`}
            data-reservation-id={reservation.id}
            data-active={active ? "true" : "false"}
            data-announcement={announcement}
            data-agent-blink={announcement === undefined ? undefined : "true"}
            role="group"
            aria-label={reservationLabelOf(reservation)}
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
          />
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
      data-agent-cursor="true"
      data-gliding={at.gliding ? "true" : "false"}
      role="status"
      aria-live="polite"
      aria-label="Agent"
      style={{ left: target.x - origin.x + target.w / 2, top: target.y - origin.y + target.h / 2 }}
    >
      <span
        className="canvas-agent-cursor-mark"
        aria-hidden="true"
        style={{ transform: `scale(${scale > 0 ? 1 / scale : 1})` }}
      >
        <svg viewBox="0 0 16 18" width="16" height="18">
          <path d="M1.5 1.5 14 8.2 8.2 9.9 5.4 15.6Z" />
        </svg>
        <span className="canvas-agent-cursor-label">Agent</span>
      </span>
    </span>
  );
}
