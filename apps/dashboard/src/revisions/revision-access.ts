export function restoreRevisionAllowed(input: {
  canEdit: boolean;
  viewingId: string | null;
  currentId: string | null;
}): boolean {
  return input.canEdit && input.viewingId !== null && input.currentId !== null && input.viewingId !== input.currentId;
}

export const UNKNOWN_REVISION_NOTICE = "This revision does not exist.";

export function viewingRevisionLabel(number: number): string {
  return `Viewing revision ${number}`;
}
