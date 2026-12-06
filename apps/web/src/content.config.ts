import { defineCollection } from "astro:content";
import { z } from "astro/zod";
import { docsLoader } from "@astrojs/starlight/loaders";
import { docsSchema } from "@astrojs/starlight/schema";

import { QUADRANTS, READERS } from "./page-meta.mjs";

const quadrant = z.enum(Object.keys(QUADRANTS) as [keyof typeof QUADRANTS, ...(keyof typeof QUADRANTS)[]]);
const reader = z.enum(Object.keys(READERS) as [keyof typeof READERS, ...(keyof typeof READERS)[]]);

export const collections = {
  docs: defineCollection({
    loader: docsLoader(),
    schema: docsSchema({ extend: z.object({ quadrant: quadrant.optional(), reader: reader.optional() }) }),
  }),
};
