import type { ViewerBanner } from "./model.ts";

const day = (value: Date): string => value.toISOString().slice(0, 10);

export function pinnedLinkBanner(input: { number: number; publishedAt: Date }): ViewerBanner {
  return {
    tone: "info",
    text: `Pinned to version ${input.number}, published ${day(input.publishedAt)}. This link keeps showing it after newer publications.`,
    links: [],
  };
}
