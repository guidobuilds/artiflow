import { z } from "zod";
import { refusal, reply } from "@artiflow/mcp-server/constants";
import { HOWTO_LISTING, HOWTO_TOPICS } from "../howto-topics.ts";
import { refusalTopicOf } from "../refusal-guides.ts";
import type { ToolContext } from "./tool-context.ts";

export function registerHowtoTool(context: ToolContext): void {
  const { server, readScope, allow } = context;
  server.registerTool(
    "howto",
    {
      title: "Read the Artiflow rules",
      annotations: { readOnlyHint: true },
      description:
        "List the rule topics, or answer one topic's rules: pass topic for a topic a tool names, or refusal.<code> with a code a refusal named. Without topic returns { topics }; with a known topic { id, body }; an unknown topic refuses with unknown_topic and the valid ids. Requires " +
        readScope,
      inputSchema: { topic: z.string().min(1).max(64).optional() },
    },
    async ({ topic }) => {
      const access = allow(readScope);
      if (!access.ok) return access.reply;
      if (topic === undefined) return reply({ topics: HOWTO_LISTING });
      const found = HOWTO_TOPICS.find((entry) => entry.id === topic);
      if (found !== undefined) return reply({ id: found.id, body: found.body });
      const guide = refusalTopicOf(topic);
      if (guide !== undefined) return reply(guide);
      return refusal("unknown_topic", "unknown_topic: " + topic, {
        topics: HOWTO_TOPICS.map((entry) => entry.id),
        hint: "pass refusal.<code> with a code a refusal named, such as the guide a refusal carries",
      });
    },
  );
}
