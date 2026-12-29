import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

import { ACCESS_REASONS, accessScreenOf } from "../packages/domain/src/access/artifact-access.ts";
import { artifactControlsOf } from "@artiflow/domain/artifact-controls";
import type { ArtifactAccess } from "@artiflow/domain/comment-permissions";

const configFile = fileURLToPath(new URL("../apps/dashboard/vite.config.ts", import.meta.url));
const server = await createServer({
  configFile,
  appType: "custom",
  server: { middlewareMode: true },
  logLevel: "silent",
});

let screenModule: Record<string, unknown>;
try {
  screenModule = await server.ssrLoadModule("/src/access/access-screen.tsx");
} catch (error) {
  await server.close();
  throw error;
}

after(async () => {
  await server.close();
});

type ScreenProps = {
  reason: (typeof ACCESS_REASONS)[number];
  email?: string | null;
  versionNumber?: number | null;
  returnTo?: string;
  focusTitle?: boolean;
  onRetry?: () => void;
};

const AccessScreen = screenModule.AccessScreen as ComponentType<ScreenProps>;

const render = (props: ScreenProps): string => renderToStaticMarkup(createElement(AccessScreen, props));

const source = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");

const ACCESS_DIR = fileURLToPath(new URL("../apps/dashboard/src/access", import.meta.url));

const BACK = 'aria-label="Back to library"';

test("each screen renders its title, text, actions and icon with or without the back button", () => {
  const backHidden = new Set(["login", "link", "expired"]);
  for (const reason of ACCESS_REASONS) {
    const screen = accessScreenOf(reason, { email: "rita@example.test", versionNumber: 9 });
    const html = render({ reason, email: "rita@example.test", versionNumber: 9, returnTo: "/view/a?x=1#thread" });
    assert.ok(html.includes(`<h1`), `${reason} has a page h1`);
    assert.ok(html.includes(screen.title), `${reason} title`);
    assert.ok(html.includes(screen.text), `${reason} text`);
    assert.equal(html.includes(BACK), !backHidden.has(reason), `${reason} back button visibility`);
    assert.ok(html.includes("@container"), "the screen establishes a container for its narrow rules");
    assert.ok(html.includes("bg-bg") && html.includes("text-fg"));
    assert.ok(html.includes("h-[52px]") && html.includes("border-b") && html.includes("border-line"));
    assert.ok(html.includes("size-[46px]") && html.includes("text-accent-text"));
    assert.ok(html.includes('stroke-width="1.1"'), "the icon keeps the drawn stroke");
    assert.ok(html.includes("text-[32px]") && html.includes("@max-[680px]:text-[27px]"));
    assert.ok(html.includes("max-w-[42ch]") && html.includes("text-fg-muted"));
    assert.ok(
      html.includes("mb-[17.5px]") && html.includes("mt-[14px]") && html.includes("mt-[24.5px]"),
      "the drawn vertical spacing matches the prototype",
    );
    assert.ok(html.includes("gap-2.5"));
    for (const action of screen.actions) assert.ok(html.includes(action.label), `${reason} action ${action.label}`);
    if (!backHidden.has(reason)) {
      assert.ok(html.includes("@max-[680px]:size-11"), "the narrow back target is at least 44px");
    }
  }
  assert.ok(render({ reason: "missing" }).includes(BACK));
  assert.equal(render({ reason: "login" }).includes("Back to library"), false);
  assert.equal(render({ reason: "link" }).includes("Back to library"), false);
  assert.equal(render({ reason: "expired" }).includes("Back to library"), false);
});

test("the login, switch account and current version actions point at the right addresses", () => {
  const login = render({ reason: "login", returnTo: "/view/a?x=1#thread" });
  assert.ok(login.includes('href="/login?return=%2Fview%2Fa%3Fx%3D1%23thread"'));
  const denied = render({ reason: "denied", email: "rita@example.test", returnTo: "/artifact/a?revision=old" });
  assert.ok(denied.includes("You’re signed in as rita@example.test."));
  assert.ok(denied.includes(">Switch account</button>"));
  assert.ok(denied.includes('href="/library"'));
  const version = render({
    reason: "version",
    versionNumber: 9,
    returnTo: "/canvas/a?revision=old&compare=cur&frame=home",
  });
  assert.ok(version.includes("Version 9 doesn’t."));
  assert.ok(version.includes('href="/canvas/a?frame=home"'));
  const retry = render({ reason: "net", onRetry: () => {} });
  assert.ok(retry.includes(">Try again</button>"));
});

