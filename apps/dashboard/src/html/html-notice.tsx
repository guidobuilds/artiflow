import { TooltipProvider } from "@/components/ui/tooltip.tsx";
import { TextLink } from "@/components/ui/text-link.tsx";
import type { viewHandoffOf } from "@/html/html-surface.ts";

export function openingLabel(to: ViewTarget): string {
  if (to === "/canvas/$artifactId") return "Opening canvas…";
  if (to === "/deck/$artifactId") return "Opening deck…";
  return "Opening document…";
}

type ViewTarget = NonNullable<ReturnType<typeof viewHandoffOf>>["to"];

export function HtmlNotice({ text, busy = false }: { text: string; busy?: boolean }) {
  return (
    <TooltipProvider>
      <div className="min-w-0 flex-1">
        <section className="p-7" aria-busy={busy}>
          <TextLink href="/library">Back to library</TextLink>
          <p role={busy ? "status" : "alert"} className="mt-6">
            {text}
          </p>
        </section>
      </div>
    </TooltipProvider>
  );
}
