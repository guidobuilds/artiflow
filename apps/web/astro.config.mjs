import starlight from "@astrojs/starlight";
import { defineConfig } from "astro/config";
import { redirects } from "./src/redirects.mjs";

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

export { redirects };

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
