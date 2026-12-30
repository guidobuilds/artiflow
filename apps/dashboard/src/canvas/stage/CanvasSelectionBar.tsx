import type { RefObject } from "react";

import type { ControlState } from "@artiflow/domain/artifact-controls";

import type { CanvasControls } from "../canvas-access.ts";
import type { CanvasTool } from "../canvas-tools.ts";
import type { SurfaceArea } from "../canvas-zoom.ts";
import type { ArtboardCommands } from "../hooks/useArtboardCommands.ts";
import type { PropertiesTarget } from "../properties-target.ts";
import { selectionBarOf } from "../selection-actions.ts";
import { ElementBar } from "./ElementBar.tsx";
import { SelectionBar, type SelectionBarHandlers } from "./SelectionBar.tsx";

export function CanvasSelectionBar({
  target,
  propertiesControl,
  propertiesVisible,
  tool,
  canEdit,
  arrange,
  writeReason,
  busy,
  canInsert,
  hasText,
  hasParent,
  textEditing,
  artboardCommands,
  stage,
  selection,
  header,
  hidden,
  controls,
  handlers,
}: {
  readonly target: PropertiesTarget;
  readonly propertiesControl: ControlState;
  readonly propertiesVisible: boolean;
  readonly tool: CanvasTool;
  readonly canEdit: boolean;
  readonly arrange: ControlState;
  readonly writeReason: string | null;
  readonly busy: boolean;
  readonly canInsert: boolean;
  readonly hasText: boolean;
  readonly hasParent: boolean;
  readonly textEditing: boolean;
  readonly artboardCommands: ArtboardCommands | null;
  readonly stage: RefObject<HTMLElement | null>;
  readonly selection: SurfaceArea | null;
  readonly header: number;
  readonly hidden: boolean;
  readonly controls: CanvasControls;
  readonly handlers: SelectionBarHandlers;
}) {
  if (target.kind === "element") {
    return (
      <ElementBar
        controls={controls}
        target={target}
        propertiesControl={propertiesControl}
        propertiesVisible={propertiesVisible}
        tool={tool}
        selection={selection}
        header={header}
        hidden={hidden}
        stage={stage}
        busy={busy}
        writeReason={writeReason}
        canSelectParent={hasParent}
        canEditText={hasText}
        canInsert={canInsert}
        textEditing={textEditing}
        onSelectParent={handlers.onSelectParent}
        onEditText={handlers.onEditText}
        onInsert={handlers.onInsert}
        onStructure={handlers.onStructure}
        onToggleProperties={handlers.onToggleProperties}
        onFocusStage={handlers.onFocusStage}
      />
    );
  }
  const model = selectionBarOf({
    target,
    propertiesControl,
    propertiesVisible,
    tool,
    canEdit,
    arrange,
    writeReason,
    busy,
    canInsert,
    hasText,
    hasParent,
    textEditing,
    artboard: artboardCommands,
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
      commands={artboardCommands}
      handlers={handlers}
    />
  );
}
