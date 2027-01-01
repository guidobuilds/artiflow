import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

import { ACCESS_REASONS, type AccessReason } from "@artiflow/domain/artifact-access";

import * as artifact from "../apps/api/src/viewer/artifact.ts";
import * as theme from "../apps/api/src/viewer/chrome/theme.ts";
import {
  embedAttributes,
  embedLinkScript,
  embedStateOf,
  type EmbedState,
} from "../apps/api/src/viewer/embed-bridge.ts";
import type { ViewerChrome } from "../apps/api/src/viewer/model.ts";
import { prepareViewer } from "../apps/api/src/viewer/prepare.ts";
import * as markdownView from "../apps/api/src/viewer/views/markdown.ts";

const EXPECTED_STATES: Record<AccessReason, EmbedState> = {
  login: "login",
  expired: "login",
  denied: "denied",
  removed: "denied",
  missing: "missing",
  version: "missing",
  link: "missing",
  server: "error",
  net: "error",
};

test("embedStateOf maps every access reason to a deterministic state", () => {
  assert.deepEqual(Object.keys(EXPECTED_STATES).sort(), [...ACCESS_REASONS].sort());
  for (const reason of ACCESS_REASONS)
    assert.equal(embedStateOf(reason), EXPECTED_STATES[reason], `state of ${reason}`);
});

test("embedAttributes writes the state and only a UUID artifact id", () => {
  const id = randomUUID();
  assert.equal(embedAttributes("ready", id), ` data-embed-state="ready" data-embed-artifact="${id}"`);
  assert.equal(embedAttributes("denied", null), ' data-embed-state="denied"');
  assert.equal(embedAttributes("missing", undefined), ' data-embed-state="missing"');
  assert.equal(embedAttributes("error", ""), ' data-embed-state="error"');
  assert.equal(embedAttributes("ready", "not-a-uuid"), ' data-embed-state="ready"');
  assert.equal(embedAttributes("ready", `${id}"><script>`), ' data-embed-state="ready"');
});

test("accessPage and missingTargetPage add the embed state, and never a script, only when embed is requested", () => {
  const id = randomUUID();
  const plain = theme.accessPage({ reason: "login", returnTo: "/artifact/x" });
  assert.equal(plain.includes("data-embed-state"), false);
  assert.equal(plain.includes("data-embed-artifact"), false);
  assert.equal(plain.includes("<script>"), false);
  const embedded = theme.accessPage({ reason: "login", returnTo: "/artifact/x", embed: { artifactId: id } });
  assert.ok(embedded.includes(`<html lang="en" data-embed-state="login" data-embed-artifact="${id}">`));
  assert.equal(embedded.includes("<script"), false, "the access page policy forbids scripts");
  const expired = theme.accessPage({ reason: "expired", embed: { artifactId: "not-a-uuid" } });
  assert.ok(expired.includes('<html lang="en" data-embed-state="login">'));
  assert.equal(expired.includes("data-embed-artifact"), false);
  const targetPlain = theme.missingTargetPage("page", "/artifact/x");
  assert.equal(targetPlain.includes("data-embed-state"), false);
  assert.equal(targetPlain.includes("<script>"), false);
  const targetEmbed = theme.missingTargetPage("page", "/artifact/x", { artifactId: id });
  assert.ok(targetEmbed.includes(`<html lang="en" data-embed-state="missing" data-embed-artifact="${id}">`));
  assert.equal(targetEmbed.includes("<script"), false);
});

const ARTIFACT_ID = randomUUID();

const ARTIFACT_ROW = {
  id: ARTIFACT_ID,
  ownerId: "user-owner",
  kind: "canvas",
  title: "A canvas",
  revisionId: "revision-one",
  revisionNumber: 2,
  sha256: "a".repeat(64),
};

const modelOf = async (chrome: ViewerChrome) => {
  const base = await prepareViewer({
    db: {} as never,
    artifact: ARTIFACT_ROW,
    request: { kind: "public", token: "t".repeat(43), showComments: false },
    embed: chrome === "embed",
    source: null,
  });
  return { ...base, chrome };
};

