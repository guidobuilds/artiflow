import { cn } from "@/lib/utils.ts";

export function CommentQuote({ text, flush = false }: { text: string; flush?: boolean }) {
  if (text === "") return null;
  return (
    <blockquote
      className={cn(
        "mx-0 mb-1.5 w-fit max-w-full overflow-hidden bg-accent-wash px-1.5 py-0.5 text-[13px] leading-[1.4] whitespace-pre-wrap [display:-webkit-box] [-webkit-line-clamp:3] [-webkit-box-orient:vertical]",
        flush ? "mt-0" : "mt-1.5",
      )}
    >
      {text}
    </blockquote>
  );
}
