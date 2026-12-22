import { getCollection } from "astro:content";
import type { APIRoute } from "astro";

const DOORS = [
  ["user", "Use Artiflow"],
  ["administrator", "Administer Artiflow"],
  ["developer", "Developers"],
] as const;

export const GET: APIRoute = async ({ site }) => {
  const pages = await getCollection("docs");
  const sections = DOORS.map(([reader, title]) => {
    const links = pages
      .filter((page) => page.data.reader === reader)
      .sort((left, right) => left.id.localeCompare(right.id))
      .map((page) => `- [${page.data.title}](${new URL(`/${page.id}.md`, site).href}): ${page.data.description ?? ""}`);
    return `## ${title}\n\n${links.join("\n")}`;
  });
  const body = `# Artiflow\n\n> A self-hosted library where AI agents publish Pages, Docs, Designs and Decks.\n\n${sections.join("\n\n")}\n`;
  return new Response(body, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
};
