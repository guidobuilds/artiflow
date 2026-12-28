import { z } from "zod";
import { docNodeOwnerMap } from "@artiflow/domain/doc-navigation";
import type { DocReadingLinkDecision, DocReadingRefDecision } from "@artiflow/domain/doc-render";
import { documentExportExtension, documentExportFormatSchema, documentExportMime } from "@artiflow/contracts/document";
import {
  docImageDigests,
  renderDocDocx,
  renderDocExportHtml,
  renderDocMarkdown,
  renderDocPlainText,
  selectDocState,
} from "@artiflow/domain/doc-export";
import { digestOf, refusal, reply, replyWith, type ToolReply } from "@artiflow/mcp-server/constants";
import {
  docApplyInput,
  docDecideInput,
  docHistoryInput,
  docReadInput,
  docRestoreInput,
  docSuggestInput,
  docSuggestionsInput,
  docVersionCreateInput,
} from "./doc-inputs.ts";
import type { DocRefusalBody } from "@artiflow/domain/doc-handlers";
import { recoveryFor, type RecoveryRequest } from "../recovery.ts";
import type { DocumentPdfImageResolver } from "../options.ts";
import { documentIdSchema, tabIdSchema } from "./input-values.ts";
import { documentFailure } from "./refusal-replies.ts";
import { type ToolContext } from "./tool-context.ts";

const exportFileStem = (title: string): string => {
  const stem = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
  return stem.length === 0 ? "document" : stem;
};

export function registerDocCreateTool(context: ToolContext): void {
  const { server, options, scope, allow } = context;
  const { backend } = options;
  server.registerTool(
    "document_create",
    {
      title: "Create a Doc",
      description: `Create a structured Doc directly (imports and explicit creation). Provide title and optional markdown source, or format/filename to import Markdown, TXT, sanitized HTML or CSV into a structured draft. For a NEW Doc built progressively use artifact_generation_start. Returns artifactId, revisionId, tabId, seq and document identity. Requires ${scope}. Rules: howto topic "structured-docs".`,
      inputSchema: {
        title: z.string().min(1).max(200),
        markdown: z.string().optional(),
        format: z.enum(["markdown", "text", "html", "csv"]).optional(),
        filename: z.string().optional(),
      },
    },
    async (input) => {
      const access = allow(scope);
      if (!access.ok) return access.reply;
      if (backend.docCreate === undefined) return refusal("unavailable", "doc_backend_unavailable");
      if ((input.format !== undefined || input.filename !== undefined) && input.markdown === undefined)
        return refusal("validation", "markdown_required");
      if (input.markdown !== undefined && input.format !== undefined && input.format !== "markdown")
        return refusal("validation", "format_requires_markdown");
      const created = await backend.docCreate({
        ownerId: access.userId,
        title: input.title,
        ...(input.markdown === undefined ? {} : { markdown: input.markdown }),
        ...(input.format === undefined ? {} : { format: input.format }),
        ...(input.filename === undefined ? {} : { filename: input.filename }),
      });
      if (!created.ok) return documentFailure(created);
      return replyWith(created.value, { external: ["state"] });
    },
  );
}