test("screen behavior keeps focus, title, sign out and online retry wired", () => {
  const screen = source("../apps/dashboard/src/access/access-screen.tsx");
  const gate = source("../apps/dashboard/src/access/access-gate.tsx");
  const api = source("../apps/dashboard/src/access/access-api.ts");
  assert.match(screen, /document\.title = screen\.title/);
  assert.match(screen, /if \(focusTitle\) heading\.current\?\.focus\(\)/);
  assert.match(screen, /tabIndex=\{-1\}/);
  assert.match(screen, /signOut\(\)\.then\(\(\) => \{\s*window\.location\.assign\(loginReturnHref\(address\)\);/);
  assert.match(screen, /if \(recovered && reason === "net" && onRetry !== undefined\) onRetry\(\);/);
  assert.match(api, /\/api\/artifacts\/\$\{encodeURIComponent\(artifactId\)\}\/access/);
  assert.match(gate, /queryKey: queryKeys\.artifact\.detail\(artifactId\)/);
  assert.equal(
    (gate.match(/queryKeys\.artifact\.detail/g) ?? []).length,
    1,
    "the gate does not add a second detail query",
  );
  assert.match(gate, /enabled: signedIn/);
  assert.equal((gate.match(/networkMode: "always"/g) ?? []).length, 4, "session, detail, access and retry run offline");
  assert.match(gate, /const holdNet = \(retrying \|\| reconnected\) && previousScreen\.current === "net";/);
  assert.match(gate, /retrying: holdNet/);
  assert.match(gate, /if \(changed && online\) retryRef\.current\(\);/);
  assert.match(gate, /refetchOnWindowFocus: opened/);
  assert.match(gate, /const ACCESS_POLL_MS = 30_000;/);
  assert.match(gate, /refetchInterval: opened \? ACCESS_POLL_MS : false/);
  assert.match(gate, /refetchIntervalInBackground: false/);
  assert.match(gate, /queryFn: \(\) => getArtifactAccess\(artifactId\)/);
  assert.match(gate, /enabled: signedIn && needsProbe/);
  assert.match(
    gate,
    /queryKey: \["artifact", artifactId, "access", detail\.dataUpdatedAt, detailFailure\?\.code \?\? "none"\]/,
  );
  assert.match(gate, /accessFailureOf\(\{ code: detailFailure\.code, state: "closed" \}\)\.kind === "ask"/);
  assert.match(gate, /accessGateView\(\{/);
  assert.match(gate, /className=\{view\.hidden \? "hidden" : "contents"\}/);
  assert.match(gate, /hidden=\{view\.hidden \|\| undefined\}/);
  assert.match(gate, /inert=\{view\.hidden \|\| undefined\}/);
  assert.match(gate, /aria-hidden=\{view\.hidden \|\| undefined\}/);
  assert.match(gate, /tabIndex=\{-1\}/);
  assert.match(gate, /container\.focus\(\{ preventScroll: true \}\)/);
  assert.match(gate, /container\.querySelector<HTMLElement>/);
  assert.match(gate, /session\.data\?\.email \?\? null/);
  assert.doesNotMatch(gate, /getArtifactAccess\(artifactId\)\.then/);
  assert.doesNotMatch(gate, /return <AccessScreen reason="login"/);
  assert.equal((gate.match(/\n  return \(/g) ?? []).length, 1, "the gate has one return after its hooks");

  const pages = [
    { screen: "doc/EditorPage.tsx" },
    {
      screen: "html/HtmlViewPage.tsx",
      lastGood: "html/use-page-document.ts",
      files: [
        "html/HtmlViewPage.tsx",
        "html/html-notice.tsx",
        "html/html-refresh.ts",
        "html/use-page-conflict.ts",
        "html/use-page-document.ts",
        "html/use-page-draft.ts",
        "html/use-page-keys.ts",
        "html/use-page-shortcuts.ts",
        "html/use-page-zoom.ts",
      ],
    },
    { screen: "deck/DeckPage.tsx" },
    { screen: "canvas/CanvasEditorPage.tsx" },
  ];
  for (const { screen: page, lastGood = page, files = [page] } of pages) {
    const read = (file: string) => source(`../apps/dashboard/src/${file}`);
    assert.match(read(lastGood), /useLastGood\(/, `${page} uses one last-good hook`);
    assert.match(read(page), /AccessFailureScreen/, `${page} uses one failure screen component`);
    assert.doesNotMatch(
      files.map(read).join("\n"),
      /(?:const|let)\s+last(?:Detail|Published|Loaded|Document)\s*=\s*useRef/,
      `${page} keeps no hand-rolled ref`,
    );
  }
  const failure = source("../apps/dashboard/src/access/access-failure-screen.tsx");
  assert.match(failure, /accessFailureOf\(\{/);
  assert.match(failure, /code: version && code === "not_found" \? "revision_not_found" : code/);
  assert.match(failure, /access: "missing"/);
  const utils = source("../apps/dashboard/src/lib/utils.ts");
  assert.match(utils, /export \{ safeInternalPath \} from "@artiflow\/domain\/artifact-access";/);
  assert.doesNotMatch(utils, /export function safeInternalPath/);
  const guards = source("../apps/dashboard/src/auth/route-guards.ts");
  assert.match(guards, /import \{ loginReturnHref, safeInternalPath \} from "@artiflow\/domain\/artifact-access";/);
  assert.doesNotMatch(guards, /\/login\?return=/);
  assert.doesNotMatch(screen, /safeInternalPath|loginHrefFor/);
  const sharing = source("../apps/api/src/routes/sharing.ts");
  assert.doesNotMatch(sharing, /function publicLinkState\(/);
  assert.match(source("../apps/api/src/application/public-links/link.ts"), /export function publicLinkState\(/);
  assert.doesNotMatch(sharing, /async function sharePageRow/);
});

test("every surface offers Share to the owner only, as the server does", () => {
  const header = source("../apps/dashboard/src/doc/doc-header.tsx");
  assert.match(header, /const canShare = canEdit && !embed && role === "owner";/);
  const share = (access: ArtifactAccess, artifact: "canvas" | "deck" | "html") =>
    artifactControlsOf({
      access,
      artifact,
      entry: "app",
      phase: "ready",
      playing: false,
      agentWorking: false,
      step: null,
      fixedWidth: false,
    }).share.kind;
  for (const artifact of ["canvas", "deck", "html"] as const) {
    assert.equal(share("owner", artifact), "enabled", artifact);
    for (const access of ["editor", "commenter", "reader"] as const)
      assert.equal(share(access, artifact), "absent", `${artifact} ${access}`);
  }
});

test("the access files use tokens rather than loose colors", () => {
  for (const name of readdirSync(ACCESS_DIR)) {
    const file = join(ACCESS_DIR, name);
    const text = readFileSync(file, "utf8");
    assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(text), false, `${name} carries no loose hex color`);
  }
});
