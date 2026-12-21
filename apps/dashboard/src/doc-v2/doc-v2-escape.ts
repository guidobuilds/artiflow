export type DocV2EscapeIntentInput = {
  readonly tablePanelOpen: boolean;
  readonly linkOpen: boolean;
  readonly dialogOpen: boolean;
  readonly tableMenuOpen: boolean;
  readonly slashOpen: boolean;
  readonly selectionCount: number;
  readonly handleMenuOpen: boolean;
  readonly sidePanelOpen: boolean;
};

export type DocV2EscapeIntent = "tablePanel" | "link" | "sidePanel" | null;

export const docV2EscapeIntent = (input: DocV2EscapeIntentInput): DocV2EscapeIntent => {
  if (input.dialogOpen || input.tableMenuOpen || input.slashOpen) return null;
  if (input.tablePanelOpen) return "tablePanel";
  if (input.linkOpen) return "link";
  if (!input.sidePanelOpen) return null;
  if (input.selectionCount > 0 || input.handleMenuOpen) return null;
  return "sidePanel";
};
