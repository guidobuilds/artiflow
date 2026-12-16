import {
  artifactControlsOf,
  type ArtifactControlName,
  type ArtifactControls,
  type ControlState,
} from "@artiflow/domain/artifact-controls";
import type { ArtifactKind } from "@artiflow/domain/kinds";

import type { SceneNav } from "../views/scene-links.ts";
import type { IconName } from "./icons.ts";

export type ShellAction = {
  readonly id: string;
  readonly control: ControlState;
  readonly label: string;
  readonly labelAlt?: string;
  readonly icon?: IconName;
  readonly iconAlt?: IconName;
  readonly text?: string;
  readonly shortcut?: string;
  readonly chevron?: boolean;
  readonly pressed?: boolean;
  readonly tone?: "title" | "exit";
  readonly href?: string;
  readonly action?: string;
  readonly className?: string;
  readonly attrs?: Readonly<Record<string, string>>;
};

export type ShellCell =
  | { readonly type: "separator"; readonly className?: string }
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "fact"; readonly text: string; readonly value: string }
  | { readonly type: "action"; readonly value: ShellAction };

export type ShellMenuRow = {
  readonly icon: IconName;
  readonly label: string;
  readonly keys?: string;
  readonly action: string;
};

export type ShellShortcutRow = { readonly label: string; readonly keys: string };

export type ShellNavItem = {
  readonly id: string;
  readonly label: string;
  readonly href: string;
  readonly current: boolean;
};

export type ShellNavPopup = { readonly label: string; readonly items: readonly ShellNavItem[] };

export type ShellLists = {
  readonly left: readonly ShellCell[];
  readonly right: readonly ShellCell[];
  readonly tools: readonly ShellCell[];
  readonly playTools: readonly ShellCell[];
  readonly dockLeft: readonly ShellCell[];
  readonly dockRight: readonly ShellCell[];
  readonly nav: ShellNavPopup | null;
  readonly menu: readonly ShellMenuRow[];
  readonly shortcuts: readonly ShellShortcutRow[];
  readonly kindIcon: IconName;
  readonly playing: boolean;
  readonly scene: boolean;
};

export type ShellFacts = {
  readonly kind: ArtifactKind;
  readonly title: string;
  readonly revisionNumber: number;
  readonly comments: boolean;
  readonly openThreads: number;
  readonly scene: SceneNav | null;
  readonly playing: boolean;
};

const KIND_ICON: Record<ArtifactKind, IconName> = {
  markdown: "markdown",
  canvas: "frame",
  html: "html",
  deck: "slides",
};

const isScene = (kind: ArtifactKind): boolean => kind === "canvas" || kind === "deck";

const phaseOf = (facts: ShellFacts): "ready" | "empty" => {
  if (facts.kind === "canvas") return facts.scene !== null && facts.scene.playable ? "ready" : "empty";
  if (facts.kind === "deck") return facts.scene !== null && facts.scene.step !== null ? "ready" : "empty";
  return "ready";
};

const stepOf = (facts: ShellFacts): { index: number; total: number } | null => {
  if (facts.kind === "deck") return facts.scene?.step ?? null;
  if (facts.kind === "canvas" && facts.playing) return facts.scene?.step ?? null;
  return null;
};

const controlsOf = (facts: ShellFacts, playing: boolean): ArtifactControls =>
  artifactControlsOf({
    access: "reader",
    artifact: facts.kind,
    entry: "link",
    phase: phaseOf(facts),
    playing,
    agentWorking: false,
    step: stepOf(facts),
    fixedWidth: facts.kind === "canvas" && facts.playing ? facts.scene?.fixedWidth === true : false,
  });

const action = (value: ShellAction): ShellCell => ({ type: "action", value });

const separator = (className?: string): ShellCell =>
  className === undefined ? { type: "separator" } : { type: "separator", className };

const playCell = (facts: ShellFacts, controls: ArtifactControls): ShellCell => {
  const label = facts.kind === "markdown" ? "Read full screen" : "Play";
  const icon: IconName = facts.kind === "markdown" ? "max" : "play";
  if (facts.kind === "markdown") return action({ id: "play", control: controls.play, label, icon, action: "full" });
  if (facts.kind === "html") return action({ id: "play", control: controls.play, label, icon, action: "play" });
  return action({
    id: "play",
    control: controls.play,
    label,
    icon,
    shortcut: "P",
    href: controls.play.kind === "enabled" ? (facts.scene?.playHref ?? undefined) : undefined,
  });
};