export function registerDocTools(context: ToolContext): void {
  const { server, options, claims, scope, readScope, allow } = context;
  const { backend } = options;
  const { maxArtifactBytes: MAX_ARTIFACT_BYTES } = backend.caps;
  const docRefusalReply = (body: DocRefusalBody, context?: { tool: string; request: RecoveryRequest }): ToolReply => {
    const { error, message, ...extra } = body;
    return refusal(
      error,
      message,
      extra,
      context === undefined ? undefined : recoveryFor(context.tool, { error, message, ...extra }, context.request),
    );
  };
  server.registerTool(
    "document_read",
    {
      title: "Read structured Docs content",
      annotations: { readOnlyHint: true },
      description: `Read Docs: outline, nodes or markdown. Requires ${readScope}. Rules: howto topic "structured-docs".`,
      inputSchema: docReadInput.shape,
    },
    async (input) => {
      const access = allow(readScope);
      if (!access.ok) return access.reply;
      if (options.docRead === undefined)
        return refusal("unavailable", "doc_backend_unavailable", { artifactId: input.artifactId });
      const outcome = await options.docRead({
        ...input,
        caller: { userId: access.userId, scopes: claims.scopes },
      });
      if (!outcome.ok) return docRefusalReply(outcome.refusal);
      return replyWith(outcome.value, {
        external: ["blocks[].textPreview", "entries[].text", "entries[].plainText", "markdown"],
      });
    },
  );
  server.registerTool(
    "document_apply",
    {
      title: "Edit a Docs draft granularly",
      description: `Atomic Docs edit: B2/markdown ops, guards, replay. Requires ${scope}. Rules: howto topic "structured-docs".`,
      inputSchema: docApplyInput.shape,
    },
    async (input) => {
      const access = allow(scope);
      if (!access.ok) return access.reply;
      if (options.docApply === undefined)
        return refusal("unavailable", "doc_write_transport_required", {
          artifactId: input.artifactId,
          tabId: input.tabId ?? "main",
        });
      const outcome = await options.docApply({
        ...input,
        caller: { userId: access.userId, scopes: claims.scopes },
      });
      if (!outcome.ok)
        return docRefusalReply(outcome.refusal, {
          tool: "document_apply",
          request: {
            artifactId: input.artifactId,
            ...(input.tabId === undefined ? {} : { tabId: input.tabId }),
          },
        });
      return reply(outcome.value);
    },
  );
  server.registerTool(
    "document_history",
    {
      title: "Read Docs version and protection history",
      annotations: { readOnlyHint: true },
      description: `Docs version history. Requires ${readScope}. Rules: howto topic "structured-docs".`,
      inputSchema: docHistoryInput.shape,
    },
    async (input) => {
      const access = allow(readScope);
      if (!access.ok) return access.reply;
      if (options.docHistory === undefined)
        return refusal("unavailable", "doc_history_unavailable", { artifactId: input.artifactId });
      const outcome = await options.docHistory.list({
        ...input,
        caller: { userId: access.userId, scopes: claims.scopes },
      });
      if (!outcome.ok) return docRefusalReply(outcome.refusal);
      const payload: Record<string, unknown> = { ...outcome.value };
      return replyWith(payload, {
        external: [
          "entries[].name",
          "entries[].actor.authorName",
          "version.name",
          "version.actor.authorName",
          "version.tabs[].state.doc",
        ],
      });
    },
  );
  server.registerTool(
    "document_version_create",
    {
      title: "Save a named Docs version",
      description: `Save a named Docs version. Requires ${scope}. Rules: howto topic "structured-docs".`,
      inputSchema: docVersionCreateInput.shape,
    },
    async (input) => {
      const access = allow(scope);
      if (!access.ok) return access.reply;
      if (options.docHistory === undefined)
        return refusal("unavailable", "doc_history_unavailable", { artifactId: input.artifactId });
      const outcome = await options.docHistory.createVersion({
        ...input,
        caller: { userId: access.userId, scopes: claims.scopes },
      });
      if (!outcome.ok) return docRefusalReply(outcome.refusal);
      return reply(outcome.value);
    },
  );
  server.registerTool(
    "document_restore",
    {
      title: "Restore or copy a Docs version scope",
      description: `Restore a Docs version scope. Requires ${scope}. Rules: howto topic "structured-docs".`,
      inputSchema: docRestoreInput.shape,
    },
    async (input) => {
      const access = allow(scope);
      if (!access.ok) return access.reply;
      if (options.docHistory === undefined)
        return refusal("unavailable", "doc_history_unavailable", { artifactId: input.artifactId });
      const outcome = await options.docHistory.restore({
        ...input,
        caller: { userId: access.userId, scopes: claims.scopes },
      });
      if (!outcome.ok) return docRefusalReply(outcome.refusal);
      return reply(outcome.value);
    },
  );
  server.registerTool(
    "document_suggest",
    {
      title: "Propose granular operations on a Docs draft",
      description: `Store a Docs suggestion: guarded B2 text, attribute, structure and table ops. Requires ${scope}. Rules: howto topic "structured-docs".`,
      inputSchema: docSuggestInput.shape,
    },
    async (input) => {
      const access = allow(scope);
      if (!access.ok) return access.reply;
      if (options.docSuggestions === undefined)
        return refusal("unavailable", "doc_suggestions_unavailable", { artifactId: input.artifactId });
      const outcome = await options.docSuggestions.create({
        ...input,
        caller: { userId: access.userId, scopes: claims.scopes },
      });
      if (!outcome.ok) return docRefusalReply(outcome.refusal);
      return replyWith(outcome.value, {
        external: [
          "author.authorName",
          "original[].text",
          "proposed[].text",
          "current[].text",
          "decidedAuthor.authorName",
        ],
      });
    },
  );
  server.registerTool(
    "document_suggestions",
    {
      title: "List Docs suggestions and grouped review views",
      annotations: { readOnlyHint: true },
      description: `List Docs suggestions with previews, divergence and groups by block, section, category, author or intervention. Requires ${readScope}. Rules: howto topic "structured-docs".`,
      inputSchema: docSuggestionsInput.shape,
    },
    async (input) => {
      const access = allow(readScope);
      if (!access.ok) return access.reply;
      if (options.docSuggestions === undefined)
        return refusal("unavailable", "doc_suggestions_unavailable", { artifactId: input.artifactId });
      const outcome = await options.docSuggestions.list({
        ...input,
        caller: { userId: access.userId, scopes: claims.scopes },
      });
      if (!outcome.ok) return docRefusalReply(outcome.refusal);
      return replyWith(outcome.value, {
        external: [
          "suggestions[].author.authorName",
          "suggestions[].original[].text",
          "suggestions[].proposed[].text",
          "suggestions[].current[].text",
          "suggestions[].decidedAuthor.authorName",
        ],
      });
    },
  );
  server.registerTool(
    "document_decide",
    {
      title: "Accept, reject or withdraw a Docs suggestion or group",
      description: `Accept, reject or withdraw one Docs suggestion or group atomically; accept applies guarded ops; idempotencyKey replays safely. Requires ${scope}. Rules: howto topic "structured-docs".`,
      inputSchema: docDecideInput.shape,
    },
    async (input) => {
      const access = allow(scope);
      if (!access.ok) return access.reply;
      if (options.docSuggestions === undefined)
        return refusal("unavailable", "doc_suggestions_unavailable", { artifactId: input.artifactId });
      const outcome = await options.docSuggestions.decide({
        ...input,
        caller: { userId: access.userId, scopes: claims.scopes },
      });
      if (!outcome.ok)
        return docRefusalReply(outcome.refusal, {
          tool: "document_suggestions",
          request: {
            artifactId: input.artifactId,
            ...(input.tabId === undefined ? {} : { tabId: input.tabId }),
            ...(input.suggestionId === undefined ? {} : { suggestionId: input.suggestionId }),
          },
        });
      return reply(outcome.value);
    },
  );
  server.registerTool(
    "document_publish",
    {
      title: "Publish a Doc",
      description: `Snapshot one Doc draft and move the published pointer to it in one transaction, so the viewer and public links serve recent edits. Returns revisionId and the covered seqFrom through seqTo. Requires ${scope}. Rules: howto topic "structured-docs".`,
      inputSchema: { artifactId: documentIdSchema, tabId: tabIdSchema },
      outputSchema: {
        artifactId: z.string(),
        tabId: z.string(),
        revisionId: z.string(),
        revisionNumber: z.number().int(),
        seqFrom: z.number().int(),
        seqTo: z.number().int(),
      },
    },
    async ({ artifactId, tabId }) => {
      const access = allow(scope);
      if (!access.ok) return access.reply;
      const published = await backend.documentPublish(access.userId, artifactId, tabId);
      if (!published.ok) return documentFailure(published, artifactId);
      return reply({ ...published.value, tabId: tabId ?? "main" });
    },
  );
  server.registerTool(
    "document_export",
    {
      title: "Export a Doc as a file",
      annotations: { readOnlyHint: true },
      description: `Hand back one Doc's current draft as a file: markdown, text, html, docx or pdf. Returns file name, mime type, byte count, sha256 and base64 bytes. Requires ${readScope}. Rules: howto topic "structured-docs".`,
      inputSchema: {
        artifactId: documentIdSchema,
        tabId: tabIdSchema,
        format: documentExportFormatSchema,
        selection: z.array(z.string().min(1).max(128)).min(1).max(1_000).optional(),
      },
    },
    async ({ artifactId, tabId, format, selection }) => {
      const access = allow(readScope);
      if (!access.ok) return access.reply;
      const source = await backend.docExportSource(access.userId, artifactId, tabId);
      if (!source.ok) return documentFailure(source, artifactId);
      const title = source.value.title ?? "document";
      const selected =
        selection === undefined
          ? { ok: true as const, value: source.value.doc }
          : selectDocState(source.value.doc, selection);
      if (!selected.ok) return refusal("validation", selected.reason, { artifactId });
      const doc = selected.value;
      const images = new Map<string, string>();
      if ((format === "pdf" || format === "html") && options.documentExportImages !== undefined) {
        const digests = [...docImageDigests(doc)];
        if (digests.length > 0) {
          const resolved = await options.documentExportImages({
            userId: access.userId,
            artifactId,
            digests,
          });
          for (const [sha256, src] of resolved) images.set(sha256, src);
        }
      }
      const resolveImage: DocumentPdfImageResolver = (image) => {
        const src = images.get(image.sha256);
        return src === undefined ? { kind: "unavailable" } : { kind: "authorized", src };
      };
      const selectedTab = tabId ?? "main";
      const sourceTabs = source.value.tabs;
      const allowedTabIds = source.value.allowedTabIds ?? sourceTabs?.map((entry) => entry.tabId);
      const owners =
        sourceTabs === undefined || allowedTabIds === undefined ? null : docNodeOwnerMap(sourceTabs, { allowedTabIds });
      const resolveInternalRef =
        owners === null
          ? undefined
          : (ref: { nodeId: string; targetNodeId: string; label: string }): DocReadingRefDecision => {
              const owner = owners.get(ref.targetNodeId);
              if (owner === undefined) return { kind: "out-of-scope" };
              if (owner === selectedTab) return { kind: "link", href: `#${ref.targetNodeId}` };
              return { kind: "plain" };
            };
      const resolveLink =
        owners === null
          ? undefined
          : (linkRef: { href: string; title: string | null; text: string }): DocReadingLinkDecision => {
              if (!linkRef.href.startsWith("#n_")) return { kind: "link" };
              const target = linkRef.href.slice(1);
              const owner = owners.get(target);
              if (owner === undefined) return { kind: "plain" };
              if (owner === selectedTab) return { kind: "link", href: `#${target}` };
              return { kind: "plain" };
            };
      const renderOptions = {
        tabId: selectedTab,
        ...(sourceTabs === undefined ? {} : { tabs: sourceTabs }),
        ...(allowedTabIds === undefined ? {} : { allowedTabIds }),
        ...(resolveInternalRef === undefined ? {} : { resolveInternalRef }),
        ...(resolveLink === undefined ? {} : { resolveLink }),
      };
      let bytes: Uint8Array;
      if (format === "pdf") {
        if (options.documentPdf === undefined) return refusal("unavailable", "pdf_print_service_unavailable");
        const rendered = await options.documentPdf({
          text: source.value.text,
          title,
          tabId: selectedTab,
          doc,
          resolveImage,
          ...(sourceTabs === undefined ? {} : { tabs: sourceTabs }),
          ...(allowedTabIds === undefined ? {} : { allowedTabIds }),
          ...(resolveInternalRef === undefined ? {} : { resolveInternalRef }),
          ...(resolveLink === undefined ? {} : { resolveLink }),
        });
        if (!rendered.ok)
          return refusal(rendered.error, rendered.reason, rendered.detail === undefined ? {} : rendered.detail);
        bytes = rendered.pdf;
      } else if (format === "markdown") {
        bytes = new TextEncoder().encode(renderDocMarkdown(doc, renderOptions));
      } else if (format === "text") {
        bytes = new TextEncoder().encode(renderDocPlainText(doc, renderOptions));
      } else if (format === "docx") {
        bytes = await renderDocDocx(doc, renderOptions);
      } else {
        const rendered = renderDocExportHtml(doc, { title, ...renderOptions, resolveImage });
        if (!rendered.ok) return refusal("validation", rendered.reason, { artifactId });
        bytes = new TextEncoder().encode(rendered.html);
      }
      if (bytes.length > MAX_ARTIFACT_BYTES)
        return refusal("too_large", "exported_document_exceeds_the_artifact_cap", {
          artifactId,
          maxBytes: MAX_ARTIFACT_BYTES,
          observedBytes: bytes.length,
        });
      return replyWith(
        {
          artifactId,
          tabId: tabId ?? "main",
          name: `${exportFileStem(title)}.${documentExportExtension[format]}`,
          mime: documentExportMime[format],
          format,
          bytes: bytes.length,
          sha256: digestOf(bytes),
          bytesBase64: Buffer.from(bytes).toString("base64"),
          notes: [],
        },
        { external: ["name", "bytesBase64"] },
      );
    },
  );
}
