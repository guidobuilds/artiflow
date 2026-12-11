#!/usr/bin/env node
// Budget check over the measured scripts: runs both measures with --json,
// resolves every entry in budgets.json and fails when a value passes its
// budget. Output mirrors the render tables of the measure scripts.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "..");
const BUDGETS_FILE = path.join(scriptDir, "budgets.json");

const MEASURES = {
  "measure-artboard-previews": "scripts/measure-artboard-previews.ts",
  "measure-canvas-gestures": "scripts/measure-canvas-gestures.ts",
};

const runMeasure = (name) => {
  const entry = path.join(repoRoot, MEASURES[name]);
  const result = spawnSync(process.execPath, [entry, "--json"], { cwd: repoRoot, encoding: "utf8" });
  if (result.status !== 0) {
    console.error(`check-budgets: ${name} failed with exit code ${result.status}`);
    if (result.stderr) console.error(result.stderr.trim());
    process.exit(1);
  }
  return JSON.parse(result.stdout);
};

// "steps[5].requests" style paths; digits index arrays, names index objects.
const resolveField = (value, field) => {
  let current = value;
  for (const token of field.split(".")) {
    const key = token.replace(/\[\d+\]$/, "");
    current = Array.isArray(current) ? current[Number(key)] ?? null : current?.[key] ?? null;
    const index = token.match(/\[(\d+)\]$/);
    if (index) current = Array.isArray(current) ? current[Number(index[1])] ?? null : null;
    if (current === null || current === undefined) return null;
  }
  return typeof current === "number" ? current : null;
};

const main = () => {
  const budgets = JSON.parse(fs.readFileSync(BUDGETS_FILE, "utf8"));
  const outputs = {};
  const values = [];
  const failures = [];

  for (const budget of budgets.budgets) {
    if (!(budget.measure in MEASURES)) {
      failures.push({ metric: budget.metric, detail: `unknown measure ${budget.measure}` });
      continue;
    }
    outputs[budget.measure] ??= runMeasure(budget.measure);
    const scenarios = outputs[budget.measure];
    const scenario = scenarios[budget.scenario] ?? null;
    const value = scenario === null ? null : resolveField(scenario, budget.field);
    if (value === null) {
      failures.push({ metric: budget.metric, detail: `field ${budget.field} not found` });
      continue;
    }
    values.push({ ...budget, value });
    if (value > budget.max) {
      failures.push({
        metric: budget.metric,
        detail: `${value} ${budget.unit} exceeds budget ${budget.max} ${budget.unit} (delta +${value - budget.max})`,
      });
    }
  }

  const width = Math.max(...values.map((entry) => entry.metric.length), "metric".length);
  const column = 10;
  console.log("check-budgets: measured values vs budgets");
  console.log(["metric".padEnd(width), "value".padStart(column), "budget".padStart(column), "unit".padEnd(16)].join("  "));
  console.log(["-".repeat(width), "-".repeat(column), "-".repeat(column), "-".repeat(16)].join("  "));
  for (const entry of values) {
    console.log(
      [
        entry.metric.padEnd(width),
        String(entry.value).padStart(column),
        String(entry.max).padStart(column),
        entry.unit.padEnd(16),
      ].join("  "),
    );
  }

  if (failures.length > 0) {
    console.error("");
    console.error(`check-budgets: ${failures.length} budget failure(s)`);
    for (const failure of failures) console.error(`  ${failure.metric}: ${failure.detail}`);
    process.exit(1);
  }
  console.log(`\ncheck-budgets: all ${values.length} metrics within budget`);
};

main();