const exitCell = (facts: ShellFacts): ShellCell => {
  const scripted = facts.kind === "markdown" || facts.kind === "html";
  return action({
    id: "exit",
    control: { kind: "enabled" },
    label: "Exit",
    icon: "x",
    shortcut: "Esc",
    tone: "exit",
    href: scripted ? undefined : (facts.scene?.exitHref ?? "?"),
    action: scripted ? "exit" : undefined,
  });
};

const stepCells = (facts: ShellFacts, controls: ArtifactControls, heeding: boolean): readonly ShellCell[] => {
  const scene = facts.scene;
  if (heeding) {
    if (facts.kind !== "canvas" && facts.kind !== "deck") return [];
  } else if (facts.kind !== "deck") return [];
  const previousLabel = facts.kind === "deck" ? "Previous slide" : "Previous screen";
  const nextLabel = facts.kind === "deck" ? "Next slide" : "Next screen";
  const counter = scene !== null && scene.step !== null ? `${scene.step.index + 1} / ${scene.step.total}` : "";
  return [
    action({
      id: "previous",
      control: controls.previous,
      label: previousLabel,
      icon: "prev",
      shortcut: "←",
      href: controls.previous.kind === "enabled" ? (scene?.previousHref ?? undefined) : undefined,
    }),
    ...(counter === "" ? [] : [{ type: "text", text: counter } as const]),
    action({
      id: "next",
      control: controls.next,
      label: nextLabel,
      icon: "right",
      shortcut: "→",
      href: controls.next.kind === "enabled" ? (scene?.nextHref ?? undefined) : undefined,
    }),
  ];
};

const reloadCell = (controls: ArtifactControls): ShellCell =>
  action({
    id: "reloadPage",
    control: controls.reloadPage,
    label: "Reload page",
    icon: "refresh",
    shortcut: "R",
    action: "reload-frame",
  });

const widthCell = (
  facts: ShellFacts,
  controls: ArtifactControls,
  width: 390 | 1280,
  label: string,
  icon: IconName,
): ShellCell => {
  const entry = facts.scene?.widths.find((candidate) => candidate.width === width);
  return action({
    id: width === 390 ? "width-phone" : "width-desktop",
    control: controls.width,
    label,
    icon,
    pressed: entry?.current === true,
    href: controls.width.kind === "enabled" ? entry?.href : undefined,
    className: "wd",
  });
};

const fullScreenCell = (controls: ArtifactControls): ShellCell =>
  action({
    id: "fullScreen",
    control: controls.fullScreen,
    label: "Full screen",
    labelAlt: "Leave full screen",
    icon: "max",
    iconAlt: "min",
    shortcut: "F",
    action: "full",
  });

const toolCells = (facts: ShellFacts, controls: ArtifactControls, playing: boolean): readonly ShellCell[] => {
  if (facts.kind === "markdown") return [];
  if (facts.kind === "html")
    return playing ? [reloadCell(controls), separator(), fullScreenCell(controls)] : [reloadCell(controls)];
  if (facts.kind === "canvas" && !playing)
    return [
      action({
        id: "select",
        control: controls.select,
        label: "Select",
        icon: "pointer",
        shortcut: "V",
        pressed: true,
        action: "select",
      }),
      action({
        id: "pan",
        control: controls.pan,
        label: "Move around",
        icon: "hand",
        shortcut: "H",
        pressed: false,
        action: "pan",
      }),
    ];
  if (facts.kind === "canvas")
    return [
      action({
        id: "restart",
        control: controls.restart,
        label: "Restart from the first screen",
        icon: "refresh",
        shortcut: "R",
        href: controls.restart.kind === "enabled" ? (facts.scene?.restartHref ?? undefined) : undefined,
      }),
      separator(),
      ...stepCells(facts, controls, true),
      separator(),
      widthCell(facts, controls, 390, "Phone width", "phone"),
      widthCell(facts, controls, 1280, "Desktop width", "desk"),
      separator("wd"),
      fullScreenCell(controls),
    ];
  return playing
    ? [...stepCells(facts, controls, true), separator(), fullScreenCell(controls)]
    : stepCells(facts, controls, false);
};

