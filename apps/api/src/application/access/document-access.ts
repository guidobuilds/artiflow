export const canEdit = (row: { access: string }): boolean => row.access === "owner" || row.access === "editor";
