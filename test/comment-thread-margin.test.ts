import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const component = readFileSync(
  new URL("../apps/dashboard/src/components/comments/comment-thread-margin.tsx", import.meta.url),
  "utf8",
);
const card = readFileSync(
  new URL("../apps/dashboard/src/components/comments/comment-thread-card.tsx", import.meta.url),
  "utf8",
);
const composer = readFileSync(
  new URL("../apps/dashboard/src/components/comments/comment-composer.tsx", import.meta.url),
  "utf8",
);
const surfaces = `${card}\n${composer}`;
const navigation = readFileSync(new URL("../apps/dashboard/src/comment-thread-navigation.ts", import.meta.url), "utf8");
const styles = readFileSync(new URL("../apps/dashboard/src/styles/globals.css", import.meta.url), "utf8");
const layout = readFileSync(new URL("../apps/dashboard/src/comment-thread-layout.ts", import.meta.url), "utf8");

test("the margin fills the column and one positioned slot per thread carries the card", () => {
  assert.match(styles, /\.comment-thread-margin \{[^}]*width: 100%;/);
  assert.match(styles, /\.comment-thread-margin \{[^}]*position: relative;/);
  assert.match(styles, /\.comment-thread-pill \{[^}]*position: absolute;/);
  assert.match(styles, /\.comment-thread-column \{[^}]*position: relative;/);
  assert.match(styles, /\.comment-thread-slot \{[^}]*position: absolute;[^}]*left: 0;[^}]*right: 0;/);
  assert.match(styles, /\.comment-thread-slot-active \{[^}]*z-index: 3;/);
  assert.equal(styles.includes(".comment-thread-pills "), false, "threads no longer hide behind a 60px pill layer");
  assert.equal(styles.includes(".comment-thread-dock-rail"), false, "the dock lives in the column, not beside it");
  const dock = styles.match(/\.comment-thread-dock \{[^}]*\}/)?.[0] ?? "";
  for (const declaration of ["width: 100%;", "max-height: calc(50dvh - 12px);"]) {
    assert.equal(dock.includes(declaration), true, `the dock declares ${declaration}`);
  }
  assert.equal(
    dock.includes("grid-template-rows: auto minmax(0, 1fr) auto;"),
    true,
    "the dock keeps head, body and foot",
  );
  assert.equal(styles.includes(".comment-thread-dock-slot"), false, "the document draft slot style is gone");
  assert.doesNotMatch(dock, /sticky/);
  assert.equal(component.includes("DockSlot"), false, "the document draft dock left the shared margin");
  assert.match(styles, /\.comment-thread-dock-body \{[^}]*overflow: auto;/);
});

test("opening a thread never moves the document", () => {
  for (const mover of ["scrollIntoView", "scrollTo", "scrollTop =", "window.scrollBy"]) {
    assert.equal(component.includes(mover) || layout.includes(mover), false, `the component never calls ${mover}`);
  }
});

test("pill heights are measured and threads without a location form their own group", () => {
  assert.match(component, /typeof ResizeObserver === "undefined"/);
  assert.match(component, /new ResizeObserver/);
  assert.match(component, /measured\[thread\.id\] \?\? collapsed/);
  assert.match(component, /partitionPlaced\(shown, anchors\)/);
  assert.match(component, /role="group"\s+aria-label="No location"/);
  assert.match(component, /<h3 className="comment-thread-unplaced-title">No location<\/h3>/);
  assert.match(styles, /\.comment-thread-unplaced \.comment-thread-pill \{[^}]*position: relative;/);
  assert.match(styles, /\.comment-thread-unplaced \{[^}]*overflow: auto;/);
});

