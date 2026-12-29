import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent as ReactFocusEvent,
  type ReactNode,
  type RefObject,
} from "react";

import { ArtifactFloatingPanel } from "@/components/chrome/artifact-panel.tsx";

import {
  PROPERTIES_EMPTY_HINT,
  PROPERTIES_EMPTY_TITLE,
  PROPERTIES_LABEL,
  PROPERTIES_PANEL_ID,
  PROPERTIES_READING,
  propertiesAnnouncementOf,
  type PropertiesTarget,
} from "../properties-target.ts";

const ANNOUNCE_DELAY_MS = 250;

function Reading() {
  return (
    <div className="py-4">
      <p className="m-0 text-[13px] text-fg-muted">{PROPERTIES_READING}</p>
      <div aria-hidden="true" className="mt-4 grid gap-3">
        {["w-full", "w-3/4", "w-full", "w-1/2"].map((width, index) => (
          <span key={index} className={`block h-7 rounded-[8px] bg-surface ${width}`} />
        ))}
      </div>
    </div>
  );
}

function Empty() {
  return (
    <div className="py-4 text-[13px]">
      <p className="m-0 font-semibold text-fg">{PROPERTIES_EMPTY_TITLE}</p>
      <p className="mt-1 mb-0 text-fg-muted">{PROPERTIES_EMPTY_HINT}</p>
    </div>
  );
}

function useAnnouncement(target: PropertiesTarget): string {
  const [text, setText] = useState("");
  const announced = useRef(target.key);
  const name = propertiesAnnouncementOf(target);
  useEffect(() => {
    if (announced.current === target.key) return;
    setText("");
    const timer = setTimeout(() => {
      announced.current = target.key;
      setText(name);
    }, ANNOUNCE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [name, target.key]);
  return text;
}

export function PropertiesPanel({
  target,
  detail,
  readError,
  reason,
  panelRef,
  onClose,
  onLeave,
  children,
}: {
  target: PropertiesTarget;
  detail?: string;
  readError: string;
  reason: string | null;
  panelRef: RefObject<HTMLElement | null>;
  onClose: () => void;
  onLeave: () => void;
  children: ReactNode;
}) {
  const body = useRef<HTMLDivElement | null>(null);
  const place = useRef({ kind: target.kind, top: 0 });
  const reading = target.kind === "element" && target.state === "reading";
  const missing = target.kind === "element" && target.state === "missing";
  const announcement = useAnnouncement(target);
  useLayoutEffect(() => {
    if (reading || body.current === null) return;
    if (place.current.kind !== target.kind) place.current = { kind: target.kind, top: 0 };
    body.current.scrollTop = place.current.top;
  }, [reading, target.key, target.kind]);
  return (
    <ArtifactFloatingPanel
      id={PROPERTIES_PANEL_ID}
      label={PROPERTIES_LABEL}
      title={target.name}
      detail={reading || missing ? undefined : detail}
      busy={reading}
      panelRef={panelRef}
      bodyRef={body}
      onClose={onClose}
      onBlur={(event: ReactFocusEvent<HTMLElement>) => {
        const next = event.relatedTarget;
        if (next instanceof Node && event.currentTarget.contains(next)) return;
        onLeave();
      }}
      onBodyScroll={(event) => {
        if (!reading && place.current.kind === target.kind) place.current.top = event.currentTarget.scrollTop;
      }}
    >
      <p role="status" className="sr-only">
        {announcement}
      </p>
      <div key={target.key} className="flex flex-col pb-2">
        {target.kind === "none" ? (
          <Empty />
        ) : reading ? (
          <Reading />
        ) : missing ? (
          <p role="alert" className="my-4 text-[13px] text-danger-text">
            {readError}
          </p>
        ) : (
          children
        )}
        {reason === null || target.kind === "none" ? null : (
          <p className="mt-[18px] mb-0 border-t border-line pt-3 text-[12px] text-fg-muted">{reason}</p>
        )}
      </div>
    </ArtifactFloatingPanel>
  );
}
