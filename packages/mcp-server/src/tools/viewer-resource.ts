import { ARTIFACT_VIEWER_RESOURCE_URI, VIEWER_RESOURCE_MIME } from "@artiflow/mcp-server/constants";
import type { ToolContext } from "./tool-context.ts";

export function registerViewerResource(context: ToolContext): void {
  const { server, options } = context;
  server.registerResource(
    "artifact-viewer",
    ARTIFACT_VIEWER_RESOURCE_URI,
    {
      title: "Artiflow viewer",
      description: "Inline preview of one Artiflow artifact, rendered by MCP Apps hosts after artifact_commit.",
      mimeType: VIEWER_RESOURCE_MIME,
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: VIEWER_RESOURCE_MIME,
          text: options.viewerHtml(),
          _meta: { ui: { csp: { connectDomains: [], frameDomains: ["blob:"] }, prefersBorder: false } },
        },
      ],
    }),
  );
}
