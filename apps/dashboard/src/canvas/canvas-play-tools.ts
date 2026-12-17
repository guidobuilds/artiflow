import type { ArtifactControls, ControlState } from "@artiflow/domain/artifact-controls";
import type { ArtboardViewportWidth } from "@artiflow/domain/scene";

export type CanvasPlayBarIcon = "refresh" | "prev" | "right" | "phone" | "desk" | "max" | "min" | "chat";

export type CanvasPlayBarAction = {
  readonly label: string;
  readonly icon?: CanvasPlayBarIcon;
  readonly shortcut?: string;
  readonly pressed?: boolean;
  readonly className?: string;
  readonly onClick?: () => void;
  readonly "data-scene-comment-toggle"?: string;
};

export type CanvasPlayBarInput = {
  readonly controls: ArtifactControls;
  readonly width: ArtboardViewportWidth;
  readonly index: number;
  readonly total: number;
  readonly full: boolean;
  readonly picking: boolean;
  readonly composing: boolean;
  readonly onRestart: () => void;
  readonly onStep: (delta: -1 | 1) => void;
  readonly onWidth: (width: ArtboardViewportWidth) => void;
  readonly onFullToggle: () => void;
  readonly onComment: () => void;
};

export type CanvasPlayBarItem =
  | {
      readonly type: "action";
      readonly id: string;
      readonly control: ControlState;
      readonly value: CanvasPlayBarAction;
    }
  | { readonly type: "text"; readonly id: string; readonly text: string }
  | { readonly type: "separator"; readonly id: string; readonly className?: string };

const HIDDEN_NARROW = "@max-[681px]:hidden";

export function canvasPlayBarItems(input: CanvasPlayBarInput): readonly CanvasPlayBarItem[] {
  const action = (id: string, control: ControlState, value: CanvasPlayBarAction): CanvasPlayBarItem => ({
    type: "action",
    id,
    control,
    value,
  });
  const separator = (id: string, className?: string): CanvasPlayBarItem => ({
    type: "separator",
    id,
    className,
  });
  const widthEnabled = input.controls.width.kind === "enabled";
  const commentValue: CanvasPlayBarAction = {
    label: "Add comment",
    icon: "chat",
    shortcut: "C",
    pressed: input.picking || input.composing,
    onClick: input.onComment,
    "data-scene-comment-toggle": "",
  };
  return [
    action("restart", input.controls.restart, {
      label: "Restart from the first screen",
      icon: "refresh",
      shortcut: "R",
      onClick: input.onRestart,
    }),
    separator("separator-restart"),
    action("previous", input.controls.previous, {
      label: "Previous screen",
      icon: "prev",
      shortcut: "←",
      onClick: () => input.onStep(-1),
    }),
    { type: "text", id: "counter", text: `${input.index + 1} / ${input.total}` },
    action("next", input.controls.next, {
      label: "Next screen",
      icon: "right",
      shortcut: "→",
      onClick: () => input.onStep(1),
    }),
    separator("separator-steps"),
    action("width-phone", input.controls.width, {
      label: "Phone width",
      icon: "phone",
      pressed: widthEnabled && input.width === 390,
      className: HIDDEN_NARROW,
      onClick: () => input.onWidth(390),
    }),
    action("width-desktop", input.controls.width, {
      label: "Desktop width",
      icon: "desk",
      pressed: widthEnabled && input.width === 1280,
      className: HIDDEN_NARROW,
      onClick: () => input.onWidth(1280),
    }),
    separator("separator-width", HIDDEN_NARROW),
    action("full-screen", input.controls.fullScreen, {
      label: input.full ? "Leave full screen" : "Full screen",
      icon: input.full ? "min" : "max",
      shortcut: "F",
      onClick: input.onFullToggle,
    }),
    separator("separator-full"),
    action("comment", input.controls.comment, commentValue),
  ];
}
