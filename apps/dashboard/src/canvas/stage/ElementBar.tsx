import type { RefObject } from "react";

import type { ControlState } from "@artiflow/domain/artifact-controls";
import type { InteriorInsertKind, InteriorStructureOp } from "@artiflow/domain/interior-insert";

import type { CanvasControls } from "../canvas-access.ts";
import type { SurfaceArea } from "../canvas-zoom.ts";
import type { PropertiesTarget } from "../properties-target.ts";
import { selectionBarOf } from "../selection-actions.ts";
import { SelectionBar } from "./SelectionBar.tsx";

const ENABLED: ControlState = { kind: "enabled" };
const noop = (): void => {};

export function ElementBar({
  controls,
  target,
  propertiesControl,
  propertiesVisible,
  tool,
  selection,
  header = 0,
  hidden = false,
  stage,
  busy,
  writeReason,
  canSelectParent,
  canEditText,
  canInsert,
  textEditing = false,
  onSelectParent,
  onEditText,
  onInsert,
  onStructure,
  onToggleProperties,
  onFocusStage,
}: {
  controls: CanvasControls;
  target: PropertiesTarget;
  propertiesControl: ControlState;
  propertiesVisible: boolean;
  tool: "select" | "hand" | "artboard" | "note" | "pencil";
  selection: SurfaceArea | null;
  header?: number;
  hidden?: boolean;
  stage: RefObject<HTMLElement | null>;
  busy: boolean;
  writeReason: string | null;
  canSelectParent: boolean;
  canEditText: boolean;
  canInsert: boolean;
  textEditing?: boolean;
  onSelectParent: () => void;
  onEditText: () => void;
  onInsert: (kind: InteriorInsertKind) => void;
  onStructure: (op: InteriorStructureOp) => void;
  onToggleProperties: () => void;
  onFocusStage: () => void;
}) {
  const model = selectionBarOf({
    target,
    propertiesControl,
    propertiesVisible,
    tool,
    canEdit: controls.elementBar,
    arrange: ENABLED,
    writeReason,
    busy,
    canInsert,
    hasText: canEditText,
    hasParent: canSelectParent,
    textEditing,
    artboard: null,
  });
  if (model === null) return null;
  return (
    <SelectionBar
      model={model}
      stage={stage}
      selection={selection}
      header={header}
      hidden={hidden}
      busy={busy}
      commands={null}
      handlers={{
        onEditText,
        onInsert,
        onStructure,
        onSelectParent,
        onToggleProperties,
        onBringToFront: noop,
        onSendToBack: noop,
        onDelete: () => onStructure("remove"),
        onFocusStage,
      }}
    />
  );
}
