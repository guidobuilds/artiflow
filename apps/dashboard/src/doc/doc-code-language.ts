import { DOC_CODE_LANGUAGE_OPTIONS, normalizeDocCodeLanguage } from "@artiflow/domain/doc-code";

export type DocCodeLanguageChoice = { value: string; label: string };

const languageLabel = (language: string): string => {
  const normalized = normalizeDocCodeLanguage(language);
  const match = DOC_CODE_LANGUAGE_OPTIONS.find((entry) => entry.id === normalized);
  return match === undefined ? language : match.label;
};

export const docCodeLanguageChoices = (current: string | null): DocCodeLanguageChoice[] => {
  const choices: DocCodeLanguageChoice[] = [{ value: "", label: "Auto" }];
  const known = DOC_CODE_LANGUAGE_OPTIONS.some((entry) => entry.id === current);
  if (current !== null && current !== "" && !known) {
    choices.push({ value: current, label: `${languageLabel(current)} (${current})` });
  }
  for (const entry of DOC_CODE_LANGUAGE_OPTIONS) {
    choices.push({ value: entry.id, label: entry.label });
  }
  return choices;
};
