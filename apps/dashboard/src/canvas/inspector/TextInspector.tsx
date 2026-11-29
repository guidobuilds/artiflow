import type { TextNode } from "@artiflow/domain/scene";

import { Button } from "@/components/ui/button.tsx";
import { Icon } from "@/components/ui/icon.tsx";

import { InspectorPanel } from "./InspectorPanel.tsx";

export function TextInspector({
  node,
  disabled,
  onChange,
  onEndEdit,
  onRemove,
  onClose,
}: {
  node: TextNode;
  disabled: boolean;
  onChange: (patch: { text?: string; style?: { fontSize?: number; fontWeight?: number; color?: string } }) => void;
  onEndEdit: () => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  return (
    <InspectorPanel label="Text properties" title="Text" onClose={onClose} onBlurOutside={onEndEdit}>
      <label className="canvas-field">
        <span>Content</span>
        <textarea
          aria-label="Text content"
          rows={3}
          disabled={disabled}
          value={node.text}
          onChange={(event) => onChange({ text: event.target.value })}
        />
      </label>
      <label className="canvas-field">
        <span>Font size</span>
        <input
          type="number"
          aria-label="Font size"
          min={4}
          max={400}
          step={1}
          disabled={disabled}
          value={node.style?.fontSize ?? 16}
          onChange={(event) => onChange({ style: { fontSize: Number(event.target.value) } })}
        />
      </label>
      <label className="canvas-field">
        <span>Font weight</span>
        <input
          type="number"
          aria-label="Font weight"
          min={100}
          max={900}
          step={100}
          disabled={disabled}
          value={node.style?.fontWeight ?? 400}
          onChange={(event) => onChange({ style: { fontWeight: Number(event.target.value) } })}
        />
      </label>
      <label className="canvas-field">
        <span>Colour</span>
        <input
          type="color"
          aria-label="Text colour"
          disabled={disabled}
          value={node.style?.color ?? "#111111"}
          onChange={(event) => onChange({ style: { color: event.target.value } })}
        />
      </label>
      <Button variant="danger-ghost" size="sm" disabled={disabled} onClick={onRemove}>
        <Icon name="trash" className="size-3.5" />
        Delete text
      </Button>
    </InspectorPanel>
  );
}
