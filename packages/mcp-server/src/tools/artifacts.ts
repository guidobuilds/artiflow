import { z } from "zod";
import { rendersDoc, rendersScene } from "@artiflow/domain/kinds";
import { ARTIFACT_LINK_MAX_LENGTH } from "@artiflow/domain/artifact-link";
import { artifactMetadataSchema, type ArtifactMetadata } from "@artiflow/contracts/artifacts";
import {
  UUID_RE,
  refusal,
  refusalOf,
  replyWith,
  type VersionState,
  versionStateOf as pkgVersionStateOf,
} from "@artiflow/mcp-server/constants";
import { recoveryFor } from "../recovery.ts";
import { objectRecord } from "./input-values.ts";
import { type ToolContext } from "./tool-context.ts";

type DraftVersionState = VersionState;

export function registerArtifactTools(context: ToolContext): void {
  const { server, options, scope, readScope, allow } = context;
  const { backend } = options;
  const { maxArtifactBytes: MAX_ARTIFACT_BYTES } = backend.caps;
  const { selectReadRevision, getRevisionBytes, documentVersion } = backend;
  const versionStateFor = async (
    userId: string,
    artifactId: string,
    content: "draft" | "published",
    tabId?: string,
  ): Promise<DraftVersionState | undefined> => {
    const version = await documentVersion(userId, artifactId, tabId);
    return version.ok ? pkgVersionStateOf({ content, ...version.value }) : undefined;
  };

  server.registerTool(
    "artifact_get",
    {
      title: "Read one artifact revision",
      annotations: { readOnlyHint: true },
      description: `Return one artifact revision as base64: the current revision when revisionId is omitted, or that pinned revision, with kind for routing. metadataOnly answers metadata instead of bytes. Requires ${readScope}. Rules: howto topic "artifacts".`,
      inputSchema: {
        artifactId: z.string().min(1).max(100),
        revisionId: z.string().min(1).max(100).optional(),
        metadataOnly: z.boolean().optional(),
      },
    },
    async (input) => {
      const access = allow(readScope);
      if (!access.ok) return access.reply;
      const row = await selectReadRevision(undefined, access.userId, input.artifactId, input.revisionId);
      if (!row) return refusal("not_found", "artifact_not_visible_to_owner", { artifactId: input.artifactId });
      if (row.deletedAt) return refusal("gone", "artifact_deleted", { artifactId: input.artifactId });
      if (!row.id || !row.sha256 || !row.storageKey || row.revisionNumber === null || row.sizeBytes === null)
        return refusal("not_found", "revision_not_found", { artifactId: input.artifactId });
      const sceneDraft = rendersScene(row.kind);
      const docDraft = rendersDoc(row.kind);
      const drafted = input.revisionId === undefined && (sceneDraft || docDraft);
      if (input.metadataOnly) {
        const metadata: ArtifactMetadata = artifactMetadataSchema.parse({
          artifactId: input.artifactId,
          revisionId: row.id,
          revisionNumber: row.revisionNumber,
          kind: row.kind,
          sha256: row.sha256,
          sizeBytes: row.sizeBytes,
          title: row.title,
        });
        const version = drafted ? await versionStateFor(access.userId, input.artifactId, "published") : undefined;
        return replyWith(objectRecord(metadata), {
          external: ["title"],
          ...(version === undefined ? {} : { version }),
        });
      }
      const read = await getRevisionBytes({ storageKey: row.storageKey as string, maxBytes: MAX_ARTIFACT_BYTES });
      if (!read.ok) return refusalOf(read);
      const envelope = {
        artifactId: input.artifactId,
        revisionId: row.id,
        kind: row.kind,
        sha256: row.sha256,
        sizeBytes: read.value.sizeBytes,
        contentBase64: Buffer.from(read.value.bytes).toString("base64"),
      };
      const version = drafted ? await versionStateFor(access.userId, input.artifactId, "published") : undefined;
      if (docDraft && options.docDocument !== undefined) {
        const documentHtml = await options.docDocument({
          text: Buffer.from(read.value.bytes).toString("utf8"),
          revisionNumber: row.revisionNumber,
          sha256: row.sha256,
        });
        return replyWith(
          { ...envelope, title: row.title, revisionNumber: row.revisionNumber, documentHtml },
          { external: ["contentBase64", "documentHtml"], ...(version === undefined ? {} : { version }) },
        );
      }
      if (!drafted) return { content: [{ type: "text", text: JSON.stringify(envelope) }] };
      return replyWith(envelope, { external: ["contentBase64"], ...(version === undefined ? {} : { version }) });
    },
  );

  server.registerTool(
    "artifact_resolve_link",
    {
      title: "Resume an artifact from its link",
      annotations: { readOnlyHint: true },
      description: `Turn a pasted viewer link into a reference: the artifact, pinned revision, artboard and page, reporting missing ones. link accepts an absolute URL or the /artifact/<id> path with its query. Requires ${readScope}. Rules: howto topic "artifacts".`,
      inputSchema: {
        link: z.string().min(1).max(ARTIFACT_LINK_MAX_LENGTH),
      },
    },
    async (input) => {
      const access = allow(readScope);
      if (!access.ok) return access.reply;
      const outcome = await backend.resolveLink({
        link: input.link,
        ownerId: access.userId,
        viewerUrl: options.viewerUrl,
      });
      if (!outcome.ok) {
        const { error, message, ...extra } = outcome.refusal;
        return refusal(error, message, extra, recoveryFor("artifact_resolve_link", { error }, { artifactId: "" }));
      }
      return replyWith(objectRecord(outcome.value), {
        external: ["title", "target.frame.name", "target.page.name"],
      });
    },
  );

  server.registerTool(
    "artifact_update_metadata",
    {
      title: "Rename an artifact",
      description: `Rename one artifact without creating a revision; expectedRevisionId refuses a concurrent commit. Returns title, pointer and revision count. Requires ${scope}. Rules: howto topic "artifacts".`,
      inputSchema: {
        artifactId: z.string().min(1).max(100),
        title: z.string().min(1).max(200),
        expectedRevisionId: z.string().min(1).max(100).optional(),
      },
    },
    async (input) => {
      const access = allow(scope);
      if (!access.ok) return access.reply;
      if (!UUID_RE.test(input.artifactId))
        return refusal("invalid_artifact_id", "artifactId must be a canonical lowercase uuid (8-4-4-4-12 hex)");
      if (input.title.trim().length === 0)
        return refusal("invalid_title", "title must contain at least one non-whitespace character");
      const result = await backend.renameArtifact({
        artifactId: input.artifactId,
        ownerId: access.userId,
        title: input.title,
        expectedRevisionId: input.expectedRevisionId ?? null,
      });
      if (!result.ok)
        return refusal(
          result.kind,
          result.reason,
          result.currentRevisionId ? { currentRevisionId: result.currentRevisionId } : {},
        );
      return replyWith(objectRecord(result.value), { external: ["title"] });
    },
  );
}
