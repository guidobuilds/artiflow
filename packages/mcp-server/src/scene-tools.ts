import {
  sceneApplyInput,
  sceneOutlineInput,
  sceneReadInput,
  sceneSystemInput,
} from "@artiflow/contracts/scene-operations";

import { inputFragmentOf } from "./input-fragment.ts";

export * from "@artiflow/contracts/scene-operations";
export type * from "@artiflow/domain/scene-handlers";

export const sceneOutlineInputSchema = inputFragmentOf(sceneOutlineInput);
export const sceneSystemInputSchema = inputFragmentOf(sceneSystemInput);
export const sceneReadInputSchema = inputFragmentOf(sceneReadInput);
export const sceneApplyInputSchema = inputFragmentOf(sceneApplyInput);