test("the top bar owns the toggle and the panel owns the resolved switch", () => {
  const control = readFileSync(
    new URL("../apps/dashboard/src/components/comments/comment-topbar-control.tsx", import.meta.url),
    "utf8",
  );
  const panel = readFileSync(
    new URL("../apps/dashboard/src/components/comments/comments-panel.tsx", import.meta.url),
    "utf8",
  );
  const page = readFileSync(new URL("../apps/dashboard/src/EditorPage.tsx", import.meta.url), "utf8");
  assert.match(control, /aria-pressed=\{visible\}/);
  assert.match(control, /aria-controls=\{controls\}/);
  assert.match(control, /title=\{visible \? "Hide comments" : "Show comments"\}/);
  assert.match(control, /openCount === 1 \? "1 open" : `\$\{openCount\} open`/);
  assert.match(control, /onClick=\{\(\) => onVisibleChange\(!visible\)\}/);
  assert.match(control, /Show resolved/);
  assert.match(control, /disabled=\{!visible\}/);
  assert.match(control, /onCheckedChange=\{onShowResolvedChange\}/);
  assert.match(
    page,
    /comments=\{\{\s+open: panel\.panel === "comments",\s+count: reported\?\.openThreads \?\? 0,\s+controls: "document-comments",/,
    "the editor top bar renders the shared comments button",
  );
  assert.match(
    page,
    /openThreads: openThreadCount\(comments\.list\.comments\)/,
    "the tab editor reports its open count to the shell",
  );
  assert.match(panel, /label="Show resolved comments"/, "the resolved action moved to the panel head");
  assert.match(panel, /pressed=\{showResolved\}/);
  assert.equal(page.includes("Show resolved comments"), false, "the resolved switch left the title menu");
  assert.match(component, /showBar = compact \|\| topControls !== undefined \|\|/);
  assert.equal(component.includes("Show resolved comments"), false, "the margin owns no resolved switch");
  assert.equal(component.includes("openThreadCount"), false, "the count moved to the top bar");
  assert.equal(component.includes("readCommentsVisible(store)"), true);
  assert.equal(component.includes("writeCommentsVisible(store, next)"), true);
  assert.match(component, /visibleThreads\(threads, showResolved\)/);
});

test("every pill state has a surface and the dock has header, body and footer", () => {
  for (const marker of [
    "comment-thread-pill-active",
    "comment-thread-pill-resolved",
    "comment-thread-pill-stale",
    "comment-thread-pill-check",
  ])
    assert.equal(styles.includes(marker), true, `${marker} is styled`);
  assert.match(
    component,
    /aria-label=\{`Open thread by \$\{authorName\(thread\.author\)\}, \$\{resolved \? "resolved"/,
  );
  assert.match(component, /replies === 1 \? "reply" : "replies"/);
  assert.match(component, /<Icon name="check"/);
  assert.match(
    card,
    /navigation \? `Thread \$\{navigation\.index \+ 1\} of \$\{navigation\.total\}` : "Comment thread"/,
  );
  assert.match(card, /label="Previous thread"\s+disabled=\{navigation\.index === 0\}/);
  assert.match(card, /label="Next thread"\s+disabled=\{navigation\.index === navigation\.total - 1\}/);
  assert.equal(
    component.includes("navigation="),
    false,
    "the margin places every thread, so it never pages through them",
  );
  assert.match(card, /label="Close thread" onClick=\{onClose\}/);
  assert.match(card, /key=\{`\$\{thread\.id\}-body`\}/);
  assert.match(card, /<footer key=\{`\$\{thread\.id\}-footer`\} className="comment-thread-dock-foot">/);
  assert.match(card, /onResolve\(thread, nextResolvedState\(thread\)\)/);
  assert.match(card, /\{nextResolvedState\(thread\) \? "Resolve" : "Reopen"\}/);
  assert.match(card, />\s*Delete\s*<\/Button>/);
  assert.match(card, /thread\.staleLabel \?\? "Text changed"/);
  assert.match(card, /<p className="comment-thread-flag">Resolved<\/p>/);
  assert.match(card, /label=\{`Delete reply by/);
  assert.match(component, /threadOrder\(shown, anchors\)/);
  assert.match(component, /<CommentThreadCard/);
  assert.equal(
    component.includes("CommentComposer"),
    false,
    "the shared margin no longer mounts the document composer",
  );
  assert.equal(
    /Texto cambiado|Resuelto|Abrir|Cerrar/.test(component + card + composer),
    false,
    "no Spanish labels remain",
  );
  assert.equal(/\.comment-thread-pill \{[^}]*overflow: hidden;/.test(styles), false, "pills never clip their content");
  assert.match(styles, /mark\.viewer-comment-mark-flash \{[^}]*animation: comment-flash/);
  assert.match(styles, /@media \(prefers-reduced-motion: reduce\) \{\s*\.comment-thread-pill \{\s*transition: none;/);
});

test("view states cover loading, empty, load errors, publish errors and hidden", () => {
  assert.match(component, /status === "loading" \? <Skeleton \/> : null/);
  assert.match(component, /status === "error" \?/);
  assert.doesNotMatch(component, /status === "empty"/, "the empty margin renders no placeholder");
  assert.doesNotMatch(component, /emptyHint/, "the empty state has no text");
  assert.match(component, /Could not load comments\./);
  assert.match(component, />\s*Retry\s*<\/Button>/);
  assert.match(component, /role="alert"[\s\S]{0,120}publishError/);
  assert.match(composer, /draft\.error/);
  assert.match(component, /comment-thread-margin-hidden/);
  assert.match(styles, /\.comment-thread-skeleton/);
});

test("narrow screens hide the pills and open the dock content in a bottom sheet", () => {
  assert.match(styles, /@media \(max-width: 800px\) \{[\s\S]*\.comment-thread-margin \{[\s\S]*display: none;/);
  assert.match(styles, /\.comment-thread-sheet-open \{[\s\S]*align-items: flex-end;/);
  assert.match(styles, /\.comment-thread-dock-sheet \.comment-thread-dock-foot \{[\s\S]*position: sticky;/);
  assert.match(styles, /\.comment-thread-dock-sheet button \{[\s\S]*min-height: 44px;/);
  assert.match(component.replace(/\s+/g, " "), /role="dialog" aria-modal="true"/);
  assert.match(component, /<CommentThreadCard\s+sheet/);
  assert.match(component, /Open threads/);
  assert.match(surfaces, /Previous thread/);
  assert.match(surfaces, /Next thread/);
  assert.match(surfaces, /Close thread/);
  assert.match(surfaces, /comment-thread-dock comment-thread-dock-sheet/);
  assert.match(surfaces, /Delete reply by/);
});

test("the margin owns only the deep link hash and no keyboard shortcuts", () => {
  for (const gone of ["shortcutFor", "stepThread", "isEditableTarget", "isChromeTarget"]) {
    assert.equal(component.includes(gone), false, `the margin no longer uses ${gone}`);
    assert.equal(navigation.includes(gone), false, `the navigation module no longer exports ${gone}`);
  }
  assert.match(component, /addEventListener\("hashchange"/);
  assert.match(component, /replaceState\(/);
  assert.equal(component.includes('addEventListener("keydown"'), false, "no thread shortcut listener survives");
  assert.equal(component.match(/event\.key === "Escape"/g), null);
  assert.equal(navigation.includes('"Escape"'), false, "Escape belongs to the shared dismiss stack, not the margin");
});

test("the dock surfaces close through the shared dismiss stack at panel level", () => {
  for (const surface of [card, composer]) {
    assert.match(surface, /useDismissLayer\(/);
    assert.match(surface, /DISMISS_LEVEL\.panel/);
    assert.match(surface, /from "@\/components\/ui\/dismiss-stack\.ts"/);
  }
  assert.equal(component.includes("comment-composer.tsx"), false, "the shared margin keeps no document composer");
  assert.match(component, /import \{ CommentThreadCard, authorName \} from "\.\/comment-thread-card\.tsx"/);
  assert.match(
    component.replace(/\s+/g, " "),
    /export type \{ [^}]*ThreadReply[^}]*\} from "\.\/comment-types\.ts"/,
    "the margin keeps re-exporting the thread types from their new home",
  );
});

test("pills and the dock stay keyboard reachable with forty-four pixel targets", () => {
  assert.match(component, /<button\s+ref=\{pillRef\}\s+type="button"/);
  assert.match(component, /aria-expanded=\{active\}/);
  assert.match(component, /data-thread-id=\{thread\.id\}/);
  for (const surface of [card, composer]) assert.match(surface, /className="sr-only"[^>]*\n?\s*(?:htmlFor|children)/);
  assert.match(styles, /\.comment-thread-pill:focus-visible \{[^}]*outline: 2px solid/);
  const pillHeight = Number(/\.comment-thread-pill \{[^}]*height: (\d+)px/.exec(styles)?.[1] ?? "0");
  const inset = Number(/\.comment-thread-pill::after \{[^}]*inset: -(\d+)px/.exec(styles)?.[1] ?? "0");
  assert.ok(pillHeight > 0 && inset > 0, "the pill declares a height and an expanded hit area");
  assert.ok(pillHeight + 2 * inset >= 44, `the pill hit area is ${pillHeight + 2 * inset}px, under the 44px floor`);
  assert.match(styles, /\.comment-thread-pill \{[^}]*min-width: 36px;[^}]*height: 32px;/);
  assert.match(styles, /\.comment-thread-input \{[^}]*min-height: 44px;/);
  assert.match(component, /className="min-h-11"/);
});

test("the component is not wired into a view yet", () => {
  for (const view of ["../EditorPage.tsx", "./EditorPage.tsx", "LibraryPage", "AuthScreen"]) {
    assert.equal(component.includes(view), false, `the margin stays independent of ${view}`);
  }
});

test("an empty draft is dismissed by a pointer press outside its form and a typed one is kept", () => {
  assert.match(composer, /formRef\.current\?\.contains\(event\.target\)/);
  assert.match(composer, /if \(!empty\) return;/);
  assert.match(composer, /document\.addEventListener\("pointerdown", dismiss\)/);
});

test("the old document margin swallows and its narrow stacking rules are gone", () => {
  assert.equal(styles.includes(".editor-margin-open"), false);
  assert.equal(styles.includes(".editor-panel-open"), false);
  assert.equal(styles.includes(".editor-docs-rail"), false);
  assert.equal(styles.includes(".editor-comments-column"), false);
  assert.match(styles, /\.editor-workspace \{[^}]*grid-template-columns: minmax\(0, 1fr\);/);
});
