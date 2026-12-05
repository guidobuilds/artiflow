import type { PathNode } from "@artiflow/domain/scene";

import { Button } from "@/components/ui/button.tsx";
import { Icon } from "@/components/ui/icon.tsx";

import type { InteriorAppearanceField } from "../interior-appearance-panel.ts";
import { STROKE_MAX_WIDTH, STROKE_MIN_WIDTH, STROKE_WIDTH } from "../pencil.ts";
import { ColorField } from "./ColorField.tsx";
import { InspectorPanel } from "./InspectorPanel.tsx";

const colourField = (value: string): InteriorAppearanceField => ({
  name: "stroke",
  label: "Stroke colour",
  short: "Stroke",
  kind: "color",
  value,
});

export function PathInspector({
  node,
  disabled,
  onChange,
  onRemove,
  onClose,
}: {
  node: PathNode;
  disabled: boolean;
  onChange: (patch: { stroke?: string; strokeWidth?: number }) => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  const stroke = node.stroke ?? "#111111";
  return (
    <InspectorPanel
      label="Stroke properties"
      title="Stroke"
      detail={node.strokeWidth === undefined ? undefined : `${node.strokeWidth}px`}
      onClose={onClose}
    >
      <label className="canvas-field">
        <span>Colour</span>
        <ColorField
          field={colourField(stroke)}
          value={stroke}
          disabled={disabled}
          onChange={(next) => onChange({ stroke: next })}
        />
      </label>
      <label className="canvas-field">
        <span>Width</span>
        <input
          type="number"
          aria-label="Stroke width"
          min={STROKE_MIN_WIDTH}
          max={STROKE_MAX_WIDTH}
          step={1}
          disabled={disabled}
          value={node.strokeWidth ?? STROKE_WIDTH}
          onChange={(event) => onChange({ strokeWidth: Number(event.target.value) })}
        />
      </label>
      <Button variant="danger-ghost" size="sm" disabled={disabled} onClick={onRemove}>
        <Icon name="trash" className="size-3.5" />
        Delete stroke
      </Button>
    </InspectorPanel>
  );
}
