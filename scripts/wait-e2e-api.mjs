#!/usr/bin/env node
import assert from "node:assert/strict";

const URL = process.env.ARTIFLOW_API_ORIGIN ?? "http://127.0.0.1:8787";
const DEADLINE = Date.now() + 60_000;

while (Date.now() < DEADLINE) {
  try {
    const response = await fetch(`${URL}/api/health`, { signal: AbortSignal.timeout(2_000) });
    if (response.ok) {
      console.log(`[e2e] api healthy at ${URL}`);
      process.exit(0);
    }
  } catch {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  await new Promise((resolve) => setTimeout(resolve, 500));
}
assert.fail(`the e2e api did not become healthy within 60s at ${URL}`);
