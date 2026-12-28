import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const dialog = read("../apps/dashboard/src/components/app/ConnectDialog.tsx");
const mcpPage = read("../apps/web/src/content/docs/docs/use/connect-your-agent.md");
const opencodePage = read("../apps/web/src/content/docs/docs/developers/opencode-plugin.md");
const ORIGIN = "https://artifacts.example.com";
const URL_ = `${ORIGIN}/mcp`;

const between = (text: string, start: string, end: string) => text.slice(text.indexOf(start), text.indexOf(end));
const dialogProducts = () =>
  [...between(dialog, "const PRODUCTS", "const PLUGIN_STEPS").matchAll(/^ {4}name: "([^"]+)",$/gm)].map(
    (match) => match[1],
  );

const dialogCommands = () =>
  [
    ...between(dialog, "const PRODUCTS", "const PLUGIN_STEPS").matchAll(
      /code: \([^)]*\) =>\s*`([^`]+)`|code: \(\) => "([^"]+)"/g,
    ),
  ]
    .map((match) => (match[1] ?? match[2])!)
    .filter((code) => !code.includes("\\n"))
    .map((code) => code.replaceAll("${origin}", ORIGIN).replaceAll("${url}", URL_));

test("the connect docs list the dialog's products in the same order", () => {
  const products = dialogProducts();
  assert.equal(products.length, 16);
  const headings = [
    ...between(mcpPage, "## Client configuration", "## Validation status").matchAll(/^### (.+)$/gm),
  ].map((match) => match[1]);
  assert.deepEqual(headings, products);
  const rows = [...between(mcpPage, "## Validation status", "## Compatible is not").matchAll(/^\| ([^|]+?) +\|/gm)]
    .map((match) => match[1] ?? "")
    .filter((cell) => cell !== "Client" && !/^-+$/.test(cell));
  assert.deepEqual(rows, products);
});

test("every one-line command the dialog copies appears verbatim in the connect docs", () => {
  const commands = dialogCommands();
  assert.ok(commands.includes("opencode plugin add artiflow-opencode-plugin"));
  assert.ok(commands.includes(`/artiflow-setup ${ORIGIN}`));
  for (const command of commands) assert.ok(mcpPage.includes(command), `mcp.md is missing: ${command}`);
  for (const command of ["opencode plugin add artiflow-opencode-plugin", `/artiflow-setup ${ORIGIN}`]) {
    assert.ok(opencodePage.includes(command), `opencode.md is missing: ${command}`);
  }
});

test("the connect dialog and docs carry no em dash", () => {
  for (const text of [dialog, mcpPage, opencodePage]) assert.equal(text.includes("—"), false);
});
