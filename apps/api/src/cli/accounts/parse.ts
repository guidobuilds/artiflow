import { canonicalizeEmail, isEmailAddress } from "../../invites/token.ts";
import { parseCommandArgs } from "../core/args.ts";
import { EXIT } from "../core/exit-codes.ts";
import { fail, type Outcome } from "../core/outcome.ts";
import type { Wording } from "./wording.ts";

export type Parsed<T> = { ok: true; input: T } | { ok: false; outcome: Outcome };

export type PurgeChoice = { kind: "delete" } | { kind: "reassign"; email: string };

export type PurgeInput = { email: string; content: PurgeChoice; confirmed: boolean };

type RawPurge = { email: string; reassignTo: string | null; deleteContent: boolean; confirmed: boolean };

export function parseEmailArgument(words: string[], wording: Wording): Parsed<{ email: string }> {
  let raw: string;
  if (wording.strictOptions) {
    const parsed = parseCommandArgs(words, { minPositionals: 1, maxPositionals: 1 });
    if (!parsed.ok) return { ok: false, outcome: usage(wording) };
    raw = parsed.args.positionals[0] ?? "";
  } else {
    if (words.length !== 1) return { ok: false, outcome: usage(wording) };
    raw = words[0] ?? "";
  }
  const email = canonicalizeEmail(raw);
  if (!isEmailAddress(email)) return { ok: false, outcome: invalidEmail(wording) };
  return { ok: true, input: { email } };
}

export function parseNoArguments(words: string[], wording: Wording): Parsed<Record<string, never>> {
  if (wording.strictOptions) {
    const parsed = parseCommandArgs(words, { maxPositionals: 0 });
    if (!parsed.ok) return { ok: false, outcome: usage(wording) };
  } else if (words.length !== 0) {
    return { ok: false, outcome: usage(wording) };
  }
  return { ok: true, input: {} };
}

export function parsePurgeArguments(words: string[], wording: Wording): Parsed<PurgeInput> {
  if (!wording.strictOptions) return fromRaw(parseLegacyPurge(words, wording), wording);
  const parsed = parseCommandArgs(words, {
    booleans: ["delete-content", "yes"],
    strings: ["reassign-to"],
    minPositionals: 1,
    maxPositionals: 1,
  });
  if (!parsed.ok) return { ok: false, outcome: usage(wording) };
  return fromRaw(
    {
      email: parsed.args.positionals[0] ?? "",
      reassignTo: parsed.args.value("reassign-to") ?? null,
      deleteContent: parsed.args.has("delete-content"),
      confirmed: parsed.args.has("yes"),
    },
    wording,
  );
}

function parseLegacyPurge(words: string[], wording: Wording): RawPurge | Outcome {
  let email: string | null = null;
  let reassignTo: string | null = null;
  let deleteContent = false;
  let confirmed = false;

  for (let index = 0; index < words.length; index += 1) {
    const token = words[index] ?? "";
    if (token === "--delete-content") {
      deleteContent = true;
      continue;
    }
    if (token === "--yes") {
      confirmed = true;
      continue;
    }
    if (token === "--reassign-to") {
      const value = words[index + 1];
      if (value === undefined) return usage(wording);
      reassignTo = value;
      index += 1;
      continue;
    }
    if (token.startsWith("-")) return usage(wording);
    if (email !== null) return usage(wording);
    email = token;
  }

  if (email === null) return usage(wording);
  return { email, reassignTo, deleteContent, confirmed };
}

function fromRaw(raw: RawPurge | Outcome, wording: Wording): Parsed<PurgeInput> {
  if ("kind" in raw) return { ok: false, outcome: raw };
  const email = canonicalizeEmail(raw.email);
  if (!isEmailAddress(email)) return { ok: false, outcome: invalidEmail(wording) };
  if (raw.reassignTo !== null && raw.deleteContent) {
    return {
      ok: false,
      outcome: choiceFailure(wording, "--reassign-to and --delete-content cannot be combined; choose one."),
    };
  }
  if (raw.reassignTo === null && !raw.deleteContent) {
    return {
      ok: false,
      outcome: choiceFailure(wording, "choose exactly one content choice: --reassign-to EMAIL or --delete-content."),
    };
  }
  if (raw.reassignTo === null) {
    return { ok: true, input: { email, content: { kind: "delete" }, confirmed: raw.confirmed } };
  }
  const target = canonicalizeEmail(raw.reassignTo);
  if (!isEmailAddress(target)) {
    return {
      ok: false,
      outcome: choiceFailure(wording, "the --reassign-to argument is not a valid email address."),
    };
  }
  return { ok: true, input: { email, content: { kind: "reassign", email: target }, confirmed: raw.confirmed } };
}

function usage(wording: Wording): Outcome {
  return fail(EXIT.usage, "usage", wording.usageLine);
}

function invalidEmail(wording: Wording): Outcome {
  return fail(EXIT.usage, "invalid_email", `${wording.prefix}: the EMAIL argument is not a valid email address.`);
}

function choiceFailure(wording: Wording, reason: string): Outcome {
  return fail(EXIT.usage, "usage", `${wording.prefix}: ${reason}`);
}
