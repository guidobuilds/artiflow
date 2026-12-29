import type { ArtifactKind } from "@artiflow/contracts/artifacts";
import type { ArtifactControls } from "@artiflow/domain/artifact-controls";

export type ArtifactShortcut = { readonly label: string; readonly keys: string };

const closeOrExit: ArtifactShortcut = { label: "Close or exit", keys: "Esc" };

const documentShortcuts = (canEdit: boolean, canComment: boolean, canZoom: boolean): readonly ArtifactShortcut[] => [
  ...(canEdit
    ? [
        { label: "Bold", keys: "⌘B" },
        { label: "Italic", keys: "⌘I" },
        { label: "Strikethrough", keys: "⇧⌘S" },
        { label: "Code", keys: "⌘E" },
        { label: "Bullet list", keys: "⇧⌘8" },
        { label: "Numbered list", keys: "⇧⌘7" },
        { label: "Task list", keys: "⇧⌘9" },
        { label: "Link", keys: "⌘K" },
        { label: "Undo", keys: "⌘Z" },
        { label: "Redo", keys: "⇧⌘Z" },
      ]
    : []),
  ...(canZoom
    ? [
        { label: "Zoom out", keys: "⌘−" },
        { label: "Zoom in", keys: "⌘+" },
        { label: "Fit to screen", keys: "1" },
      ]
    : []),
  ...(canComment ? [{ label: "Add comment", keys: "C" }] : []),
  { label: "Read full screen", keys: "F" },
  { label: "Focus notifications", keys: "F8" },
  closeOrExit,
];

const canvasShortcuts = (controls: ArtifactControls): readonly ArtifactShortcut[] => {
  const canEdit = controls.edit.kind === "enabled";
  const canComment = controls.comment.kind === "enabled";
  const canZoom = controls.zoom.kind === "enabled";
  const canSelect = controls.select.kind !== "absent";
  return [
    ...(canEdit
      ? [
          { label: "Undo", keys: "⌘Z" },
          { label: "Redo", keys: "⇧⌘Z" },
        ]
      : []),
    ...(canSelect
      ? [
          { label: "Select", keys: "V" },
          { label: "Move around", keys: "H" },
        ]
      : []),
    ...(canEdit
      ? [
          { label: "Artboard", keys: "A" },
          { label: "Note", keys: "N" },
          { label: "Pencil", keys: "P" },
          { label: "Text", keys: "T" },
          { label: "Rectangle", keys: "R" },
          { label: "Delete selection", keys: "Del / ⌫" },
          { label: "Duplicate element", keys: "⌘D" },
          { label: "Move layer up / down", keys: "⌥↑ / ⌥↓" },
          { label: "Add to selection", keys: "⇧ Click" },
        ]
      : []),
    { label: "Properties", keys: "I" },
    ...(canComment ? [{ label: "Add comment", keys: "C" }] : []),
    ...(!canEdit && controls.play.kind === "enabled" ? [{ label: "Play", keys: "P" }] : []),
    { label: "Deselect", keys: "Esc" },
    { label: "Previous / next frame", keys: "← / →" },
    { label: "Previous / next frame", keys: "PgUp / PgDn" },
    { label: "Pan", keys: "Wheel · ⇧ Wheel" },
    { label: "Pan by dragging", keys: "Space + drag" },
    { label: "Pan by dragging", keys: "Middle button" },
    ...(canZoom
      ? [
          { label: "Zoom", keys: "⌘ Wheel" },
          { label: "Zoom out", keys: "⌘−" },
          { label: "Zoom in", keys: "⌘+" },
          { label: "Fit to screen", keys: "1" },
          { label: "Zoom to selection", keys: "⇧ 2" },
          { label: "Zoom to 100%", keys: "⌘ 0" },
        ]
      : []),
    { label: "Show shortcuts", keys: "?" },
  ];
};

const pageShortcuts = (controls: ArtifactControls): readonly ArtifactShortcut[] => {
  const canComment = controls.comment.kind === "enabled";
  const canZoom = controls.zoom.kind === "enabled";
  const canPlay = controls.play.kind === "enabled";
  return [
    { label: "Reload page", keys: "R" },
    ...(canComment ? [{ label: "Add comment", keys: "C" }] : []),
    ...(canZoom
      ? [
          { label: "Zoom out", keys: "⌘−" },
          { label: "Zoom in", keys: "⌘+" },
          { label: "Fit to screen", keys: "1" },
        ]
      : []),
    ...(canPlay ? [{ label: "Play", keys: "P" }] : []),
    { label: "Full screen", keys: "F" },
    closeOrExit,
  ];
};

const deckShortcuts = (controls: ArtifactControls): readonly ArtifactShortcut[] => {
  const hasSteps = controls.previous.kind !== "absent" || controls.next.kind !== "absent";
  const canComment = controls.comment.kind === "enabled";
  const canPlay = controls.play.kind === "enabled";
  const canZoom = controls.zoom.kind === "enabled";
  return [
    ...(hasSteps
      ? [
          { label: "Previous slide", keys: "←" },
          { label: "Next slide", keys: "→" },
        ]
      : []),
    ...(canComment ? [{ label: "Add comment", keys: "C" }] : []),
    ...(canZoom
      ? [
          { label: "Zoom out", keys: "⌘−" },
          { label: "Zoom in", keys: "⌘+" },
          { label: "Fit to screen", keys: "1" },
        ]
      : []),
    ...(canPlay ? [{ label: "Play", keys: "P" }] : []),
    closeOrExit,
  ];
};

export function artifactShortcuts(kind: ArtifactKind, controls: ArtifactControls): readonly ArtifactShortcut[] {
  const canEdit = controls.edit.kind === "enabled";
  const canComment = controls.comment.kind === "enabled";
  const canZoom = controls.zoom.kind === "enabled";
  if (kind === "doc") return documentShortcuts(canEdit, canComment, canZoom);
  if (kind === "canvas") return canvasShortcuts(controls);
  if (kind === "html") return pageShortcuts(controls);
  if (kind === "deck") return deckShortcuts(controls);
  return [];
}
