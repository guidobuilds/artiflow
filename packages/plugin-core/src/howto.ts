import { HOWTO_TOPICS } from "@artiflow/mcp-server/howto-topics";

export type HowtoTopicSummary = { id: string; summary: string };
export type HowtoTopic = HowtoTopicSummary & { body: string };

export const howtoTopicIds: readonly string[] = HOWTO_TOPICS.map((entry) => entry.id);

export function howtoTopicSummaries(): HowtoTopicSummary[] {
  return HOWTO_TOPICS.map((entry) => ({ id: entry.id, summary: entry.summary }));
}

export function howtoTopic(id: string): HowtoTopic | undefined {
  const found = HOWTO_TOPICS.find((entry) => entry.id === id);
  if (!found) return undefined;
  return { id: found.id, summary: found.summary, body: found.body };
}