const dockCells = (facts: ShellFacts, controls: ArtifactControls): { left: ShellCell[]; right: ShellCell[] } => {
  const left: ShellCell[] = [];
  if (facts.kind === "html")
    left.push(
      action({
        id: "shortcuts",
        control: controls.shortcuts,
        label: "Shortcuts",
        icon: "keyboard",
        shortcut: "?",
        pressed: false,
        action: "shortcuts",
      }),
    );
  if (facts.kind === "canvas" || facts.kind === "deck")
    left.push(
      action({
        id: "nav",
        control: controls.navigator,
        label: facts.kind === "canvas" ? "Pages and layers" : "Slides",
        icon: facts.kind === "canvas" ? "layers" : "slides",
        pressed: false,
        action: "nav",
      }),
    );
  const right: ShellCell[] = [
    action({
      id: "zoom-out",
      control: controls.zoom,
      label: "Zoom out",
      icon: "minus",
      shortcut: "⌘−",
      className: "zb",
      action: "zoom-out",
    }),
    action({ id: "zoom-reset", control: controls.zoom, label: "Back to 100%", text: "100%", action: "zoom-reset" }),
    action({
      id: "zoom-in",
      control: controls.zoom,
      label: "Zoom in",
      icon: "plus",
      shortcut: "⌘+",
      action: "zoom-in",
    }),
    action({
      id: "zoom-fit",
      control: controls.zoom,
      label: "Fit to screen",
      icon: "min",
      shortcut: "1",
      className: "zb",
      action: "zoom-fit",
    }),
  ];
  return { left, right };
};

const MENU: readonly ShellMenuRow[] = [
  { icon: "link", label: "Copy link to this artifact", action: "copy" },
  { icon: "refresh", label: "Reload", action: "reload" },
  { icon: "keyboard", label: "Shortcuts", keys: "?", action: "shortcuts" },
];

const shortcutRows = (facts: ShellFacts, controls: ArtifactControls): readonly ShellShortcutRow[] => {
  const specific: ShellShortcutRow[] =
    facts.kind === "deck"
      ? [
          { label: "Previous slide", keys: "←" },
          { label: "Next slide", keys: "→" },
        ]
      : facts.kind === "canvas"
        ? [
            { label: "Select", keys: "V" },
            { label: "Move around", keys: "H" },
          ]
        : facts.kind === "html"
          ? [{ label: "Reload page", keys: "R" }]
          : [];
  const canPlay = controls.play.kind === "enabled";
  return [
    ...specific,
    ...(canPlay ? [{ label: "Play", keys: "P" }] : []),
    ...(canPlay ? [{ label: "Full screen", keys: "F" }] : []),
    { label: "Close or exit", keys: "Esc" },
  ];
};

const navPopupOf = (facts: ShellFacts): ShellNavPopup | null => {
  if (facts.scene === null) return null;
  if (facts.kind !== "canvas" && facts.kind !== "deck") return null;
  return {
    label: facts.scene.itemsLabel,
    items: facts.scene.items.map((item) => ({
      id: item.id,
      label: item.name,
      href: item.href,
      current: item.current,
    })),
  };
};

export function shellListsOf(facts: ShellFacts): ShellLists {
  const normal = controlsOf(facts, false);
  const inPlay = controlsOf(facts, true);
  const scripted = facts.kind === "markdown" || facts.kind === "html";
  const left: ShellCell[] = [
    action({
      id: "menu",
      control: normal.menu,
      label: "Menu",
      icon: KIND_ICON[facts.kind],
      text: facts.title,
      chevron: true,
      tone: "title",
      action: "menu",
      attrs: { "aria-haspopup": "menu", "aria-expanded": "false" },
    }),
    action({
      id: "status",
      control: normal.status,
      label: "You can view",
      icon: "eye",
      action: "status",
      attrs: { "aria-haspopup": "dialog", "aria-expanded": "false" },
    }),
    { type: "fact", text: `v${facts.revisionNumber}`, value: String(facts.revisionNumber) },
  ];
  const right: ShellCell[] = [];
  if (facts.comments)
    right.push(
      action({
        id: "comments",
        control: normal.comments,
        label: "Comments",
        icon: "chat",
        ...(facts.openThreads > 0 ? { text: String(facts.openThreads) } : {}),
        pressed: false,
        action: "comments",
        attrs: { "aria-controls": "vcomments-panel" },
      }),
    );
  right.push(
    action({
      id: "signIn",
      control: normal.signIn,
      label: "Sign in",
      icon: "lock",
      href: "/login",
    }),
  );
  if (facts.playing) right.push(exitCell(facts));
  else {
    right.push(playCell(facts, normal));
    if (scripted) right.push(exitCell(facts));
  }
  const docks = dockCells(facts, normal);
  return {
    left,
    right,
    tools: toolCells(facts, normal, false),
    playTools: toolCells(facts, inPlay, true),
    dockLeft: docks.left,
    dockRight: docks.right,
    nav: navPopupOf(facts),
    menu: MENU,
    shortcuts: shortcutRows(facts, normal),
    kindIcon: KIND_ICON[facts.kind],
    playing: facts.playing,
    scene: isScene(facts.kind),
  };
}

export type ShellControlId = ArtifactControlName;
