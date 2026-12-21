import { ARTIFACT_TITLE_LIMIT, titleProblem } from "@artiflow/contracts/artifacts";

import { manageRequest, type ManageResult } from "./auth-client.ts";

export type RenameOutcome = { readonly title: string };
export type RenameState = "ready" | "empty" | "unchanged" | "too_long";

const NOTICE: Record<RenameState, string | null> = {
  ready: null,
  unchanged: null,
  empty: "Enter a title to save.",
  too_long: `Titles are limited to ${ARTIFACT_TITLE_LIMIT} characters.`,
};

const RENAME_MESSAGES: Record<string, string> = {
  title_required: NOTICE.empty ?? "",
  title_too_long: `That title is too long. ${NOTICE.too_long ?? ""}`,
  not_found: "This artifact cannot be renamed: it is either not yours or no longer available.",
  origin_not_allowed: "This page was not opened from the app's own address, so the rename was refused.",
  json_content_type_required: "The rename was refused because the request was not a JSON one.",
};

const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

const titleOf = (body: unknown): RenameOutcome | null =>
  record(body) && typeof body.title === "string" && body.title !== "" ? { title: body.title } : null;

export function renameState(current: string | null, next: string): RenameState {
  const problem = titleProblem(next);
  if (problem !== null) return problem;
  return next.trim() === (current ?? "").trim() ? "unchanged" : "ready";
}

export function renameNotice(state: RenameState): string | null {
  return NOTICE[state];
}

export function renameMessage(code: string): string | undefined {
  return RENAME_MESSAGES[code];
}

export async function renameArtifact(artifactId: string, title: string): Promise<ManageResult<RenameOutcome>> {
  const result = await manageRequest(`/api/artifacts/${encodeURIComponent(artifactId)}/metadata`, "PATCH", titleOf, {
    title,
  });
  if (result.ok) return result;
  const message = renameMessage(result.code);
  return message === undefined ? result : { ...result, error: message };
}

export type ManualArtifactKind = "markdown" | "canvas";

export type ManualArtifactOutcome = {
  readonly artifactId: string;
  readonly kind: ManualArtifactKind;
  readonly title: string;
  readonly revisionId: string;
};

const MANUAL_MESSAGES: Record<string, string> = {
  unauthorized: "Sign in to create an artifact.",
  origin_not_allowed: "This page was not opened from the app's own address, so the artifact was refused.",
  json_content_type_required: "The request was refused because it was not a JSON one.",
  invalid_kind: "That artifact type cannot be created here.",
};

const MANUAL_FAILED = "The server did not confirm the creation, so nothing was created.";

const manualKindOf = (value: unknown): ManualArtifactKind | null =>
  value === "markdown" || value === "canvas" ? value : null;

const filled = (value: unknown): value is string => typeof value === "string" && value !== "";

export function parseManualArtifact(body: unknown): ManualArtifactOutcome | null {
  if (!record(body)) return null;
  const kind = manualKindOf(body.kind);
  if (kind === null) return null;
  if (!filled(body.artifactId) || !filled(body.title) || !filled(body.revisionId)) return null;
  return { artifactId: body.artifactId, kind, title: body.title, revisionId: body.revisionId };
}

export function manualArtifactMessage(code: string): string {
  return MANUAL_MESSAGES[code] ?? MANUAL_FAILED;
}

export async function createManualArtifact(kind: ManualArtifactKind): Promise<ManageResult<ManualArtifactOutcome>> {
  const result = await manageRequest("/api/artifacts/new", "POST", parseManualArtifact, { kind });
  if (result.ok) return result;
  return { ...result, error: manualArtifactMessage(result.code) };
}

export type ExampleOutcome = {
  readonly id: string;
  readonly kind: string;
  readonly href: string;
};

const EXAMPLE_MESSAGES: Record<string, string> = {
  unknown_example: "That example is not available in this build.",
  example_not_committed:
    "The example was not finished, so nothing is presented as created. What was written stays in your library.",
  not_found: "This account cannot create artifacts right now.",
  origin_not_allowed: "This page was not opened from the app's own address, so the example was refused.",
  json_content_type_required: "The request was refused because it was not a JSON one.",
};

const exampleOutcomeOf = (body: unknown): ExampleOutcome | null => {
  if (!record(body) || !record(body.open)) return null;
  const open = body.open;
  return typeof open.id === "string" && typeof open.kind === "string" && typeof open.href === "string"
    ? { id: open.id, kind: open.kind, href: open.href }
    : null;
};

export function exampleMessage(code: string): string | undefined {
  return EXAMPLE_MESSAGES[code];
}

export async function createExampleArtifact(example: string): Promise<ManageResult<ExampleOutcome>> {
  const result = await manageRequest("/api/artifacts/examples", "POST", exampleOutcomeOf, { example });
  if (result.ok) return result;
  const message = exampleMessage(result.code);
  return message === undefined ? result : { ...result, error: message };
}

export type ImportedArtifactOutcome = ManualArtifactOutcome & {
  readonly format: string;
  readonly formatVersion?: number;
};

const IMPORT_MESSAGES: Record<string, string> = {
  import_format_required: "Choose a Markdown, TXT, HTML or CSV file to import.",
  import_format_unsupported: "That file type cannot be imported yet. Import Markdown, TXT, sanitized HTML or CSV.",
  import_empty: "That file has no content to import.",
  import_invalid_unicode: "That file is not valid UTF-8 text.",
  too_large: "That file is larger than the document import limit.",
  csv_invalid_shape: "That CSV has rows with different column counts or an unclosed quote.",
  csv_row_limit: "That CSV has more rows than a table can hold.",
  csv_column_limit: "That CSV has more columns than a table can hold.",
  csv_cell_limit: "That CSV has a cell that is too long.",
  unsupported_markdown_construct: "That Markdown uses a construct the editor cannot import.",
  unresolved_image: "That Markdown references an image that cannot be imported from a file yet.",
  doc_invalid: "The imported content could not be represented as a document.",
  title_too_long: `Titles are limited to ${ARTIFACT_TITLE_LIMIT} characters.`,
};

const parseImportedArtifact = (body: unknown): ImportedArtifactOutcome | null => {
  const base = parseManualArtifact(body);
  if (base === null || !record(body)) return null;
  if (body.format !== "markdown" && body.format !== "text" && body.format !== "html" && body.format !== "csv")
    return null;
  return {
    ...base,
    format: body.format,
    ...(typeof body.formatVersion === "number" ? { formatVersion: body.formatVersion } : {}),
  };
};

export function importMessage(code: string): string {
  return IMPORT_MESSAGES[code] ?? MANUAL_FAILED;
}

export async function importDocumentText(
  filename: string,
  text: string,
  title?: string,
): Promise<ManageResult<ImportedArtifactOutcome>> {
  const result = await manageRequest("/api/artifacts/import", "POST", parseImportedArtifact, {
    filename,
    text,
    ...(title === undefined ? {} : { title }),
  });
  if (result.ok) return result;
  return { ...result, error: importMessage(result.code) };
}

export async function importDocumentFile(file: {
  name: string;
  text: () => Promise<string>;
}): Promise<ManageResult<ImportedArtifactOutcome>> {
  let text: string;
  try {
    text = await file.text();
  } catch {
    return { ok: false, error: "That file could not be read.", code: "read_failed", signInRequired: false };
  }
  return importDocumentText(file.name, text);
}
