import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  NOT_FOUND_PAGE,
  THEME_BOOTSTRAP,
  VIEWER_TOKENS,
  WRAPPER_CSP,
  wrapperPage,
} from "../apps/api/src/viewer/html.ts";
import { markdownViewerPage } from "../apps/api/src/viewer/markdown.ts";
import { renderSceneDocument } from "../apps/api/src/viewer/scene.ts";
import { SCENE_TOKENS, SHELL_CSS, VIEWER_CHROME_CSS } from "../apps/api/src/viewer/chrome/theme.ts";
import { PANEL_CSS } from "../apps/api/src/viewer/chrome/panel.ts";
import type { Scene } from "@artiflow/domain/scene";
import { plainScriptBodies } from "./helpers/html-scan.ts";

const tokensCss = readFileSync(new URL("../apps/dashboard/src/styles/tokens.css", import.meta.url), "utf8");

const REFRESH = { plan: { kind: "reload" as const, metaUrl: "/api/artifacts/1111" }, revisionNumber: 1, sha256: "bbb" };

const USED = [
  "bg",
  "bg-raised",
  "surface",
  "surface-2",
  "surface-3",
  "line",
  "line-strong",
  "fg",
  "fg-muted",
  "fg-subtle",
  "fg-disabled",
  "danger",
  "danger-text",
  "accent",
  "accent-fg",
  "accent-text",
  "accent-wash",
  "ins-text",
  "overlay",
  "shadow-bar",
  "shadow-pop",
  "shadow-slide",
  "stage-play",
];

const parseDecls = (body: string): Record<string, string> =>
  Object.fromEntries(
    [...body.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)].map(([, name, value]) => [name ?? "", (value ?? "").trim()]),
  );

const normalize = (value: string): string => value.toLowerCase().replace(/\s+/g, "");

test("wrapper tokens carry the real values from tokens.css", () => {
  const shadow = VIEWER_TOKENS.split(':root[data-theme="light"]')[0] ?? "";
  const darkRoot = tokensCss.slice(0, tokensCss.indexOf("@media"));
  const dark = parseDecls(darkRoot);
  for (const name of USED) {
    assert.ok(dark[name], `tokens.css has no --${name} in :root`);
    assert.ok(
      normalize(shadow).includes(`--${name}:${normalize(dark[name])}`),
      `wrapper --${name} drifted from tokens.css (${dark[name]})`,
    );
  }
});

test("wrapper light block carries the light values from tokens.css", () => {
  const lightStart = tokensCss.lastIndexOf(':root[data-theme="light"]');
  const light = parseDecls(tokensCss.slice(lightStart));
  const lightBlock = VIEWER_TOKENS.split(':root[data-theme="light"]{')[1]?.split("}")[0] ?? "";
  for (const name of USED) {
    assert.ok(light[name], `tokens.css has no light --${name}`);
    assert.ok(
      normalize(lightBlock).includes(`--${name}:${normalize(light[name])}`),
      `wrapper light --${name} drifted (${light[name]})`,
    );
  }
});

test("bootstrap reads the stored side, matching index.html precedence", () => {
  assert.match(THEME_BOOTSTRAP, /localStorage\.getItem\("artiflow-theme"\)/);
  assert.doesNotMatch(THEME_BOOTSTRAP, /palette/);
  assert.doesNotMatch(VIEWER_TOKENS, /data-palette/);
  assert.match(THEME_BOOTSTRAP, /catch\(error\)\{document\.documentElement\.dataset\.theme="dark"\}/);

  const appBody = plainScriptBodies(readFileSync(new URL("../apps/dashboard/index.html", import.meta.url), "utf8"))[0];
  assert.ok(appBody, "index.html bootstrap not found");
  assert.match(appBody, /stored === "light" \|\| stored === "dark"\s*\n\s*\? stored/);
  assert.match(appBody, /matchMedia\("\(prefers-color-scheme: light\)"\)\.matches\s*\n\s*\? "light"\s*\n\s*: "dark"/);
  assert.doesNotMatch(appBody, /dataset\.palette/);
  assert.match(appBody, /localStorage\.removeItem\("artiflow-palette"\)/);
});

