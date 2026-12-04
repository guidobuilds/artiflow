import { Button } from "@/components/ui/button.tsx";
import { Icon } from "@/components/ui/icon.tsx";
import { Switch } from "@/components/ui/switch.tsx";

export type CommentTopbarControlProps = {
  openCount: number;
  visible: boolean;
  onVisibleChange: (visible: boolean) => void;
  showResolved: boolean;
  onShowResolvedChange: (show: boolean) => void;
  controls: string;
};

export function CommentTopbarControl({
  openCount,
  visible,
  onVisibleChange,
  showResolved,
  onShowResolvedChange,
  controls,
}: CommentTopbarControlProps) {
  return (
    <div role="group" aria-label="Comments" className="editor-comments-control">
      <Button
        size="sm"
        variant="ghost"
        aria-pressed={visible}
        aria-controls={controls}
        title={visible ? "Hide comments" : "Show comments"}
        onClick={() => onVisibleChange(!visible)}
        className="editor-comments-toggle"
      >
        <Icon name="chat" className="size-4" />
        <span>{openCount === 1 ? "1 open" : `${openCount} open`}</span>
      </Button>
      <label className="editor-comments-resolved">
        <Switch
          checked={showResolved}
          disabled={!visible}
          aria-label="Show resolved comments"
          onCheckedChange={onShowResolvedChange}
        />
        <span>Show resolved</span>
      </label>
    </div>
  );
}
