import type { RefObject } from "react";

import { DropdownMenu, DropdownMenuRadioGroup, DropdownMenuRadioItem } from "@/components/ui/dropdown-menu.tsx";
import { Icon } from "@/components/ui/icon.tsx";

export type DocModeValue = "editing" | "suggesting" | "viewing";

const MODE_ICON: Record<DocModeValue, "pencil" | "suggest" | "eye"> = {
  editing: "pencil",
  suggesting: "suggest",
  viewing: "eye",
};

const MODE_LABEL: Record<DocModeValue, string> = {
  editing: "Editing",
  suggesting: "Suggesting",
  viewing: "Viewing",
};

const MODE_DESCRIPTION: Record<DocModeValue, string> = {
  editing: "Edit document directly",
  suggesting: "Edits become suggestions",
  viewing: "Read or print final document",
};

export type DocModeSelectorProps = {
  mode: DocModeValue;
  compact?: boolean;
  canEdit: boolean;
  canSuggest: boolean;
  localPermissionLost: boolean;
  onEditing: () => void;
  onSuggesting: () => void;
  onViewing: () => void;
  returnFocus?: RefObject<HTMLElement | null>;
};

export function DocModeSelector({
  mode,
  compact = false,
  canEdit,
  canSuggest,
  localPermissionLost,
  onEditing,
  onSuggesting,
  onViewing,
  returnFocus,
}: DocModeSelectorProps) {
  const editingBlocked = !canEdit || localPermissionLost ? "Read-only access" : undefined;
  return (
    <DropdownMenu
      label={`Mode: ${MODE_LABEL[mode]}`}
      size="lg"
      align="end"
      side="bottom"
      sideOffset={4}
      className="w-[288px]"
      returnFocus={returnFocus}
      trigger={
        <button
          type="button"
          className={compact ? "doc-mode-selector is-compact" : "doc-mode-selector"}
          aria-label={`Mode: ${MODE_LABEL[mode]}`}
          aria-haspopup="menu"
          title={`Mode: ${MODE_LABEL[mode]}`}
        >
          <Icon name={MODE_ICON[mode]} className="size-[15px]" />
          {compact ? null : <span>{MODE_LABEL[mode]}</span>}
          <Icon name="chev" className="size-3.5 text-fg-subtle" />
        </button>
      }
    >
      <DropdownMenuRadioGroup value={mode}>
        {canEdit || localPermissionLost ? (
          <DropdownMenuRadioItem
            value="editing"
            icon="pencil"
            description={MODE_DESCRIPTION.editing}
            disabledReason={editingBlocked}
            onSelect={() => {
              if (canEdit && !localPermissionLost) onEditing();
            }}
          >
            Editing
          </DropdownMenuRadioItem>
        ) : null}
        {canSuggest ? (
          <DropdownMenuRadioItem
            value="suggesting"
            icon="suggest"
            description={MODE_DESCRIPTION.suggesting}
            onSelect={onSuggesting}
          >
            Suggesting
          </DropdownMenuRadioItem>
        ) : null}
        <DropdownMenuRadioItem value="viewing" icon="eye" description={MODE_DESCRIPTION.viewing} onSelect={onViewing}>
          Viewing
        </DropdownMenuRadioItem>
      </DropdownMenuRadioGroup>
    </DropdownMenu>
  );
}
