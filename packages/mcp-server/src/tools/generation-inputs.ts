import {
  documentApplyRequestSchema,
  generationGetInputSchema,
  generationStartInputSchema,
  generationUpdateInputSchema,
} from "@artiflow/contracts/generation";

import { inputFragmentOf, type InputFragment } from "../input-fragment.ts";

export * from "@artiflow/contracts/generation";

export type GenerationJsonObject = InputFragment;

export const generationStartInputFragment = inputFragmentOf(generationStartInputSchema);
export const generationGetInputFragment = inputFragmentOf(generationGetInputSchema);
export const generationUpdateInputFragment = inputFragmentOf(generationUpdateInputSchema);
export const documentApplyRequestFragment = inputFragmentOf(documentApplyRequestSchema);
