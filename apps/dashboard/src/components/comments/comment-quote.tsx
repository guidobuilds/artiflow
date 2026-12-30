import { cn } from "@/lib/utils.ts";

const QUOTE =
  "mb-1.5 w-fit max-w-full overflow-hidden bg-accent-wash px-1.5 py-0.5 text-[13px] leading-[1.4] whitespace-pre-wrap [display:-webkit-box] [-webkit-line-clamp:3] [-webkit-box-orient:vertical]";

export function CommentQuote({
  text,
  flush = false,
  onSelect,
}: {
  text: string;
  flush?: boolean;
  onSelect?: () => void;
}) {
  if (text === "") return null;
  if (onSelect === undefined)
    return <blockquote className={cn("mx-0", QUOTE, flush ? "mt-0" : "mt-1.5")}>{text}</blockquote>;
  return (
    <blockquote className={cn("mx-0 mb-1.5", flush ? "mt-0" : "mt-1.5")}>
      <button
        type="button"
        title="Show in the document"
        onClick={onSelect}
        className="flex max-w-full cursor-pointer items-center border-0 bg-transparent p-0 text-left text-fg focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent @max-[681px]:min-h-11 @max-[681px]:min-w-11"
      >
        <span className={cn(QUOTE, "mb-0 [overflow-wrap:anywhere]")}>{text}</span>
      </button>
    </blockquote>
  );
}
