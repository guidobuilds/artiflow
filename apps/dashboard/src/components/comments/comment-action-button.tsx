import { ToolbarButton } from "@/components/ui/toolbar.tsx";

export type CommentActionButtonProps = {
  onComment: () => void;
  disabledReason?: string;
  showLabel?: boolean;
};

export function CommentActionButton({ onComment, disabledReason, showLabel = false }: CommentActionButtonProps) {
  return (
    <ToolbarButton
      label="Comment"
      icon="chat"
      shortcut="⌘⌥M"
      showLabel={showLabel}
      disabledReason={disabledReason}
      onClick={onComment}
      size="sm"
    />
  );
}
