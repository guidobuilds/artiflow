import { artifactPermissions, type ArtifactAccess } from "./comment-permissions.ts";
import type { ArtifactKind } from "./kinds.ts";

export type ArtifactEntry = "app" | "link" | "opencode" | "mcp";
export type ArtifactPhase = "ready" | "loading" | "empty" | "old-version" | "compare";

export type ControlState =
  { readonly kind: "absent" } | { readonly kind: "enabled" } | { readonly kind: "blocked"; readonly reason: string };

export type ArtifactControlsInput = {
  readonly access: ArtifactAccess;
  readonly artifact: ArtifactKind;
  readonly entry: ArtifactEntry;
  readonly phase: ArtifactPhase;
  readonly playing: boolean;
  readonly agentWorking: boolean;
  readonly step: { readonly index: number; readonly total: number } | null;
  readonly fixedWidth: boolean;
};

export type ArtifactControlName =
  | "back"
  | "menu"
  | "status"
  | "history"
  | "returnToCurrent"
  | "people"
  | "comments"
  | "share"
  | "signIn"
  | "openInApp"
  | "play"
  | "rename"
  | "copyLink"
  | "export"
  | "reload"
  | "shortcuts"
  | "delete"
  | "undo"
  | "redo"
  | "edit"
  | "select"
  | "pan"
  | "suggestions"
  | "decideSuggestion"
  | "comment"
  | "reply"
  | "resolve"
  | "retryPublish"
  | "restoreVersion"
  | "viewVersion"
  | "compareVersions"
  | "navigator"
  | "addPage"
  | "arrange"
  | "download"
  | "zoom"
  | "previous"
  | "next"
  | "restart"
  | "reloadPage"
  | "width"
  | "fullScreen"
  | "interact";

export type ArtifactControls = Readonly<Record<ArtifactControlName, ControlState>>;

const TEXT = {
  oneMoment: "One moment",
  nothingToShow: "Nothing to show yet",
  stillLoading: "Still loading",
  oldVersion: "You’re viewing an old version",
  agentWorking: "Wait for the agent to finish",
  nothingToComment: "There’s nothing to comment on yet",
  currentToComment: "Go back to the current version to comment",
  notAvailable: "Not available for this type yet",
  firstOne: "This is the first one",
  lastOne: "This is the last one",
  fixedWidth: "This screen has a fixed width",
} as const;

const ABSENT: ControlState = { kind: "absent" };
const ENABLED: ControlState = { kind: "enabled" };
const blocked = (reason: string): ControlState => ({ kind: "blocked", reason });
const when = (condition: boolean, state: ControlState = ENABLED): ControlState => (condition ? state : ABSENT);

const editReasonOf = (input: ArtifactControlsInput): string | null => {
  if (input.phase === "loading") return TEXT.stillLoading;
  if (input.phase === "old-version" || input.phase === "compare") return TEXT.oldVersion;
  if (input.agentWorking && input.artifact !== "canvas") return TEXT.agentWorking;
  return null;
};

const editStateOf = (base: boolean, input: ArtifactControlsInput): ControlState => {
  if (!base) return ABSENT;
  const reason = editReasonOf(input);
  return reason === null ? ENABLED : blocked(reason);
};

const stepStateOf = (direction: "previous" | "next", input: ArtifactControlsInput): ControlState => {
  const kindAllows = input.artifact === "deck" || (input.artifact === "canvas" && input.playing);
  if (!kindAllows || input.step === null || input.step.total === 0) return ABSENT;
  if (direction === "previous") return input.step.index <= 0 ? blocked(TEXT.firstOne) : ENABLED;
  return input.step.index >= input.step.total - 1 ? blocked(TEXT.lastOne) : ENABLED;
};

export function artifactControlsOf(input: ArtifactControlsInput): ArtifactControls {
  const perms = artifactPermissions(input.access);
  const inApp = input.entry === "app";
  const kind = input.artifact;
  const phase = input.phase;
  const playing = input.playing;
  const loading = phase === "loading";
  const empty = phase === "empty";
  const noContent = loading || empty;
  const oldOrCompare = phase === "old-version" || phase === "compare";
  const canEdit = inApp && (perms.manage || input.access === "editor");
  const canComment = inApp && perms.comment;
  const canResolve = inApp && perms.resolve;
  const canManage = inApp && perms.manage;
  const editableKind = kind === "markdown" || kind === "canvas";

  return {
    back: when(inApp),
    menu: ENABLED,
    status: loading ? blocked(TEXT.oneMoment) : ENABLED,
    history: ENABLED,
    returnToCurrent: when(phase === "old-version" || phase === "compare"),
    people: when(inApp && kind === "markdown"),
    comments: ENABLED,
    share: when(canManage),
    signIn: when(input.entry === "link"),
    openInApp: when(input.entry === "opencode" || input.entry === "mcp"),
    play: noContent ? blocked(TEXT.nothingToShow) : ENABLED,
    rename: when(canManage),
    copyLink: ENABLED,
    export:
      kind === "markdown" ? ENABLED : inApp && kind === "canvas" && !playing ? ABSENT : blocked(TEXT.notAvailable),
    reload: ENABLED,
    shortcuts: ENABLED,
    delete: when(canManage),
    undo: editStateOf(canEdit && editableKind && !playing, input),
    redo: editStateOf(canEdit && editableKind && !playing, input),
    edit: editStateOf(canEdit && editableKind && !playing, input),
    select: when(kind === "canvas" && !playing),
    pan: when(kind === "canvas" && !playing),
    suggestions: when(inApp && kind === "markdown" && !playing),
    decideSuggestion: editStateOf(canEdit && kind === "markdown", input),
    comment: when(
      canComment,
      noContent ? blocked(TEXT.nothingToComment) : oldOrCompare ? blocked(TEXT.currentToComment) : ENABLED,
    ),
    reply: when(canComment),
    resolve: when(canResolve),
    retryPublish: when(canEdit && editableKind && (phase === "ready" || phase === "empty")),
    restoreVersion: when(canEdit && kind !== "html"),
    viewVersion: ENABLED,
    compareVersions: when(kind === "canvas" || kind === "deck"),
    navigator: when(kind !== "html" && !playing && !loading),
    addPage: when(canEdit && editableKind),
    arrange: editStateOf(canEdit && kind === "canvas", input),
    download: when(kind === "canvas"),
    zoom: when(!playing && !loading),
    previous: stepStateOf("previous", input),
    next: stepStateOf("next", input),
    restart: when(kind === "canvas" && playing, noContent ? blocked(TEXT.nothingToShow) : ENABLED),
    reloadPage: when(kind === "html", noContent ? blocked(TEXT.nothingToShow) : ENABLED),
    width: when(kind === "canvas" && playing, input.fixedWidth ? blocked(TEXT.fixedWidth) : ENABLED),
    fullScreen: when(playing && kind !== "markdown"),
    interact: when(kind === "canvas" && !playing),
  };
}
