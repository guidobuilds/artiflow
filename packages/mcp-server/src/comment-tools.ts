import { z } from "zod";

import { commentAnchorSchema } from "@artiflow/contracts/comments";

const { $schema: _schema, ...anchor } = z.toJSONSchema(commentAnchorSchema, { io: "input" }) as Record<string, unknown>;

export const commentAnchorJsonSchema = anchor;
