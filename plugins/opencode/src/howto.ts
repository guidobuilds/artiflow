import { howtoTopic, howtoTopicIds, howtoTopicSummaries } from "@artiflow/plugin-core/howto";

import { harnessToolNames, renameTools, toolNameMap } from "./harness-text.ts";

export const howtoDescription =
  "List the Artiflow rule topics, or answer one topic's rules: pass topic for the topic a tool's description names. " +
  "Without topic it returns { topics: [{ id, summary }] }; with a known topic { id, body }; an unknown topic refuses " +
  "with unknown_topic and the valid ids. Bodies name this plugin's tools, and any tool it does not serve is listed as " +
  "unavailable at the end of the body.";

export function howtoAnswer(topic: string | undefined, nativeTools: readonly string[]): { content: string } {
  if (topic === undefined) return { content: JSON.stringify({ topics: howtoTopicSummaries() }) };
  const found = howtoTopic(topic);
  if (!found)
    return {
      content: JSON.stringify({ error: "unknown_topic", message: `unknown_topic: ${topic}`, topics: howtoTopicIds }),
    };
  const body = renameTools(found.body, toolNameMap(nativeTools));
  const unavailable = harnessToolNames(body);
  if (unavailable.length === 0) return { content: JSON.stringify({ id: found.id, body }) };
  const listed = unavailable.map((name) => `\`${name}\``).join(", ");
  return {
    content: JSON.stringify({
      id: found.id,
      body: `${body}\n\nUnavailable in the Artiflow plugin: ${listed}. Use the Artiflow dashboard for what a missing tool covers.`,
    }),
  };
}
