import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DOC_V2_FORMULA_MAX_DEPTH,
  DOC_V2_FORMULA_MAX_LENGTH,
  DOC_V2_FORMULA_MAX_TOKENS,
  canonicalizeDocV2Formula,
  docV2FormulaReferences,
  formatDocV2Formula,
  parseDocV2Formula,
  type DocV2FormulaAst,
  type DocV2FormulaError,
  type DocV2FormulaOptions,
} from "@artiflow/domain/doc-v2-formula";

const parsed = (source: string, options?: DocV2FormulaOptions): DocV2FormulaAst => {
  const result = parseDocV2Formula(source, options);
  assert.equal(result.ok, true, result.ok ? "" : `${result.error.reason} at ${result.error.offset}`);
  if (!result.ok) throw new Error("unreachable");
  return result.value;
};

const refused = (source: string, reason: string, options?: DocV2FormulaOptions): DocV2FormulaError => {
  const result = parseDocV2Formula(source, options);
  assert.equal(result.ok, false, `expected rejection for ${JSON.stringify(source)}`);
  if (result.ok) throw new Error("unreachable");
  assert.equal(result.error.reason, reason);
  assert.equal(Number.isSafeInteger(result.error.offset), true);
  assert.equal(result.error.offset >= 0, true);
  return result.error;
};

const canonical = (source: string): string => {
  const result = canonicalizeDocV2Formula(source);
  assert.equal(result.ok, true, result.ok ? "" : result.error.reason);
  if (!result.ok) throw new Error("unreachable");
  assert.ok(result.canonical !== undefined);
  return result.canonical as string;
};

test("parses arithmetic precedence, unary operators and parentheses into a deterministic AST", () => {
  assert.deepEqual(parsed("1 + 2 * 3"), {
    kind: "binary",
    op: "+",
    left: { kind: "number", value: 1 },
    right: {
      kind: "binary",
      op: "*",
      left: { kind: "number", value: 2 },
      right: { kind: "number", value: 3 },
    },
  });
  assert.deepEqual(parsed("(1 + 2) * 3"), {
    kind: "binary",
    op: "*",
    left: {
      kind: "binary",
      op: "+",
      left: { kind: "number", value: 1 },
      right: { kind: "number", value: 2 },
    },
    right: { kind: "number", value: 3 },
  });
  assert.deepEqual(parsed("1 - 2 - 3"), {
    kind: "binary",
    op: "-",
    left: {
      kind: "binary",
      op: "-",
      left: { kind: "number", value: 1 },
      right: { kind: "number", value: 2 },
    },
    right: { kind: "number", value: 3 },
  });
  assert.deepEqual(parsed("-([x] + 2)"), {
    kind: "unary",
    op: "-",
    operand: {
      kind: "binary",
      op: "+",
      left: { kind: "reference", column: "x" },
      right: { kind: "number", value: 2 },
    },
  });
  assert.deepEqual(parsed("+7"), {
    kind: "unary",
    op: "+",
    operand: { kind: "number", value: 7 },
  });
  assert.equal(parsed("1.5 + 0.25").kind, "binary");
  assert.equal(formatDocV2Formula(parsed("1.5 + 0.25")), "1.5 + 0.25");
});

test("formats canonical formulas that reparse to the same AST", () => {
  assert.equal(canonical("  ( [price] * [qty] ) + 0 "), "[price] * [qty] + 0");
  assert.equal(canonical("sum([total])"), "SUM([total])");
  assert.equal(canonical("round( [total] / SUM( [total] ), 2 )"), "ROUND([total] / SUM([total]), 2)");
  assert.equal(canonical("1 - (2 - 3)"), "1 - (2 - 3)");
  assert.equal(canonical("1 - 2 - 3"), "1 - 2 - 3");
  assert.equal(canonical("--1"), "-(-1)");
  assert.equal(canonical("-([x] + 2)"), "-([x] + 2)");
  assert.equal(canonical("abs(-[x])"), "ABS(-[x])");
  for (const source of [
    "SUM([total]) + ROUND([price] * [qty], 2)",
    "([a] + [b]) * ([c] - 2) / 3",
    "MAX([total]) - MIN([total]) + AVG([price]) + COUNT([qty])",
  ]) {
    const once = canonical(source);
    const twice = canonical(once);
    assert.equal(twice, once);
    assert.deepEqual(parsed(once), parsed(source));
  }
});

test("collects unique column references in deterministic order", () => {
  assert.deepEqual(docV2FormulaReferences(parsed("SUM([total]) + [price] * [total] - [qty]")), [
    "total",
    "price",
    "qty",
  ]);
  assert.deepEqual(docV2FormulaReferences(parsed("42")), []);
  assert.deepEqual(docV2FormulaReferences(parsed("ROUND(ABS([x]), 2)")), ["x"]);
});

