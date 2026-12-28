import { z } from "zod";
import { reply } from "@artiflow/mcp-server/constants";
import { documentIdSchema } from "./input-values.ts";
import { documentFailure } from "./refusal-replies.ts";
import { type ToolContext } from "./tool-context.ts";

export function registerDocTabTools(context: ToolContext): void {
  const { server, options, scope, readScope, allow } = context;
  const { backend } = options;
  const tabSchema = z.object({
    tabId: z.string(),
    name: z.string(),
    position: z.number().int(),
    publishedSeq: z.number().int(),
    currentRevisionId: z.string().nullable(),
  });
  const tabIdRequired = z
    .string()
    .regex(/^[a-z0-9][a-z0-9_-]{0,31}$/)
    .describe("Tab id: lowercase letters, digits, hyphen or underscore, starting with a letter or digit.");
  const tabName = z
    .string()
    .min(1)
    .max(120)
    .describe("Tab name shown in the viewer, trimmed of surrounding whitespace and at most 120 characters.");
  server.registerTool(
    "document_tabs",
    {
      title: "List the tabs of a Doc",
      annotations: { readOnlyHint: true },
      description: `List the tabs one Doc holds, ordered by position: each tab's tabId, name, position, publishedSeq and currentRevisionId. Requires ${readScope}. Rules: howto topic "structured-docs".`,
      inputSchema: { artifactId: documentIdSchema },
      outputSchema: { artifactId: z.string(), tabs: z.array(tabSchema) },
    },
    async ({ artifactId }) => {
      const access = allow(readScope);
      if (!access.ok) return access.reply;
      const listed = await backend.documentTabs(access.userId, artifactId);
      if (!listed.ok) return documentFailure(listed, artifactId);
      return reply({ artifactId, tabs: listed.value });
    },
  );
  server.registerTool(
    "document_tab_create",
    {
      title: "Create a tab on a Doc",
      description: `Create one tab on a Doc: returns it with an empty format 2 draft, sequence 0 and no published revision; tabId names it for other document tools and position orders it. Requires ${scope}. Rules: howto topic "structured-docs".`,
      inputSchema: {
        artifactId: documentIdSchema,
        tabId: tabIdRequired,
        name: tabName,
        position: z.number().int().min(0).optional(),
      },
      outputSchema: tabSchema,
    },
    async ({ artifactId, tabId, name, position }) => {
      const access = allow(scope);
      if (!access.ok) return access.reply;
      const created = await backend.documentTabCreate({
        artifactId,
        ownerId: access.userId,
        tabId,
        name,
        position,
      });
      if (!created.ok) return documentFailure(created, artifactId);
      return reply(created.value);
    },
  );
  server.registerTool(
    "document_tab_rename",
    {
      title: "Rename a tab of a Doc",
      description: `Rename one tab of a Doc, the main tab included, and answer the tab with its new name. Only the name changes: the tab keeps its id, position, draft sequence and published revision. Requires ${scope}. Rules: howto topic "structured-docs".`,
      inputSchema: { artifactId: documentIdSchema, tabId: tabIdRequired, name: tabName },
      outputSchema: tabSchema,
    },
    async ({ artifactId, tabId, name }) => {
      const access = allow(scope);
      if (!access.ok) return access.reply;
      const renamed = await backend.documentTabRename({ artifactId, ownerId: access.userId, tabId, name });
      if (!renamed.ok) return documentFailure(renamed, artifactId);
      return reply(renamed.value);
    },
  );
  server.registerTool(
    "document_tab_reorder",
    {
      title: "Reorder the tabs of a Doc",
      description: `Set the order of every tab of a Doc and answer them in that order: tabIds must name every tab the document holds exactly once. Returns the tabs in their new order. Requires ${scope}. Rules: howto topic "structured-docs".`,
      inputSchema: {
        artifactId: documentIdSchema,
        tabIds: z.array(tabIdRequired).min(1).max(50),
      },
      outputSchema: { artifactId: z.string(), tabs: z.array(tabSchema) },
    },
    async ({ artifactId, tabIds }) => {
      const access = allow(scope);
      if (!access.ok) return access.reply;
      const reordered = await backend.documentTabReorder({ artifactId, ownerId: access.userId, tabIds });
      if (!reordered.ok) return documentFailure(reordered, artifactId);
      return reply({ artifactId, tabs: reordered.value });
    },
  );
  server.registerTool(
    "document_tab_delete",
    {
      title: "Delete a tab of a Doc",
      description: `Delete one tab of a Doc together with its draft, pending operations and tab-scoped revisions. Returns the artifactId and the deleted tab. Requires ${scope}. Rules: howto topic "structured-docs".`,
      inputSchema: { artifactId: documentIdSchema, tabId: tabIdRequired },
      outputSchema: { artifactId: z.string(), tabId: z.string() },
    },
    async ({ artifactId, tabId }) => {
      const access = allow(scope);
      if (!access.ok) return access.reply;
      const deleted = await backend.documentTabDelete({ artifactId, ownerId: access.userId, tabId });
      if (!deleted.ok) return documentFailure(deleted, artifactId);
      return reply(deleted.value);
    },
  );
}
