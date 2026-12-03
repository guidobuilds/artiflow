import { ToolbarButton } from "@/components/ui/toolbar.tsx";

export type CommentActionButtonProps = {
  onComment: () => void;
  disabledReason?: string;
};

export function CommentActionButton({ onComment, disabledReason }: CommentActionButtonProps) {
  return (
    <ToolbarButton label="Comment" icon="chat" shortcut="⌘⌥M" disabledReason={disabledReason} onClick={onComment} />
  );
}
