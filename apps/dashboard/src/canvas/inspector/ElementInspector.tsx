import type { ReactNode } from "react";

import type { InteriorAppearance } from "@artiflow/domain/interior-appearance";

import { InspectorPanel } from "./InspectorPanel.tsx";
import { ColorField } from "./ColorField.tsx";
import { interiorAppearancePanelMarkup } from "../interior-appearance-markup.ts";

export function ElementInspector({
  node,
  disabled,
  interiorAppearance,
  onInteriorAppearance,
  onClose,
  children,
}: {
  node: { readonly id: string; readonly tag: string; readonly text?: string };
  disabled: boolean;
  interiorAppearance: InteriorAppearance | null;
  onInteriorAppearance: (next: InteriorAppearance) => void;
  onClose: () => void;
  children?: ReactNode;
}) {
  const text = node.text?.trim() ?? "";
  return (
    <InspectorPanel
      label="Element inspector"
      title={`<${node.tag}>`}
      detail={text === "" ? undefined : text.slice(0, 48)}
      onClose={onClose}
    >
      <div className="flex flex-col gap-4">
        {interiorAppearance === null
          ? null
          : interiorAppearancePanelMarkup({
              appearance: interiorAppearance,
              node,
              focus: null,
              disabled,
              onChange: onInteriorAppearance,
              renderColor: (input) => <ColorField {...input} />,
            })}
        {children}
      </div>
    </InspectorPanel>
  );
}
