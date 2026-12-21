import type { ViewerBanner } from "./model.ts";

const day = (value: Date): string => value.toISOString().slice(0, 10);

export function pinnedLinkBanner(input: { number: number; publishedAt: Date }): ViewerBanner {
  return {
    tone: "info",
    text: `Pinned to version ${input.number}, published ${day(input.publishedAt)}. This link keeps its title, resources and content until the owner updates it.`,
    links: [],
  };
}

export function liveLinkBanner(): ViewerBanner {
  return {
    tone: "info",
    text: "Live link: this delivery follows the latest saved content and title, and can change without notice.",
    links: [],
  };
}
