import { fileURLToPath } from "node:url";

import { loadSkills } from "@modelcontextprotocol/server/ext/skills/node";

export const ARTIFLOW_SKILLS = await loadSkills(fileURLToPath(new URL("../skills", import.meta.url)), {
  strict: true,
});
