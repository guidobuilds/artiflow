import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { Associations } from "./associations.ts";
import {
  ArtifactRefusal,
  type AddCommentInput,
  type ArtifactApi,
  type CommentReferenceInput,
  type DocumentApplyInput,
  type DocV2ApplyInput,
  type DocV2ReadInput,
  type EditLinesInput,
  type GenerationGetInput,
  type GenerationStartInput,
  type GenerationUpdateInput,
  type MarkdownInput,
  type ReplyCommentInput,
  type ResolveLinkInput,
  type SceneApplyInput,
  type SceneOutlineInput,
  type SceneReadInput,
  type WriteInput,
} from "./api.ts";
import {
  documentApplyRequestFragment,
  generationStartInputFragment,
  generationUpdateInputFragment,
  type GenerationJsonObject,
} from "@artiflow/mcp-server/generation-tools";
import { fileKind } from "./write-kind.ts";

interface ToolContext {
  sessionID: string;
  signal: AbortSignal;
}
interface Caller {
  api<T>(operation: (api: ArtifactApi) => Promise<T>, signal?: AbortSignal, requiredScope?: string): Promise<T>;
}

const REQUIRED_SCOPE: Record<string, string> = {
  add_comment: "comments:write",
  reply_comment: "comments:write",
  resolve_comment: "comments:write",
  unresolve_comment: "comments:write",
  document_v2_read: "artifacts:read",
  document_v2_apply: "artifacts:write",
};

export async function executeArtifactTool(
  name: string,
  input: unknown,
  context: ToolContext,
  auth: Caller,
  associations: Associations,
) {
  if (name === "write_file") {
    const { path, ...args } = input as { path: string; kind?: string };
    const absolute = resolve(process.cwd(), path);
    let bytes: Buffer;
    try {
      bytes = await readFile(absolute);
    } catch (error) {
      const code = error instanceof Error && "code" in error ? error.code : undefined;
      if (code === "ENOENT") throw new Error(`Artiflow write_file: file not found: ${absolute}`);
      throw new Error(`Artiflow write_file: cannot read file: ${absolute}`, { cause: error });
    }
    const text = bytes.toString("utf8");
    if (!Buffer.from(text, "utf8").equals(bytes))
      throw new Error(`Artiflow write_file: file is not valid UTF-8: ${absolute}`);
    const kind = args.kind ?? fileKind(absolute);
    input = { ...args, text, kind };
    name = "write";
  }
  let result: unknown;
  try {
    result = await auth.api((api) => dispatch(name, input, api), context.signal, REQUIRED_SCOPE[name]);
  } catch (error) {
    if (error instanceof ArtifactRefusal) return { content: JSON.stringify(error.body) };
    throw error;
  }
  await associations.record(name, context.sessionID, input, result);
  return { content: JSON.stringify(result) };
}

function dispatch(name: string, input: unknown, api: ArtifactApi): Promise<unknown> {
  switch (name) {
    case "get":
      return api.get(input as { artifactId: string; revisionId?: string });
    case "get_markdown":
      return api.getMarkdown(input as MarkdownInput);
    case "edit_lines":
      return api.editLines(input as EditLinesInput);
    case "list_comments":
      return api.listComments(input as { artifactId: string });
    case "generation_start":
      return api.generationStart(input as GenerationStartInput);
    case "generation_get":
      return api.generationGet(input as GenerationGetInput);
    case "generation_update":
      return api.generationUpdate(input as GenerationUpdateInput);
    case "document_apply":
      return api.documentApply(input as DocumentApplyInput);
    case "document_v2_read":
      return api.docV2Read(input as DocV2ReadInput);
    case "document_v2_apply":
      return api.docV2Apply(input as DocV2ApplyInput);
    case "scene_outline":
      return api.sceneOutline(input as SceneOutlineInput);
    case "scene_read":
      return api.sceneRead(input as SceneReadInput);
    case "scene_system":
      return api.sceneSystem(input as { artifactId: string });
    case "scene_apply":
      return api.sceneApply(input as SceneApplyInput);
    case "add_comment":
      return api.addComment(input as AddCommentInput);
    case "reply_comment":
      return api.replyComment(input as ReplyCommentInput);
    case "resolve_comment":
      return api.setCommentResolved({ ...(input as CommentReferenceInput), resolved: true });
    case "unresolve_comment":
      return api.setCommentResolved({ ...(input as CommentReferenceInput), resolved: false });
    case "resolve_link":
      return api.resolveLink(input as ResolveLinkInput);
    case "write":
      return api.write(input as WriteInput);
    default:
      throw new Error(`Artiflow unknown tool: ${name}`);
  }
}

const artifactTargetProperties = {
  artifactId: { type: "string", minLength: 1, maxLength: 100 },
  tabId: { type: "string", pattern: "^[a-z0-9][a-z0-9_-]{0,31}$" },
};

export const generationStartInputSchema: GenerationJsonObject = generationStartInputFragment;

export const generationGetInputSchema: GenerationJsonObject = {
  type: "object",
  properties: artifactTargetProperties,
  required: ["artifactId"],
};

export const generationUpdateInputSchema: GenerationJsonObject = {
  type: "object",
  properties: {
    ...generationUpdateInputFragment.properties,
    artifactId: artifactTargetProperties.artifactId,
    tabId: artifactTargetProperties.tabId,
  },
  required: ["artifactId", ...generationUpdateInputFragment.required.filter((name) => name !== "artifactId")],
};

export const documentApplyInputSchema: GenerationJsonObject = {
  type: "object",
  properties: { artifactId: artifactTargetProperties.artifactId, ...documentApplyRequestFragment.properties },
  required: ["artifactId", ...documentApplyRequestFragment.required],
};

export { ARTIFACT_TOOL_NAMES } from "@artiflow/contracts/artifacts";
export { docV2ApplyInputSchema, docV2ReadInputSchema } from "@artiflow/mcp-server/doc-v2-tools";
export { sceneApplyInputSchema, sceneOutlineInputSchema, sceneReadInputSchema } from "@artiflow/mcp-server/scene-tools";
export { commentAnchorJsonSchema } from "@artiflow/mcp-server/comment-tools";
export { COMMENT_ANCHOR_KINDS } from "@artiflow/contracts/comments";
