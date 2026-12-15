import type { ArtifactKind } from "@artiflow/contracts/artifacts";
import type { ArtifactControls } from "@artiflow/domain/artifact-controls";

export type ArtifactShortcut = { readonly label: string; readonly keys: string };

const closeOrExit: ArtifactShortcut = { label: "Close or exit", keys: "Esc" };

const documentShortcuts = (canEdit: boolean): readonly ArtifactShortcut[] => [
  ...(canEdit
    ? [
        { label: "Bold", keys: "⌘B" },
        { label: "Italic", keys: "⌘I" },
        { label: "Strikethrough", keys: "⇧⌘S" },
        { label: "Code", keys: "⌘E" },
        { label: "Bullet list", keys: "⇧⌘8" },
        { label: "Numbered list", keys: "⇧⌘7" },
        { label: "Task list", keys: "⇧⌘9" },
        { label: "Undo", keys: "⌘Z" },
        { label: "Redo", keys: "⇧⌘Z" },
        { label: "Add comment", keys: "⌘⌥M" },
      ]
    : []),
  closeOrExit,
];

const canvasShortcuts = (canEdit: boolean): readonly ArtifactShortcut[] => [
  ...(canEdit
    ? [
        { label: "Select", keys: "V" },
        { label: "Move around", keys: "H" },
        { label: "Artboard", keys: "A" },
        { label: "Note", keys: "N" },
        { label: "Pencil", keys: "P" },
        { label: "Undo", keys: "⌘Z" },
        { label: "Redo", keys: "⇧⌘Z" },
        { label: "Delete selection", keys: "Del / ⌫" },
        { label: "Duplicate element", keys: "⌘D" },
        { label: "Move layer up / down", keys: "⌥↑ / ⌥↓" },
        { label: "Add to selection", keys: "⇧ Click" },
      ]
    : []),
  { label: "Deselect", keys: "Esc" },
  { label: "Previous / next frame", keys: "← / →" },
  { label: "Previous / next frame", keys: "PgUp / PgDn" },
  { label: "Pan", keys: "Wheel · ⇧ Wheel" },
  { label: "Pan by dragging", keys: "Space + drag" },
  { label: "Pan by dragging", keys: "Middle button" },
  { label: "Zoom", keys: "⌘ Wheel" },
  { label: "Zoom to fit", keys: "⇧ 1" },
  { label: "Zoom to selection", keys: "⇧ 2" },
  { label: "Zoom to 100%", keys: "⌘ 0" },
  { label: "Show shortcuts", keys: "?" },
];

const pageShortcuts = (canComment: boolean): readonly ArtifactShortcut[] => [
  { label: "Full screen", keys: "F" },
  ...(canComment ? [{ label: "Add comment", keys: "C" }] : []),
  closeOrExit,
];

const deckShortcuts = (): readonly ArtifactShortcut[] => [
  { label: "Previous slide", keys: "←" },
  { label: "Next slide", keys: "→" },
  closeOrExit,
];

export function artifactShortcuts(kind: ArtifactKind, controls: ArtifactControls): readonly ArtifactShortcut[] {
  const canEdit = controls.edit.kind === "enabled";
  if (kind === "markdown") return documentShortcuts(canEdit);
  if (kind === "canvas") return canvasShortcuts(canEdit);
  if (kind === "html") return pageShortcuts(controls.comment.kind === "enabled");
  if (kind === "deck") return deckShortcuts();
  return [];
}
