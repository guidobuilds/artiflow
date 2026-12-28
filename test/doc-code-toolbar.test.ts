import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");

test("code block toolbar renders shared controls in order and keeps the empty status live region", () => {
  const specialized = read("../apps/dashboard/src/doc/doc-specialized-ui.ts");
  const toolbar = read("../apps/dashboard/src/doc/doc-code-toolbar.ts");
  const css = read("../apps/dashboard/src/styles/doc-blocks.css");

  assert.match(specialized, /createRoot\(toolbar\)/);
  assert.match(specialized, /root\.unmount\(\)/);
  assert.doesNotMatch(specialized, /createElement\("select"\)/);
  assert.match(specialized, /CodeBlockToolbar/);
  assert.match(toolbar, /from "\.\.\/components\/ui\/select\.tsx"/);
  assert.match(toolbar, /from "\.\.\/components\/ui\/icon\.tsx"/);
  assert.match(toolbar, /from "\.\.\/components\/ui\/tooltip\.tsx"/);
  assert.match(toolbar, /createElement\(\s*TooltipProvider/);
  assert.match(toolbar, /createElement\(Select,[\s\S]*?label: "Code language"/);
  assert.match(toolbar, /options: docCodeLanguageChoices\(language\)/);
  assert.match(toolbar, /disabled: !editable/);
  assert.match(toolbar, /sheetModal: false/);
  assert.match(toolbar, /role: "status"/);
  assert.match(toolbar, /"aria-live": "polite"/);
  assert.doesNotMatch(toolbar, /matchMedia/);
  assert.doesNotMatch(toolbar, /NARROW_QUERY/);
  assert.doesNotMatch(toolbar, /narrow \?/);
  assert.match(toolbar, /3000/);
  assert.match(toolbar, /clearTimeout/);
  assert.match(toolbar, /useEffect\(\(\) => clearTimers/);

  const positions = [
    toolbar.indexOf("createElement(Select"),
    toolbar.indexOf('"Toggle line wrap"'),
    toolbar.indexOf('"Toggle line numbers"'),
    toolbar.indexOf('role: "status"'),
    toolbar.indexOf('"Copy code"'),
  ];
  assert.ok(positions.every((position) => position >= 0));
  assert.deepEqual(
    [...positions].sort((left, right) => left - right),
    positions,
    "language, Wrap, #, status and Copy keep the defined order",
  );
  const copyStart = toolbar.lastIndexOf('createElement("button"', toolbar.indexOf('"Copy code"'));
  const copyEnd = toolbar.indexOf('"Copy code"', copyStart);
  const copyButton = toolbar.slice(copyStart, copyEnd + 40);
  assert.match(toolbar, /createElement\(Icon, \{ name: copied \? "check" : "copy" \}\)/);
  assert.equal(copyButton.includes('"Wrap"') || copyButton.includes('"#"'), false, "Copy button has no visible text");
  assert.match(toolbar, /createElement\(TooltipContent, null, "Copy code"\)/);

  assert.match(specialized, /execCommand\("copy"\) === true/);
  assert.match(specialized, /focused\.focus\(\{ preventScroll: true \}\)/);

  assert.match(css, /^\.doc-code-control \{[\s\S]*?border-radius: 6px;[\s\S]*?font-size: 11\.5px;/m);
  assert.match(css, /\.doc-code-toolbar \.doc-code-language \{[\s\S]*?flex: 0 1 148px;[\s\S]*?min-width: 96px;/);
  assert.match(
    css,
    /\.doc-code-toolbar \.doc-code-control \{[\s\S]*?height: 32px;[\s\S]*?border-radius: 8px;[\s\S]*?font-size: 13px;/,
  );
  assert.match(
    css,
    /\.doc-code-toolbar \.doc-code-control\[aria-pressed="true"\] \{[\s\S]*?border-color: var\(--accent\);[\s\S]*?color: var\(--accent-text\);[\s\S]*?background: var\(--accent-wash\);/,
  );
  assert.match(
    css,
    /\.doc-code-toolbar \.doc-code-copy \{[\s\S]*?width: 32px;[\s\S]*?height: 32px;[\s\S]*?padding: 0;[\s\S]*?border: 0;/,
  );
  assert.match(css, /\.doc-code-toolbar \.doc-code-copy:hover \{[\s\S]*?background: var\(--surface-3\);/);
  assert.match(
    css,
    /\.doc-code-toolbar \.doc-code-copy:focus-visible \{[\s\S]*?outline: 2px solid var\(--accent\);[\s\S]*?outline-offset: 1px;/,
  );
  assert.match(css, /\.doc-code-toolbar \.doc-code-status \{[\s\S]*?margin-left: auto;/);
  assert.match(css, /\.doc-code-toolbar \.doc-code-status-ok \{[\s\S]*?color: var\(--ins-text\);/);
  assert.match(css, /\.doc-code-toolbar \.doc-code-status-bad \{[\s\S]*?color: var\(--danger-text\);/);
  assert.doesNotMatch(css, /\.doc-code-toolbar \.doc-code-status:empty\s*\{/);
  assert.match(css, /@media \(max-width: 680px\) \{[\s\S]*?\.doc-code-toolbar \{[\s\S]*?min-height: 57px;/);
  assert.match(
    css,
    /@media \(max-width: 680px\) \{[\s\S]*?\.doc-code-toolbar \.doc-code-language \{[\s\S]*?height: 44px;/,
  );
  assert.match(
    css,
    /@media \(max-width: 680px\) \{[\s\S]*?\.doc-code-toolbar \.doc-code-control,[\s\S]*?\.doc-code-toolbar \.doc-code-copy \{[\s\S]*?height: 44px;/,
  );
  assert.match(
    css,
    /@media \(max-width: 680px\) \{[\s\S]*?\.doc-code-toolbar \.doc-code-lines,[\s\S]*?\.doc-code-toolbar \.doc-code-copy \{[\s\S]*?width: 44px;[\s\S]*?padding: 0;/,
  );
  assert.match(
    css,
    /@media \(max-width: 680px\) \{[\s\S]*?\.doc-code-toolbar \.doc-code-status:not\(:empty\) \{[\s\S]*?position: absolute;[\s\S]*?bottom: calc\(100% \+ 4px\);/,
  );
  assert.match(css, /\.doc-code-block \{[\s\S]*?overflow: visible;/);
});

test("copy tooltip is controlled and suppressed during refocus and while status is shown", () => {
  const toolbar = read("../apps/dashboard/src/doc/doc-code-toolbar.ts");

  assert.match(toolbar, /const \[tooltipOpen, setTooltipOpen\] = useState\(false\)/);
  assert.match(toolbar, /tooltipSuppressed/);
  assert.match(toolbar, /open: tooltipOpen/);
  assert.match(toolbar, /onOpenChange: handleTooltipOpenChange/);
  assert.match(
    toolbar,
    /const copy = useCallback\(\(\) => \{[\s\S]*?tooltipSuppressed\.current = true[\s\S]*?onCopy\(\)/,
  );
  assert.match(toolbar, /setStatus\(EMPTY_STATUS\)/);
});

test("code block pre owns both base and wrapped white-space rules", () => {
  const css = read("../apps/dashboard/src/styles/doc-blocks.css");

  assert.doesNotMatch(css, /^\.doc-code-pre \{/m);
  assert.match(css, /\.doc-code-block \.doc-code-pre \{[\s\S]*?white-space: pre;/);
  assert.match(
    css,
    /\.doc-code-block\[data-wrap="true"\] \.doc-code-pre \{[\s\S]*?white-space: pre-wrap;[\s\S]*?overflow-wrap: anywhere;/,
  );
});
