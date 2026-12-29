import { useState } from "react";

import { DISMISS_LEVEL } from "@/components/ui/dismiss-stack.ts";
import { Popover } from "@/components/ui/popover.tsx";
import { ToolbarButton } from "@/components/ui/toolbar.tsx";
import { FloatingDismissLevel } from "@/components/ui/use-dismiss-layer.ts";
import { cn } from "@/lib/utils.ts";
import type { ThreadReaction } from "./comment-types.ts";

export const REACTION_CHOICES = [
  { emoji: "👍", name: "Thumbs up" },
  { emoji: "❤️", name: "Heart" },
  { emoji: "😂", name: "Laugh" },
  { emoji: "🎉", name: "Celebrate" },
  { emoji: "👀", name: "Eyes" },
] as const;

const PILL =
  "inline-flex h-7 items-center gap-1 rounded-full border border-line bg-bg px-2 text-[12.5px] leading-none text-fg @max-[681px]:h-11 @max-[681px]:min-w-11 @max-[681px]:justify-center";

const reactionName = (emoji: string): string =>
  REACTION_CHOICES.find((choice) => choice.emoji === emoji)?.name ?? emoji;

export function CommentReactions({
  reactions,
  author,
  onReact,
}: {
  reactions: readonly ThreadReaction[];
  author: string;
  onReact?: (emoji: string) => void;
}) {
  const [open, setOpen] = useState(false);
  if (reactions.length === 0 && onReact === undefined) return null;
  const countLabel = (reaction: ThreadReaction) => `${reactionName(reaction.emoji)}, ${reaction.count}`;
  return (
    <div role="group" aria-label={`Reactions to the comment by ${author}`} className="mt-2 flex flex-wrap gap-1">
      {reactions.map((reaction) =>
        onReact === undefined ? (
          <span key={reaction.emoji} role="img" aria-label={countLabel(reaction)} className={PILL}>
            {reaction.emoji} {reaction.count}
          </span>
        ) : (
          <button
            key={reaction.emoji}
            type="button"
            aria-label={countLabel(reaction)}
            aria-pressed={reaction.reacted}
            onClick={() => onReact(reaction.emoji)}
            className={cn(
              PILL,
              "cursor-pointer hover:bg-surface-3 focus-visible:outline-2 focus-visible:outline-accent",
              "aria-pressed:border-accent aria-pressed:bg-accent-wash",
            )}
          >
            {reaction.emoji} {reaction.count}
          </button>
        ),
      )}
      {onReact === undefined ? null : (
        <FloatingDismissLevel.Provider value={DISMISS_LEVEL.commentMenu}>
          <Popover
            open={open}
            onOpenChange={setOpen}
            label="Add a reaction"
            side="bottom"
            align="start"
            trigger={
              <ToolbarButton
                label={`React to the comment by ${author}`}
                icon="smile"
                size="sm"
                className="-ml-1 h-7 min-w-7 @max-[681px]:h-11 @max-[681px]:min-w-11"
              />
            }
            className="z-[55] flex gap-0.5 p-1"
          >
            {REACTION_CHOICES.map((choice) => (
              <ToolbarButton
                key={choice.emoji}
                label={choice.name}
                text={choice.emoji}
                size="md"
                className="max-[680px]:h-11 max-[680px]:min-w-11"
                onClick={() => {
                  setOpen(false);
                  onReact(choice.emoji);
                }}
              />
            ))}
          </Popover>
        </FloatingDismissLevel.Provider>
      )}
    </div>
  );
}
