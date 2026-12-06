import starlight from "@astrojs/starlight";
import { defineConfig } from "astro/config";

export const sidebar = [
  { label: "Overview", link: "/docs/" },
  { label: "Quickstart", link: "/docs/start/quickstart/" },
  {
    label: "Use Artiflow",
    items: [
      { autogenerate: { directory: "docs/use" } },
      { label: "Artifact types", items: [{ autogenerate: { directory: "docs/artifacts" } }] },
      {
        label: "Guides",
        items: [{ autogenerate: { directory: "docs/guides" } }, { autogenerate: { directory: "docs/connect" } }],
      },
    ],
  },
  {
    label: "Developers",
    items: [
      { label: "How it works", items: [{ autogenerate: { directory: "docs/internals" } }] },
      { label: "Public API", items: [{ autogenerate: { directory: "docs/api" } }] },
    ],
  },
  { label: "Self-hosting", items: [{ autogenerate: { directory: "docs/self-hosting" } }] },
];

export const redirects = {
  "/docs/concepts/artifacts": "/docs/use/how-it-works/",
  "/docs/contributing/development": "/docs/internals/development/",
  "/docs/guides/editing": "/docs/guides/edit-document/",
  "/docs/guides/sharing": "/docs/guides/invite-people/",
  "/docs/guides/tabs-suggestions-pendings": "/docs/guides/tabs/",
  "/docs/reference/api-authentication": "/docs/api/authentication/",
  "/docs/reference/http-api": "/docs/api/http-api/",
  "/docs/reference/mcp-tools": "/docs/api/mcp-tools/",
  "/docs/reference/mcp-transfers": "/docs/api/mcp-transfers/",
  "/docs/reference/limits": "/docs/api/limits/",
  "/docs/reference/configuration": "/docs/self-hosting/configuration/",
  "/docs/reference/console-commands": "/docs/self-hosting/console-commands/",
  "/docs/self-hosting/operations": "/docs/self-hosting/health-and-logs/",
};

export default defineConfig({
  site: "https://artiflow.dev",
  redirects,
  integrations: [
    starlight({
      title: "Artiflow",
      description: "The open, cross-agent artifact library.",
      logo: {
        light: "./src/assets/wordmark-light.svg",
        dark: "./src/assets/wordmark-dark.svg",
        alt: "artiflow",
        replacesTitle: true,
      },
      favicon: "/favicon.svg",
      customCss: ["./src/styles/docs.css"],
      components: { PageTitle: "./src/components/PageTitle.astro" },
      sidebar,
    }),
  ],
});
