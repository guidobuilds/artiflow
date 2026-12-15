import {
  HOWTO_LINK_POLICY,
  howtoListing,
  howtoRefusalTopic,
  howtoTopic,
  howtoTopicIds,
} from "@artiflow/plugin-core/howto";

import { harnessToolNames, renameTools, toolNameMap } from "./harness-text.ts";

export const howtoDescription =
  "List the Artiflow rule topics, or answer one topic's rules: pass topic for the topic a tool's description names, " +
  "or refusal.<code> with the code a refusal named. Without topic it returns { topics: [{ id, summary }] }; with a " +
  "known topic { id, body }; an unknown topic refuses with unknown_topic and the valid ids. Bodies name this plugin's " +
  "tools, and any tool it does not serve is listed at the end of the body.";

function unavailableNote(body: string): string {
  const unavailable = harnessToolNames(body);
  if (unavailable.length === 0) return body;
  const listed = unavailable.map((name) => `\`${name}\``).join(", ");
  return `${body}\n\nTools named above that this plugin does not serve: ${listed}. Their work happens in the Artiflow dashboard.`;
}

export function howtoAnswer(topic: string | undefined, nativeTools: readonly string[]): { content: string } {
  const map = toolNameMap(nativeTools);
  if (topic === undefined) return { content: JSON.stringify({ topics: howtoListing }) };
  const pluginBody = (body: string): string => body.replaceAll(HOWTO_LINK_POLICY.mcp, HOWTO_LINK_POLICY.plugin);
  const known = howtoTopic(topic);
  if (known !== undefined)
    return {
      content: JSON.stringify({ id: known.id, body: unavailableNote(renameTools(pluginBody(known.body), map)) }),
    };
  const guide = howtoRefusalTopic(topic);
  if (guide !== undefined)
    return {
      content: JSON.stringify({ id: guide.id, body: unavailableNote(renameTools(pluginBody(guide.body), map)) }),
    };
  return {
    content: JSON.stringify({
      error: "unknown_topic",
      message: `unknown_topic: ${topic}`,
      topics: howtoTopicIds,
      hint: "pass refusal.<code> with a code a refusal named, such as the guide a refusal carries",
    }),
  };
}
