import starlight from "@astrojs/starlight";
import { defineConfig } from "astro/config";
import { sharedHead } from "./src/head-tags.ts";
import { redirects } from "./src/redirects.mjs";

export const sidebar = [
  { label: "Home", link: "/docs/" },
  {
    label: "Use Artiflow",
    items: [
      {
        label: "Start",
        items: [
          { label: "Get started", link: "/docs/use/get-started/" },
          { label: "Join and sign in", link: "/docs/use/join-and-sign-in/" },
          { label: "Connect your agent", link: "/docs/use/connect-your-agent/" },
        ],
      },
      {
        label: "Create",
        items: [
          { label: "Choose what to make", link: "/docs/use/choose-what-to-make/" },
          { label: "Create with your agent", link: "/docs/use/create-with-your-agent/" },
          { label: "Ask your agent for changes", link: "/docs/use/ask-for-changes/" },
          { label: "Pages", link: "/docs/use/pages/" },
          { label: "Docs", link: "/docs/use/docs/" },
          { label: "Designs", link: "/docs/use/designs/" },
          { label: "Decks", link: "/docs/use/decks/" },
        ],
      },
      {
        label: "Edit and present",
        items: [
          { label: "Edit a Doc", link: "/docs/use/edit-a-doc/" },
          { label: "Add tables, images and diagrams", link: "/docs/use/tables-images-diagrams/" },
          { label: "Edit a Design", link: "/docs/use/edit-a-design/" },
          { label: "Present your work", link: "/docs/use/present/" },
          { label: "Undo a mistake or restore a version", link: "/docs/use/restore-a-version/" },
        ],
      },
      {
        label: "Review",
        items: [
          { label: "Comment and get notified", link: "/docs/use/comment/" },
          { label: "Suggest changes to a Doc", link: "/docs/use/suggest-changes/" },
        ],
      },
      {
        label: "Share",
        items: [
          { label: "Share with someone", link: "/docs/use/share-with-someone/" },
          { label: "Share with a public link", link: "/docs/use/public-link/" },
          { label: "Change or stop access", link: "/docs/use/change-access/" },
        ],
      },
      {
        label: "Manage",
        items: [
          { label: "Find your work", link: "/docs/use/find-your-work/" },
          { label: "Download or import files", link: "/docs/use/files/" },
          { label: "Your account", link: "/docs/use/your-account/" },
          { label: "Keyboard shortcuts", link: "/docs/use/shortcuts/" },
        ],
      },
      {
        label: "Help",
        items: [{ label: "Fix a problem", link: "/docs/use/fix-a-problem/" }],
      },
    ],
  },
  {
    label: "Administer Artiflow",
    items: [
      {
        label: "Start",
        items: [
          { label: "Administrator overview", link: "/docs/admin/" },
          { label: "Fix a server or sign-in problem", link: "/docs/admin/fix-a-problem/" },
        ],
      },
      {
        label: "People and sign-in",
        items: [
          { label: "Invite people to Artiflow", link: "/docs/admin/invite-people/" },
          { label: "Manage people", link: "/docs/admin/manage-people/" },
          { label: "Remove someone's access", link: "/docs/admin/remove-access/" },
          { label: "Choose how people sign in", link: "/docs/admin/sign-in-methods/" },
          { label: "Add Google or GitHub sign-in", link: "/docs/admin/google-github/" },
          { label: "Set up single sign-on", link: "/docs/admin/single-sign-on/" },
          { label: "Set up email delivery", link: "/docs/admin/email/" },
        ],
      },
      {
        label: "Run the server",
        items: [
          { label: "Requirements and planning", link: "/docs/admin/requirements/" },
          { label: "Install Artiflow", link: "/docs/admin/install/" },
          { label: "Allow agents to reach your server", link: "/docs/admin/allow-agents/" },
          { label: "Upgrade and roll back", link: "/docs/admin/upgrade/" },
          { label: "Back up, restore and test a restore", link: "/docs/admin/backup-restore/" },
          { label: "Move your files to other storage", link: "/docs/admin/move-storage/" },
          { label: "Check server health", link: "/docs/admin/server-health/" },
          { label: "Recover access", link: "/docs/admin/recover-access/" },
        ],
      },
      {
        label: "Reference",
        items: [
          { label: "Server settings", link: "/docs/admin/settings/" },
          { label: "Server commands", link: "/docs/admin/commands/" },
          { label: "Administrator log events", link: "/docs/admin/log-events/" },
        ],
      },
    ],
  },
  {
    label: "Developers",
    items: [
      {
        label: "Start",
        items: [
          { label: "Developer overview", link: "/docs/developers/" },
          { label: "HTTP quickstart", link: "/docs/developers/http-quickstart/" },
          { label: "MCP quickstart", link: "/docs/developers/mcp-quickstart/" },
          { label: "Authentication", link: "/docs/developers/authentication/" },
        ],
      },
      {
        label: "Integrate",
        items: [
          { label: "Publish from a script", link: "/docs/developers/publish-from-a-script/" },
          { label: "HTTP API reference", link: "/docs/developers/http-api/" },
          { label: "MCP tools: artifacts and uploads", link: "/docs/developers/mcp-tools-artifacts/" },
          { label: "MCP tools: Docs", link: "/docs/developers/mcp-tools-docs/" },
          { label: "MCP tools: Designs and Decks", link: "/docs/developers/mcp-tools-designs/" },
          { label: "MCP tools: comments and notifications", link: "/docs/developers/mcp-tools-comments/" },
          { label: "Responses, errors and version conflicts", link: "/docs/developers/errors/" },
          { label: "Upload large files", link: "/docs/developers/large-files/" },
          { label: "Create step by step", link: "/docs/developers/step-by-step/" },
          { label: "Docs content format", link: "/docs/developers/docs-format/" },
          { label: "Design and Deck scene format", link: "/docs/developers/scene-format/" },
          { label: "Page sandbox", link: "/docs/developers/page-sandbox/" },
          { label: "Embed an artifact", link: "/docs/developers/embed/" },
          { label: "Limits", link: "/docs/developers/limits/" },
          { label: "OpenCode plugin", link: "/docs/developers/opencode-plugin/" },
        ],
      },
      {
        label: "Contribute",
        items: [
          { label: "Set up your environment", link: "/docs/developers/set-up/" },
          { label: "Architecture", link: "/docs/developers/architecture/" },
          { label: "Modules and boundaries", link: "/docs/developers/modules/" },
          { label: "Data model and access", link: "/docs/developers/data-model/" },
          { label: "Inside the Docs engine", link: "/docs/developers/docs-engine/" },
          { label: "Inside the Design and Deck engine", link: "/docs/developers/scene-engine/" },
          { label: "Inside the Page sandbox", link: "/docs/developers/sandbox-engine/" },
          { label: "Test and open a pull request", link: "/docs/developers/testing/" },
          { label: "Write documentation", link: "/docs/developers/write-docs/" },
        ],
      },
    ],
  },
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
      head: sharedHead,
      customCss: ["./src/styles/docs.css"],
      components: { PageTitle: "./src/components/PageTitle.astro" },
      sidebar,
    }),
  ],
});