const assertEmbeddedPage = (html: string, label: string) => {
  assert.ok(
    html.includes(`<html lang="en" data-embed-state="ready" data-embed-artifact="${ARTIFACT_ID}">`),
    `${label} carries the ready state and artifact id`,
  );
  const scriptAt = html.indexOf(`<script>\n${embedLinkScript()}\n</script>`);
  assert.ok(scriptAt >= 0, `${label} carries the embed link script`);
  assert.ok(scriptAt < html.indexOf("</body>"), `${label} places the link script before </body>`);
};

const assertPlainPage = (html: string, label: string) => {
  assert.ok(html.includes('<html lang="en"><head>'), `${label} keeps the plain html tag`);
  assert.equal(html.includes("data-embed-state"), false, `${label} carries no embed state`);
  assert.equal(html.includes(embedLinkScript()), false, `${label} carries no embed link script`);
};

test("embed chrome adds the ready state and link script to artifact and markdown pages", async () => {
  const embedModel = await modelOf("embed");
  const plainModel = await modelOf("none");
  const artifactEmbed = artifact.artifactView(embedModel, { srcdoc: "<p>x</p>" }).html;
  const artifactPlain = artifact.artifactView(plainModel, { srcdoc: "<p>x</p>" }).html;
  const markdownEmbed = markdownView.markdownView(embedModel, "<h1>x</h1>").html;
  const markdownPlain = markdownView.markdownView(plainModel, "<h1>x</h1>").html;
  assertEmbeddedPage(artifactEmbed, "artifact embed page");
  assertEmbeddedPage(markdownEmbed, "markdown embed page");
  assertPlainPage(artifactPlain, "artifact plain page");
  assertPlainPage(markdownPlain, "markdown plain page");
});

type FakeLinkEvent = {
  button: number;
  target: { closest: (selector: string) => unknown };
  defaultPrevented: boolean;
  propagationStopped: boolean;
  preventDefault: () => void;
  stopPropagation: () => void;
};

const linkEvent = (options: { href: string; button?: number; classes?: readonly string[] }): FakeLinkEvent => {
  const classes = options.classes ?? [];
  const anchor = {
    classList: { contains: (name: string) => classes.includes(name) },
    getAttribute: (name: string) => (name === "href" ? options.href : name === "class" ? classes.join(" ") : null),
  };
  const event: FakeLinkEvent = {
    button: options.button ?? 0,
    target: { closest: (selector: string) => (selector === "a[href]" ? anchor : null) },
    defaultPrevented: false,
    propagationStopped: false,
    preventDefault: () => {},
    stopPropagation: () => {},
  };
  event.preventDefault = () => {
    event.defaultPrevented = true;
  };
  event.stopPropagation = () => {
    event.propagationStopped = true;
  };
  return event;
};

const LOCATION_HREF = "https://artiflow.test/artifact/abc?embed=1";

const harness = (options: { opencode?: boolean; locationHref?: string } = {}) => {
  const parsed = new URL(options.locationHref ?? LOCATION_HREF);
  const assigned: string[] = [];
  const attributes = new Map<string, string>();
  const listeners = new Map<string, Array<{ fn: (event: FakeLinkEvent) => void; capture: boolean }>>();
  const location = {
    href: parsed.href,
    origin: parsed.origin,
    pathname: parsed.pathname,
    search: parsed.search,
    hash: parsed.hash,
    assign: (url: string) => {
      assigned.push(String(url));
    },
  };
  const document = {
    documentElement: {
      setAttribute: (name: string, value: string) => {
        attributes.set(name, value);
      },
    },
    addEventListener: (type: string, fn: (event: FakeLinkEvent) => void, capture = false) => {
      const list = listeners.get(type) ?? [];
      list.push({ fn, capture });
      listeners.set(type, list);
    },
  };
  const window = options.opencode === false ? {} : { opencode: {} };
  runInNewContext(embedLinkScript(), { window, document, location, URL });
  const fire = (type: string, event: FakeLinkEvent) => {
    for (const listener of listeners.get(type) ?? []) listener.fn(event);
  };
  return { fire, assigned, attributes, listeners };
};

