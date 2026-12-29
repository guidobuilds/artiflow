const image = "https://artiflow.dev/og.png";
const imageAlt = "Artiflow: artifacts for an open world. Build with any agent, any model.";

export const sharedHead: { tag: "meta" | "link"; attrs: Record<string, string> }[] = [
  { tag: "link", attrs: { rel: "icon", href: "/favicon.ico", sizes: "32x32" } },
  { tag: "link", attrs: { rel: "icon", href: "/favicon-96x96.png", type: "image/png", sizes: "96x96" } },
  { tag: "link", attrs: { rel: "apple-touch-icon", href: "/apple-touch-icon.png", sizes: "180x180" } },
  { tag: "link", attrs: { rel: "manifest", href: "/site.webmanifest" } },
  { tag: "meta", attrs: { name: "theme-color", content: "#ffffff", media: "(prefers-color-scheme: light)" } },
  { tag: "meta", attrs: { name: "theme-color", content: "#0b0f0d", media: "(prefers-color-scheme: dark)" } },
  { tag: "meta", attrs: { property: "og:image", content: image } },
  { tag: "meta", attrs: { property: "og:image:type", content: "image/png" } },
  { tag: "meta", attrs: { property: "og:image:width", content: "1200" } },
  { tag: "meta", attrs: { property: "og:image:height", content: "630" } },
  { tag: "meta", attrs: { property: "og:image:alt", content: imageAlt } },
  { tag: "meta", attrs: { name: "twitter:image", content: image } },
  { tag: "meta", attrs: { name: "twitter:image:alt", content: imageAlt } },
];
