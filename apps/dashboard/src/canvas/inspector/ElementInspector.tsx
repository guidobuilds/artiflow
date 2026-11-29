import { useEffect, useRef, type ReactNode } from "react";

import type { InteriorAppearance } from "@artiflow/domain/interior-appearance";

import { InspectorPanel } from "./InspectorPanel.tsx";
import { ColorField } from "./ColorField.tsx";
import { interiorPanelTargetOf, type InteriorQuickAction } from "../interior-selection.ts";
import { interiorAppearancePanelMarkup, interiorAppearanceSectionOf } from "../interior-appearance-panel.ts";

export function ElementInspector({
  node,
  disabled,
  interiorAction,
  interiorAppearance,
  onInteriorAppearance,
  onClose,
  children,
}: {
  node: { readonly id: string; readonly tag: string; readonly text?: string };
  disabled: boolean;
  interiorAction: InteriorQuickAction | null;
  interiorAppearance: InteriorAppearance | null;
  onInteriorAppearance: (next: InteriorAppearance) => void;
  onClose: () => void;
  children?: ReactNode;
}) {
  const body = useRef<HTMLDivElement | null>(null);
  const interiorTarget = interiorPanelTargetOf(interiorAction);
  const interiorSection = interiorAppearanceSectionOf(interiorTarget?.action ?? null);
  useEffect(() => {
    if (interiorAction === null) return;
    const root = body.current;
    if (root === null) return;
    const selector =
      interiorSection === null
        ? '[data-interior-inspector="properties"]'
        : `[data-appearance-section="${interiorSection}"]`;
    const node = root.querySelector<HTMLElement>(selector) ?? root;
    if (typeof node.scrollIntoView === "function") node.scrollIntoView({ block: "nearest" });
    node.focus({ preventScroll: true });
  }, [interiorAction, interiorSection]);
  const text = node.text?.trim() ?? "";
  return (
    <InspectorPanel
      label="Element inspector"
      title={`<${node.tag}>`}
      detail={text === "" ? undefined : text.slice(0, 48)}
      onClose={onClose}
    >
      <div ref={body} className="flex flex-col gap-4" data-interior-action={interiorTarget?.action ?? ""}>
        {interiorAppearance === null
          ? null
          : interiorAppearancePanelMarkup({
              appearance: interiorAppearance,
              node,
              focus: interiorSection,
              disabled,
              onChange: onInteriorAppearance,
              renderColor: (input) => <ColorField {...input} />,
            })}
        {children}
      </div>
    </InspectorPanel>
  );
}