test("the link script listens in capture phase and leaves pages without window.opencode untouched", () => {
  const { fire, assigned, attributes, listeners } = harness({ opencode: false });
  assert.equal(listeners.get("click")?.[0]?.capture, true);
  assert.equal(listeners.get("auxclick")?.[0]?.capture, true);
  const event = linkEvent({ href: "https://example.com/docs" });
  fire("click", event);
  assert.equal(event.defaultPrevented, false);
  assert.equal(event.propagationStopped, false);
  assert.equal(assigned.length, 0);
  assert.equal(attributes.size, 0);
});

test("external https links are prevented and published", () => {
  const { fire, attributes } = harness();
  const event = linkEvent({ href: "https://example.com/docs?x=1" });
  fire("click", event);
  assert.equal(event.defaultPrevented, true);
  assert.equal(event.propagationStopped, true);
  assert.equal(attributes.get("data-embed-open"), "https://example.com/docs?x=1");
});

test("Open in Artiflow publishes the artifact URL without embed", () => {
  const { fire, attributes } = harness();
  const event = linkEvent({ href: "/artifact/abc?embed=1", classes: ["vembed-open"] });
  fire("click", event);
  assert.equal(event.defaultPrevented, true);
  assert.equal(event.propagationStopped, true);
  assert.equal(attributes.get("data-embed-open"), "https://artiflow.test/artifact/abc");
});

test("/library is prevented and published", () => {
  const { fire, attributes } = harness();
  const event = linkEvent({ href: "/library?embed=1" });
  fire("click", event);
  assert.equal(event.defaultPrevented, true);
  assert.equal(attributes.get("data-embed-open"), "https://artiflow.test/library");
});

test("javascript links are prevented without publishing", () => {
  const { fire, assigned, attributes } = harness();
  const event = linkEvent({ href: "javascript:alert(1)" });
  fire("click", event);
  assert.equal(event.defaultPrevented, true);
  assert.equal(event.propagationStopped, true);
  assert.equal(attributes.has("data-embed-open"), false);
  assert.equal(assigned.length, 0);
});

test("hash-only links are left untouched", () => {
  const { fire, assigned, attributes } = harness();
  const event = linkEvent({ href: "#section" });
  fire("click", event);
  assert.equal(event.defaultPrevented, false);
  assert.equal(event.propagationStopped, false);
  assert.equal(attributes.size, 0);
  assert.equal(assigned.length, 0);
});

test("same-artifact links keep embed mode through location.assign", () => {
  const { fire, assigned } = harness({ locationHref: "https://artiflow.test/artifact/abc?frame=old" });
  const event = linkEvent({ href: "/artifact/abc?frame=x" });
  fire("click", event);
  assert.equal(event.defaultPrevented, true);
  assert.equal(assigned.length, 1);
  const url = new URL(assigned[0] ?? "");
  assert.equal(url.pathname, "/artifact/abc");
  assert.equal(url.searchParams.get("frame"), "x");
  assert.equal(url.searchParams.get("embed"), "1");
});

test("middle click is handled on auxclick", () => {
  const { fire, attributes } = harness();
  const event = linkEvent({ href: "https://example.com/middle", button: 1 });
  fire("auxclick", event);
  assert.equal(event.defaultPrevented, true);
  assert.equal(event.propagationStopped, true);
  assert.equal(attributes.get("data-embed-open"), "https://example.com/middle");
});

test("right click is left untouched", () => {
  const { fire, assigned, attributes } = harness();
  const event = linkEvent({ href: "https://example.com/right", button: 2 });
  fire("auxclick", event);
  assert.equal(event.defaultPrevented, false);
  assert.equal(event.propagationStopped, false);
  assert.equal(attributes.size, 0);
  assert.equal(assigned.length, 0);
});
