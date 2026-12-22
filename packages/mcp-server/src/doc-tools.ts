import {
  docApplyInput,
  docDecideInput,
  docHistoryInput,
  docReadInput,
  docRestoreInput,
  docSuggestInput,
  docSuggestionsInput,
  docVersionCreateInput,
} from "@artiflow/contracts/doc-operations";

import { inputFragmentOf } from "./input-fragment.ts";

export * from "@artiflow/contracts/doc-operations";
export type * from "@artiflow/domain/doc-handlers";

export const docReadInputSchema = inputFragmentOf(docReadInput);
export const docApplyInputSchema = inputFragmentOf(docApplyInput);
export const docHistoryInputSchema = inputFragmentOf(docHistoryInput);
export const docVersionCreateInputSchema = inputFragmentOf(docVersionCreateInput);
export const docRestoreInputSchema = inputFragmentOf(docRestoreInput);
export const docSuggestInputSchema = inputFragmentOf(docSuggestInput);
export const docSuggestionsInputSchema = inputFragmentOf(docSuggestionsInput);
export const docDecideInputSchema = inputFragmentOf(docDecideInput);
