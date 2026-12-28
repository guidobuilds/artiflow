import { z } from "zod";
import type { SceneOperation } from "@artiflow/domain/scene-operations";
import { HEX_SHA256, refusal, reply, replyWith } from "@artiflow/mcp-server/constants";
import { sceneApplyInput, sceneOutlineInput, sceneReadInput, sceneSystemInput } from "./scene-inputs.ts";
import { generationBatchOutputSchema } from "./generation-inputs.ts";
import { documentIdSchema, objectRecord } from "./input-values.ts";
import { sceneRefusalOf } from "./refusal-replies.ts";
import { type ToolContext } from "./tool-context.ts";

export function registerSceneTools(context: ToolContext): void {
  const { server, options, scope, readScope, allow, viewerLink } = context;
  const { backend } = options;
  const editedFrameId = (ops: readonly unknown[]): string | undefined => {
    for (const op of ops)
      if (typeof op === "object" && op !== null) {
        const record = op as Record<string, unknown>;
        if (record.op === "edit_artboard" && typeof record.frameId === "string") return record.frameId;
      }
    return undefined;
  };
  server.registerTool(
    "scene_outline",
    {
      title: "Outline a canvas scene",
      annotations: { readOnlyHint: true },
      description: `Return the frame index of one canvas draft: one entry per frame with id, name, node count, bbox and delivery mark, plus pages, guides, version, loose node count and handoff. Requires ${readScope}. Rules: howto topic "scenes".`,
      inputSchema: sceneOutlineInput.shape,
    },
    async ({ artifactId }) => {
      const access = allow(readScope);
      if (!access.ok) return access.reply;
      const outcome = await backend.scene.outline({ artifactId, ownerId: access.userId });
      if (!outcome.ok) return sceneRefusalOf(outcome.refusal);
      return replyWith(objectRecord(outcome.value), {
        external: ["frames[].name", "pages[].name", "delivery.notes"],
      });
    },
  );
  server.registerTool(
    "artifact_get_scene",
    {
      title: "Render a canvas or deck for the host viewer",
      annotations: { readOnlyHint: true },
      description: `Render one canvas or deck's current draft as a complete HTML document, the same the viewer serves: a canvas as one surface with frames and a fit control, a deck as one slide at a time. Requires ${readScope}. Rules: howto topic "scenes".`,
      inputSchema: { artifactId: documentIdSchema },
    },
    async ({ artifactId }) => {
      const access = allow(readScope);
      if (!access.ok) return access.reply;
      const render = options.sceneDocument;
      if (render === undefined) return refusal("unavailable", "scene_document_renderer_unavailable", { artifactId });
      const loaded = await backend.scene.load(access.userId, artifactId);
      if (!loaded.ok) return sceneRefusalOf(loaded.refusal);
      return reply({
        artifactId,
        revisionId: loaded.value.revisionId,
        kind: loaded.value.kind,
        documentHtml: await render({
          artifactId,
          kind: loaded.value.kind,
          scene: loaded.value.scene,
          userId: access.userId,
        }),
      });
    },
  );
  server.registerTool(
    "scene_system",
    {
      title: "Read a canvas design system",
      annotations: { readOnlyHint: true },
      description: `Read one Design's design system: colour, font-size and spacing tokens, the CSS variables the sealed bridge declares, and each component's locators, styles and applying artboards. Requires ${readScope}. Rules: howto topic "design-system".`,
      inputSchema: sceneSystemInput.shape,
    },
    async ({ artifactId }) => {
      const access = allow(readScope);
      if (!access.ok) return access.reply;
      const outcome = await backend.scene.system({ artifactId, ownerId: access.userId });
      if (!outcome.ok) return sceneRefusalOf(outcome.refusal);
      return replyWith(objectRecord(outcome.value), {
        external: ["tokens[].name", "components[].name", "components[].entries[]"],
      });
    },
  );
  server.registerTool(
    "scene_read",
    {
      title: "Read one canvas frame or the canvas level",
      annotations: { readOnlyHint: true },
      description: `Read one frame of a canvas draft — its geometry, nodes and delivery mark — or, without frameId, its loose canvas-level nodes; nodeIds narrows either and includeElements answers an inline artboard's element tree. Requires ${readScope}. Rules: howto topic "scenes".`,
      inputSchema: sceneReadInput.shape,
    },
    async ({ artifactId, frameId, nodeIds, includeHtml, includeElements, elementId }) => {
      const access = allow(readScope);
      if (!access.ok) return access.reply;
      const outcome = await backend.scene.read({
        artifactId,
        ownerId: access.userId,
        frameId,
        nodeIds,
        includeHtml,
        includeElements,
        elementId,
      });
      if (!outcome.ok) return sceneRefusalOf(outcome.refusal);
      return replyWith(objectRecord(outcome.value), {
        external: [
          "frame.name",
          "frame.html",
          "frame.nodes[].text",
          "canvas.nodes[].text",
          "frame.elements.roots[].text",
        ],
      });
    },
  );
  server.registerTool(
    "scene_apply",
    {
      title: "Apply operations to a canvas scene",
      description: `Apply one atomic canvas batch under baseSeq and idempotencyKey: frames, nodes, pages, edit_artboard, delivery, design system and replace_scene. Returns seq, boxes, violations, changed frames and publish state. With generation { sessionId, nextIntent?, close? }: only add_frame on a pending reservation; reply adds stored and generation. Requires ${scope}. Rules: howto topic "scenes".`,
      inputSchema: sceneApplyInput.shape,
      outputSchema: {
        artifactId: z.string(),
        baseSeq: z.number().int(),
        url: z.string().optional(),
        seq: z.number().int(),
        applied: z.number().int(),
        replayed: z.boolean(),
        published: z.boolean(),
        revisionId: z.string().nullable(),
        publishedSeq: z.number().int(),
        publish: z.enum(["published", "pending", "failed"]),
        publishFailure: z.string().nullable(),
        boxes: z.array(
          z.object({
            id: z.string(),
            frameId: z.string(),
            x: z.number(),
            y: z.number(),
            w: z.number(),
            h: z.number(),
          }),
        ),
        violations: z.array(z.looseObject({ reason: z.string(), path: z.string() })),
        frames: z.array(z.object({ id: z.string(), htmlSha256: z.string().regex(HEX_SHA256) })).optional(),
        notices: z.array(z.object({ code: z.string(), ids: z.array(z.string()).optional() })).optional(),
        stored: z.boolean().optional(),
        generation: generationBatchOutputSchema.optional(),
      },
    },
    async (input) => {
      const access = allow(scope);
      if (!access.ok) return access.reply;
      const outcome = await backend.scene.deliver(
        { ownerId: access.userId, authorKind: "agent", authorId: access.userId },
        {
          artifactId: input.artifactId,
          baseSeq: input.baseSeq,
          idempotencyKey: input.idempotencyKey,
          ops: input.ops as SceneOperation[],
          ...(input.generation === undefined ? {} : { generation: input.generation }),
        },
      );
      if (!outcome.ok)
        return sceneRefusalOf(outcome.refusal, {
          tool: "scene_apply",
          request: {
            artifactId: input.artifactId,
            ...(editedFrameId(input.ops) === undefined ? {} : { frameId: editedFrameId(input.ops) }),
          },
        });
      return reply({ ...outcome.value, ...viewerLink(input.artifactId) });
    },
  );
}
