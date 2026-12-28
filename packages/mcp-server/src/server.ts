import { McpServer } from "@modelcontextprotocol/server";

import { WRITE_SCOPE } from "@artiflow/mcp-server/constants";
import { MCP_SERVER_INFO, type McpClaims } from "./claims.ts";
import { HOWTO_INSTRUCTIONS } from "./howto-topics.ts";
import type { ArtifactToolOptions } from "./options.ts";
import { ARTIFLOW_SKILLS } from "./skills.ts";
import { registerViewerResource } from "./tools/viewer-resource.ts";
import { registerHowtoTool } from "./tools/howto.ts";
import { registerUploadTools } from "./tools/uploads.ts";
import { registerArtifactTools } from "./tools/artifacts.ts";
import { registerDocCreateTool, registerDocTools } from "./tools/docs.ts";
import { registerGenerationTools } from "./tools/generation.ts";
import { registerDocTabTools } from "./tools/doc-tabs.ts";
import { registerSceneTools } from "./tools/scenes.ts";
import { registerAssetTools } from "./tools/assets.ts";
import { registerCommentTools } from "./tools/comments.ts";
import { toolContextOf } from "./tools/tool-context.ts";

export { ARTIFACT_VIEWER_RESOURCE_URI } from "@artiflow/mcp-server/constants";

export type * from "./options.ts";

export function createArtifactTools(options: ArtifactToolOptions): (claims: McpClaims) => McpServer {
  const scope = options.requireScope ?? WRITE_SCOPE;
  const readScope = options.readScope ?? scope;
  return (claims) => {
    const server = new McpServer(MCP_SERVER_INFO, {
      instructions: HOWTO_INSTRUCTIONS,
      capabilities: { tools: { listChanged: false }, resources: { listChanged: false } },
      extensions: [ARTIFLOW_SKILLS],
    });
    const context = toolContextOf({ server, options, claims, scope, readScope });
    registerViewerResource(context);
    registerHowtoTool(context);
    registerUploadTools(context);
    registerArtifactTools(context);
    registerDocCreateTool(context);
    registerGenerationTools(context);
    registerDocTools(context);
    registerDocTabTools(context);
    registerSceneTools(context);
    registerAssetTools(context);
    registerCommentTools(context);
    return server;
  };
}
