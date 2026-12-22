import { z } from "zod";
import { refusal, reply, type ToolReply } from "@artiflow/mcp-server/constants";
import type { DocumentRefusal } from "./refusal-replies.ts";
import type { ToolContext } from "./tool-context.ts";
import {
  editAnnounceInputSchema,
  editAnnounceOutputSchema,
  generationGetInputSchema,
  generationSnapshotOutputSchema,
  generationStartInputSchema,
  generationUpdateInputSchema,
} from "./generation-inputs.ts";

export function registerGenerationTools(context: ToolContext): void {
  const { server, options, claims, scope, readScope, allow, viewerLink } = context;
  const { generation, editAnnounce } = options.backend;
  const generationRefusal = (failure: DocumentRefusal): ToolReply => {
    const detail: Record<string, unknown> = {};
    if (failure.currentSeq !== undefined) detail.currentSeq = failure.currentSeq;
    if (failure.opIndex !== undefined) detail.opIndex = failure.opIndex;
    if (failure.blockId !== undefined) detail.blockId = failure.blockId;
    if (failure.currentHash !== undefined) detail.currentHash = failure.currentHash;
    if (failure.currentRev !== undefined) detail.currentRev = failure.currentRev;
    if (failure.reservationId !== undefined) detail.reservationId = failure.reservationId;
    if (failure.unavailable !== undefined) detail.unavailable = failure.unavailable;
    if (failure.remaining !== undefined) detail.remaining = failure.remaining;
    if (failure.generation !== undefined) detail.generation = failure.generation;
    if (failure.replayed !== undefined) detail.replayed = failure.replayed;
    if (failure.retryable !== undefined) detail.retryable = failure.retryable;
    if (failure.currentProgressSeq !== undefined) detail.currentProgressSeq = failure.currentProgressSeq;
    if (failure.status !== undefined) detail.status = failure.status;
    if (failure.projection !== undefined) detail.projection = failure.projection;
    if (failure.formatVersion !== undefined) detail.formatVersion = failure.formatVersion;
    if (failure.expectedFormatVersion !== undefined) detail.expectedFormatVersion = failure.expectedFormatVersion;
    if (failure.actualFormatVersion !== undefined) detail.actualFormatVersion = failure.actualFormatVersion;
    const error = failure.kind === "operation_rejected" ? "invalid_operation" : failure.kind;
    return refusal(error, failure.reason, detail);
  };
  const generationTargetOfInput = (input: {
    sessionId?: string;
    artifactId?: string;
    tabId?: string;
  }):
    | { ok: true; fields: { sessionId?: string; artifactId?: string; tabId?: string } }
    | { ok: false; reply: ToolReply } => {
    const hasSession = typeof input.sessionId === "string" && input.sessionId.length > 0;
    const hasArtifact = typeof input.artifactId === "string" && input.artifactId.length > 0;
    if (hasSession && hasArtifact) return { ok: false, reply: refusal("validation", "generation_target_ambiguous") };
    if (hasSession) return { ok: true, fields: { sessionId: input.sessionId as string } };
    if (hasArtifact)
      return {
        ok: true,
        fields: {
          artifactId: input.artifactId as string,
          ...(input.tabId === undefined ? {} : { tabId: input.tabId }),
        },
      };
    return { ok: false, reply: refusal("validation", "generation_target_required") };
  };
  const generationSnapshotWithUrlSchema = generationSnapshotOutputSchema.extend({
    url: z.string().optional(),
  });
  server.registerTool(
    "artifact_generation_start",
    {
      title: "Start a progressive artifact generation session",
      description: `FIRST call for a NEW Doc or Design, BEFORE drafting or research: creates the artifact, first revision, draft at seq 0 and pending reservations from title, kind ("doc" default or "canvas"), idempotencyKey and outline labels (omit outline if unknown, append later). Returns artifactId, sessionId, draftSeq, reservations, url; apply increments with document_apply or scene_apply. Open the canonical url once unless the client already opened it; if unable, show the clickable link. Requires ${scope}. Rules: howto topic "progressive".`,
      inputSchema: generationStartInputSchema.shape,
      outputSchema: generationSnapshotWithUrlSchema.shape,
    },
    async (input) => {
      const access = allow(scope);
      if (!access.ok) return access.reply;
      if (generation === undefined) return refusal("unavailable", "generation_backend_unavailable");
      const started = await generation.start({
        ownerId: access.userId,
        title: input.title,
        ...(input.kind === undefined ? {} : { kind: input.kind }),
        ...(input.outline === undefined ? {} : { outline: input.outline }),
        idempotencyKey: input.idempotencyKey,
      });
      if (!started.ok) return generationRefusal(started);
      return reply({ ...started.value, ...viewerLink(started.value.artifactId) });
    },
  );
  server.registerTool(
    "artifact_generation_get",
    {
      title: "Read a generation session",
      annotations: { readOnlyHint: true },
      description: `Read one progressive session by artifactId or sessionId (one; tabId optional): returns status, activity, currentIntent, progressSeq, shareableSeq, reservations, draftSeq and url. Reading marks pending reservations with deleted or edited placeholders withdrawn; closed ones never revive. Requires ${readScope}. Rules: howto topic "progressive".`,
      inputSchema: generationGetInputSchema.shape,
      outputSchema: generationSnapshotWithUrlSchema.shape,
    },
    async (input) => {
      const access = allow(readScope);
      if (!access.ok) return access.reply;
      if (generation === undefined) return refusal("unavailable", "generation_backend_unavailable");
      const target = generationTargetOfInput(input);
      if (!target.ok) return target.reply;
      const read = await generation.get({ ownerId: access.userId, ...target.fields });
      if (!read.ok) return generationRefusal(read);
      return reply({ ...read.value, ...viewerLink(read.value.artifactId) });
    },
  );
  server.registerTool(
    "artifact_generation_update",
    {
      title: "Update a generation session",
      description: `Update a progressive session (activity, intent, reservations, lifecycle) by artifactId or sessionId with idempotencyKey. Requires ${scope}. Rules: howto topic "progressive".`,
      inputSchema: generationUpdateInputSchema.shape,
      outputSchema: generationSnapshotOutputSchema.extend({
        url: z.string().optional(),
        replayed: z.boolean(),
        reservationsAdded: z.array(z.record(z.string(), z.unknown())),
        reservationsWithdrawn: z.array(z.string()),
      }).shape,
    },
    async (input) => {
      const access = allow(scope);
      if (!access.ok) return access.reply;
      if (generation === undefined) return refusal("unavailable", "generation_backend_unavailable");
      const target = generationTargetOfInput(input);
      if (!target.ok) return target.reply;
      const updated = await generation.update({
        ownerId: access.userId,
        ...target.fields,
        idempotencyKey: input.idempotencyKey,
        scopes: claims.scopes,
        channel: "mcp",
        ...(input.expectedProgressSeq === undefined ? {} : { expectedProgressSeq: input.expectedProgressSeq }),
        mutation: input.mutation,
      });
      if (!updated.ok) return generationRefusal(updated);
      return reply({ ...updated.value, ...viewerLink(updated.value.artifactId) });
    },
  );
  server.registerTool(
    "artifact_edit_announce",
    {
      title: "Announce where the agent is about to write",
      description: `Announce an agent write in an existing Doc or Design: target block ids for a Doc or frames for a Design. Returns announcementId that expires in 30s and clears when the batch applies. Requires ${scope}. Rules: howto topic "workflow".`,
      inputSchema: editAnnounceInputSchema.shape,
      outputSchema: editAnnounceOutputSchema.shape,
    },
    async (input) => {
      const access = allow(scope);
      if (!access.ok) return access.reply;
      if (editAnnounce === undefined) return refusal("unavailable", "edit_announce_backend_unavailable");
      const announced = await editAnnounce({
        ownerId: access.userId,
        artifactId: input.artifactId,
        ...(input.tabId === undefined ? {} : { tabId: input.tabId }),
        target: input.target,
      });
      if (!announced.ok) return generationRefusal(announced);
      return reply(announced.value);
    },
  );
}