test("parses formulas as data without evaluating them", () => {
  const division = parsed("1 / 0");
  assert.deepEqual(division, {
    kind: "binary",
    op: "/",
    left: { kind: "number", value: 1 },
    right: { kind: "number", value: 0 },
  });
  const reference = parsed("[external]");
  assert.deepEqual(reference, { kind: "reference", column: "external" });
  assert.equal(formatDocV2Formula(parsed("2 + 3 * 4")), "2 + 3 * 4");
  assert.deepEqual(parsed("[process]"), { kind: "reference", column: "process" });
});

test("rejects unsafe or malformed syntax with located offsets", () => {
  assert.equal(refused("", "empty").offset, 0);
  assert.equal(refused("   \n\t ", "empty").offset, 0);
  assert.equal(refused("1 + 23", "too_long", { maxLength: 5 }).offset, 5);
  assert.equal(refused("1;2", "invalid_character").offset, 1);
  assert.equal(refused("1 + 2 # comment", "invalid_character").offset, 6);
  assert.equal(refused('eval("1")', "invalid_character").offset, 5);
  assert.equal(refused("alert(1)", "unknown_function").offset, 0);
  assert.equal(refused("UNKNOWN(1)", "unknown_function").offset, 0);
  assert.equal(refused("globalThis", "unexpected_token").offset, 10);
  assert.equal(refused("process.exit(1)", "invalid_character").offset, 7);
  assert.equal(refused("price", "unexpected_token").offset, 5);
  assert.equal(refused("1 // 2", "unexpected_token").offset, 2);
  assert.equal(refused("-", "unexpected_end").offset, 1);
  assert.equal(refused("()", "unexpected_token").offset, 1);
  assert.equal(refused("(1 + 2", "unclosed_parenthesis").offset, 6);
  assert.equal(refused("1 + 2)", "trailing_input").offset, 5);
  assert.equal(refused("1 2", "trailing_input").offset, 2);
  assert.equal(refused("[Bad]", "invalid_reference").offset, 0);
  assert.equal(refused("[a", "invalid_reference").offset, 0);
  assert.equal(refused("[]", "invalid_reference").offset, 0);
  assert.equal(refused("[ a ]", "invalid_reference").offset, 0);
  assert.equal(refused("1.", "invalid_number").offset, 0);
  assert.equal(refused("12345678901234567", "invalid_number").offset, 0);
  assert.equal(refused("0.000000000000001", "invalid_number").offset, 0);
  assert.equal(refused("1e3", "trailing_input").offset, 1);
  assert.equal(refused("SUM()", "argument_count").offset, 0);
  assert.equal(refused("SUM(1)", "invalid_argument").offset, 0);
  assert.equal(refused("SUM([a] + 1)", "invalid_argument").offset, 0);
  assert.equal(refused("AVG([a], [b])", "argument_count").offset, 0);
  assert.equal(refused("COUNT()", "argument_count").offset, 0);
  assert.equal(refused("MIN(1)", "invalid_argument").offset, 0);
  assert.equal(refused("MAX([a], [b])", "argument_count").offset, 0);
  assert.equal(refused("ABS()", "argument_count").offset, 0);
  assert.equal(refused("ABS(1, 2)", "argument_count").offset, 0);
  assert.equal(refused("ROUND()", "argument_count").offset, 0);
  assert.equal(refused("ROUND([x], 2.5)", "invalid_argument").offset, 0);
  assert.equal(refused("ROUND([x], 11)", "invalid_argument").offset, 0);
  assert.equal(refused("ROUND([x], -1)", "unexpected_token").offset, 11);
  assert.equal(refused("SUM([a],)", "missing_argument").offset, 8);
  assert.equal(refused("SUM(,[a])", "missing_argument").offset, 4);
  assert.equal(refused("1 + 2", "too_many_tokens", { maxTokens: 2 }).offset, 4);
  assert.equal(refused("(((1)))", "too_deep", { maxDepth: 2 }).offset, 2);
  assert.equal(refused("ABS(ABS(ABS(1)))", "too_deep", { maxDepth: 2 }).offset, 8);
});

test("publishes grammar limits and refuses non-string sources cleanly", () => {
  assert.equal(DOC_V2_FORMULA_MAX_LENGTH, 512);
  assert.equal(DOC_V2_FORMULA_MAX_TOKENS, 128);
  assert.equal(DOC_V2_FORMULA_MAX_DEPTH, 32);
  const nonString = parseDocV2Formula(42 as unknown as string);
  assert.equal(nonString.ok, false);
  if (nonString.ok) throw new Error("unreachable");
  assert.equal(nonString.error.reason, "invalid_character");
  assert.equal(nonString.error.offset, 0);
});
