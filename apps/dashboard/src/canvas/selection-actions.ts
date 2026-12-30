import type { ControlState } from "@artiflow/domain/artifact-controls";

import type { CanvasTool } from "./canvas-tools.ts";
import type { ArtboardCommands } from "./hooks/useArtboardCommands.ts";
import type { PropertiesTarget } from "./properties-target.ts";

export type SelectionBarKind = "element" | "artboard" | "items";

export type SelectionActionId =
  | "edit-text"
  | "insert"
  | "duplicate"
  | "select-parent"
  | "delete"
  | "properties"
  | "lock"
  | "move-page"
  | "copy-link"
  | "download"
  | "front"
  | "back";

export type SelectionAction = {
  readonly id: SelectionActionId;
  readonly control: ControlState;
  readonly pressed?: boolean;
  readonly group: number;
};

export type SelectionBarModel = {
  readonly kind: SelectionBarKind;
  readonly key: string;
  readonly name: string;
  readonly count: number | null;
  readonly actions: readonly SelectionAction[];
};

export type SelectionBarInput = {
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
  readonly artboard: ArtboardCommands | null;
};

type ElementTarget = Extract<PropertiesTarget, { kind: "element" }>;
type ArtboardTarget = Extract<PropertiesTarget, { kind: "artboard" }>;
type ItemsTarget = Extract<PropertiesTarget, { kind: "selection" | "text" | "path" }>;

const ENABLED: ControlState = { kind: "enabled" };
const blocked = (reason: string): ControlState => ({ kind: "blocked", reason });

const propertiesAction = (visible: boolean, group: number): SelectionAction => ({
  id: "properties",
  control: ENABLED,
  pressed: visible,
  group,
});

const elementBarOf = (input: SelectionBarInput, target: ElementTarget): SelectionBarModel => {
  const editControl =
    input.writeReason !== null ? blocked(input.writeReason) : input.busy ? blocked("Working…") : ENABLED;
  const actions: SelectionAction[] = [];
  if (input.hasText) actions.push({ id: "edit-text", control: editControl, group: 0 });
  if (input.canInsert) actions.push({ id: "insert", control: editControl, group: 0 });
  actions.push({ id: "duplicate", control: editControl, group: 0 });
  if (input.hasParent) actions.push({ id: "select-parent", control: ENABLED, group: 0 });
  actions.push({ id: "delete", control: editControl, group: 1 });
  actions.push(propertiesAction(input.propertiesVisible, 2));
  return { kind: "element", key: target.key, name: target.name, count: null, actions };
};

const artboardBarOf = (input: SelectionBarInput, target: ArtboardTarget): SelectionBarModel | null => {
  const commands = input.artboard !== null && input.artboard.frameId === target.frame.id ? input.artboard : null;
  if (commands === null) return null;
  const actions: SelectionAction[] = [];
  if (commands.lock.control.kind !== "absent") {
    actions.push({ id: "lock", control: commands.lock.control, pressed: commands.lock.pressed, group: 0 });
  }
  if (commands.move.control.kind !== "absent" && commands.move.pages.length >= 2) {
    actions.push({ id: "move-page", control: commands.move.control, group: 0 });
  }
  if (commands.copyLink.control.kind !== "absent") {
    actions.push({ id: "copy-link", control: commands.copyLink.control, group: 0 });
  }
  if (commands.download.control.kind !== "absent") {
    actions.push({ id: "download", control: commands.download.control, group: 0 });
  }
  actions.push(propertiesAction(input.propertiesVisible, 1));
  return { kind: "artboard", key: target.key, name: target.name, count: null, actions };
};

const itemsBarOf = (input: SelectionBarInput, target: ItemsTarget): SelectionBarModel => {
  const actions: SelectionAction[] = [
    { id: "front", control: input.arrange, group: 0 },
    { id: "back", control: input.arrange, group: 0 },
    { id: "delete", control: input.arrange, group: 1 },
    propertiesAction(input.propertiesVisible, 2),
  ];
  const count = target.kind === "selection" && target.count >= 2 ? target.count : null;
  return { kind: "items", key: target.key, name: target.name, count, actions };
};

export function selectionBarOf(input: SelectionBarInput): SelectionBarModel | null {
  const { target } = input;
  if (target.kind === "none") return null;
  if (input.tool !== "select") return null;
  if (input.propertiesControl.kind !== "enabled") return null;
  if (input.textEditing) return null;
  if (target.kind === "element") return input.canEdit ? elementBarOf(input, target) : null;
  if (target.kind === "artboard") return artboardBarOf(input, target);
  return input.arrange.kind === "absent" ? null : itemsBarOf(input, target);
}
