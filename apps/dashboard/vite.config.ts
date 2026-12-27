import { fileURLToPath, URL } from "node:url";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { retouche } from "retouche-dev/vite";
import { defineConfig, loadEnv, type ConfigEnv, type Plugin } from "vite";

const apiTarget = process.env.ARTIFLOW_API_PROXY_TARGET ?? "http://127.0.0.1:8787";
const brandMarkHref = "../../brand/mark.svg";
const brandMarkFile = fileURLToPath(new URL(brandMarkHref, import.meta.url));

const brandMark = (): Plugin => ({
  name: "artiflow-brand-mark",
  apply: "serve",
  transformIndexHtml: (html) => html.replaceAll(brandMarkHref, `/@fs${brandMarkFile}`),
});

function retouchePlugins({ command, mode, isPreview }: ConfigEnv): Plugin[] {
  if (command !== "serve" || isPreview) return [];
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const { ENABLE_RETOUCHE } = loadEnv(mode, root, "ENABLE_RETOUCHE");
  if (ENABLE_RETOUCHE?.toLowerCase() !== "true") return [];
  return [
    retouche(),
    {
      name: "artiflow-retouche-overlay",
      transformIndexHtml: () => [
        { tag: "script", attrs: { type: "module", src: "/src/retouche.tsx" }, injectTo: "head" },
      ],
    },
  ];
}

export default defineConfig((env) => ({
  ...(process.env.ARTIFLOW_E2E_DIST ? { envDir: false as const } : {}),
  root: fileURLToPath(new URL(".", import.meta.url)),
  plugins: [react(), tailwindcss(), brandMark(), ...retouchePlugins(env)],
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    proxy: {
      "/api": { target: apiTarget, ws: true },
      "/mcp": { target: apiTarget },
      "/.well-known": { target: apiTarget },
      "/share": { target: apiTarget },
      "/artifact": { target: apiTarget },
    },
  },
  preview: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
  },
  build: {
    outDir: "dist",
    sourcemap: false,
    manifest: true,
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL("./index.html", import.meta.url)),
        "viewer-comments": fileURLToPath(new URL("./src/viewer-comments.tsx", import.meta.url)),
      },
    },
  },
}));
