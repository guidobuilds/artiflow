import { z } from "zod";

export type InputFragment = {
  type: "object";
  properties: Record<string, unknown>;
  required: string[];
};

export const inputFragmentOf = (schema: z.ZodType): InputFragment => {
  const generated = z.toJSONSchema(schema, { io: "input" }) as {
    properties?: Record<string, unknown>;
    required?: string[];
  };
  return { type: "object", properties: generated.properties ?? {}, required: generated.required ?? [] };
};