test("wrapperPage ships the theme bootstrap before its stylesheet", () => {
  const page = wrapperPage("<p>hi</p>", "anonymous", REFRESH);
  const bootstrap = page.indexOf(THEME_BOOTSTRAP);
  const style = page.indexOf("<style>");
  assert.ok(bootstrap >= 0, "bootstrap script missing");
  assert.ok(style > bootstrap, "bootstrap must run before first paint");
});

test("the 404 keeps the OS-following theme policy and ships no script", () => {
  assert.ok(!NOT_FOUND_PAGE.includes("<script"), "the 404 ships no script by policy");
  assert.ok(NOT_FOUND_PAGE.includes(VIEWER_TOKENS));
});

test("the markdown page wears the shell theme: stored side, bootstrap before its stylesheet", () => {
  const markdown = markdownViewerPage("<h1>x</h1>", "anonymous", REFRESH).html;
  assert.ok(markdown.includes(VIEWER_TOKENS), "the wrapper tokens reach the document page");
  const bootstrap = markdown.indexOf(THEME_BOOTSTRAP);
  const style = markdown.indexOf("<style>");
  assert.ok(bootstrap >= 0, "the document page boots the stored theme");
  assert.ok(style > bootstrap, "the bootstrap runs before the first paint");
  const docCss = markdown.match(/<style id="doc-styles">([\s\S]*?)<\/style>/)?.[1] ?? "";
  assert.equal(/--doc-/.test(docCss), false, "the document rules carry no palette of their own");
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(docCss), false, "no raw hex in the document styles");
  assert.ok(docCss.includes("var(--fg)"), "document text comes from the wrapper tokens");
});

test("the new shell and panel CSS carry no raw hex and read the wrapper tokens", () => {
  for (const [name, css] of [
    ["shell", SHELL_CSS],
    ["panel", PANEL_CSS],
  ] as const) {
    assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(css), false, `${name} CSS has no raw hex`);
    assert.ok(css.includes("var(--"), `${name} CSS reads the tokens`);
  }
  assert.ok(SHELL_CSS.includes("@container (max-width:680px)"), "the narrow rules are container queries");
  assert.ok(SHELL_CSS.includes(".vdock.r{display:none}"), "the right dock hides at 390");
  assert.ok(SHELL_CSS.includes(".vtools{left:76px;right:12px"), "the tools move to the left narrow");
  assert.ok(VIEWER_CHROME_CSS.startsWith(VIEWER_TOKENS), "the tokens precede the shell rules");
});

const SCENE_FOR_THEME: Scene = {
  formatVersion: 2,
  frames: [{ id: "home", name: "Home", x: 0, y: 0, w: 200, h: 100, nodes: [] }],
} as unknown as Scene;

test("the scene iframe follows the OS side: prefers-color-scheme tokens and no stored theme", () => {
  const html = renderSceneDocument(SCENE_FOR_THEME);
  assert.ok(html.includes(SCENE_TOKENS), "the scene carries the token block");
  assert.match(SCENE_TOKENS, /@media\(prefers-color-scheme:light\)\{:root\{/, "light follows the OS side");
  assert.equal(/data-theme/.test(SCENE_TOKENS), false, "the sandboxed frame can never read a stored theme");
  assert.equal(/localStorage/.test(html), false, "the scene script never touches localStorage");
  const shadow = SCENE_TOKENS.split("@media")[0] ?? "";
  const darkRoot = tokensCss.slice(0, tokensCss.indexOf("@media"));
  const dark = parseDecls(darkRoot);
  for (const name of ["bg", "surface", "line", "line-strong", "fg", "fg-muted", "accent"])
    assert.ok(
      normalize(shadow).includes(`--${name}:${normalize(dark[name] ?? "")}`),
      `scene --${name} drifted from tokens.css`,
    );
});

test("wrapper CSP still authorizes the inline theme script", () => {
  assert.match(WRAPPER_CSP, /script-src 'unsafe-inline'/);
});
