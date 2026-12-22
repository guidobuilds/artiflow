import { getCollection } from "astro:content";
import type { APIRoute, GetStaticPaths } from "astro";

export const getStaticPaths = (async () => {
  const pages = await getCollection("docs");
  return pages.map((page) => ({ params: { slug: page.id }, props: { title: page.data.title, body: page.body ?? "" } }));
}) satisfies GetStaticPaths;

export const GET: APIRoute = ({ props }) =>
  new Response(`# ${props.title}\n\n${props.body}\n`, {
    headers: { "Content-Type": "text/markdown; charset=utf-8" },
  });
