import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { defaultParseSearch, defaultStringifySearch } from "@tanstack/router-core";

import { queryKeys, type UserDirectoryFilter } from "../apps/dashboard/src/query/keys.ts";
import {
  FIRST_ADMIN_USERS_FILTER,
  adminUsersSearch,
  canvasRouteOf,
  canvasSearch,
  deckSearch,
  editorSearch,
  editorTabSearch,
  librarySearch,
  parseAdminUsersSearch,
  parseCanvasSearch,
  parseDeckSearch,
  parseEditorSearch,
  parseLibrarySearch,
  parseViewSearch,
  viewSearch,
} from "../apps/dashboard/src/lib/route-search.ts";

const SRC = "../apps/dashboard/src";
const ROUTER = `${SRC}/router.tsx`;
const LIBRARY = `${SRC}/library/LibraryPage.tsx`;
const ADMIN_USERS = `${SRC}/admin/AdminUsersPage.tsx`;

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");

test("an absent or unknown library filter normalizes to the default and a named filter round-trips", () => {
  assert.deepEqual(parseLibrarySearch({}), { filter: "all", kind: "all" });
  assert.deepEqual(parseLibrarySearch({ filter: "mine" }), { filter: "mine", kind: "all" });
  assert.deepEqual(parseLibrarySearch({ filter: "shared" }), { filter: "shared", kind: "all" });
  for (const filter of ["all", "mine", "shared"] as const) {
    assert.deepEqual(parseLibrarySearch(librarySearch(filter)), { filter, kind: "all" }, filter);
  }
  for (const bogus of ["everything", "", "MINE", 3, null, true, ["mine"]]) {
    assert.deepEqual(parseLibrarySearch({ filter: bogus }), { filter: "all", kind: "all" }, JSON.stringify(bogus));
  }
  assert.deepEqual(parseLibrarySearch({ filter: undefined }), { filter: "all", kind: "all" });
});

test("the directory page is a positive integer and anything else falls back to the first page", () => {
  assert.equal(FIRST_ADMIN_USERS_FILTER.page, 1);
  assert.equal(parseAdminUsersSearch({ page: "3" }).page, 3);
  assert.equal(parseAdminUsersSearch({ page: 3 }).page, 3);
  assert.equal(parseAdminUsersSearch({}).page, 1);
  for (const bogus of ["x", -1, "0", "2.5", "", " ", null, true]) {
    assert.equal(parseAdminUsersSearch({ page: bogus }).page, 1, JSON.stringify(bogus));
  }
});

test("the directory search is a trimmed string, never anything else", () => {
  assert.equal(parseAdminUsersSearch({ search: "  ada lovelace  " }).search, "ada lovelace");
  assert.equal(parseAdminUsersSearch({ search: "ada" }).search, "ada");
  assert.equal(parseAdminUsersSearch({}).search, "");
  assert.equal(parseAdminUsersSearch({ search: 42 }).search, "");
  assert.equal(parseAdminUsersSearch({ search: "   " }).search, "");
});

test("role, status and method accept only their union members and otherwise become null", () => {
  assert.equal(parseAdminUsersSearch({ role: "administrator" }).role, "administrator");
  assert.equal(parseAdminUsersSearch({ role: "member" }).role, "member");
  assert.equal(parseAdminUsersSearch({ role: "owner" }).role, null);
  assert.equal(parseAdminUsersSearch({}).role, null);
  assert.equal(parseAdminUsersSearch({ status: "deactivated" }).status, "deactivated");
  assert.equal(parseAdminUsersSearch({ status: "active" }).status, "active");
  assert.equal(parseAdminUsersSearch({ status: "suspended" }).status, null);
  assert.equal(parseAdminUsersSearch({}).status, null);
  assert.equal(parseAdminUsersSearch({ method: "github" }).method, "github");
  assert.equal(parseAdminUsersSearch({ method: "artiflow" }).method, "artiflow");
  assert.equal(parseAdminUsersSearch({ method: "magic" }).method, null);
  assert.equal(parseAdminUsersSearch({}).method, null);
  const parsed = parseAdminUsersSearch({ page: "2", search: " ada ", role: "member", method: "google" });
  assert.ok(
    Object.values(parsed).every((value) => value === null || ["string", "number"].includes(typeof value)),
    "every field of the parsed search is a primitive",
  );
});

test("the query key and the search param are the same normalized value", () => {
  const parsed = parseAdminUsersSearch({
    page: "2",
    search: " ada lovelace ",
    role: "member",
    status: "nope",
    method: "github",
  });
  const filter: UserDirectoryFilter = parsed;
  assert.deepEqual(parsed, { page: 2, search: "ada lovelace", role: "member", status: null, method: "github" });
  assert.deepEqual(
    queryKeys.admin.users(filter),
    ["admin", "users", { page: 2, search: "ada lovelace", role: "member", status: null, method: "github" }],
    "the key carries the normalized search itself",
  );
  assert.deepEqual(
    parseAdminUsersSearch(adminUsersSearch(parsed)),
    parsed,
    "the written params read back as themselves",
  );
  assert.deepEqual(
    adminUsersSearch(FIRST_ADMIN_USERS_FILTER),
    { page: 1 },
    "the untouched filters stay out of the URL",
  );
});

test("the routes derive their filters from validateSearch", () => {
  const router = read(ROUTER);
  assert.match(router, /parseLibrarySearch,/, "the library normalizer comes from the pure module");
  assert.match(router, /parseAdminUsersSearch,/);
  assert.match(
    router,
    /const validateLibrarySearch = \(search: LibrarySearchParams & SearchSchemaInput\) => parseLibrarySearch\(search\);/,
  );
  assert.match(router, /parseAdminUsersSearch\(search\);/, "the admin validator stays thin over the normalizer");
  assert.match(router, /path: "\/",\s*validateSearch: validateLibrarySearch,/);
  assert.match(router, /path: "\/library",\s*validateSearch: validateLibrarySearch,/);
  assert.match(router, /path: "\/admin\/users",\s*validateSearch: validateAdminUsersSearch,/);
  assert.match(router, /const \{ filter, kind \} = indexRoute\.useSearch\(\);/);
  assert.match(router, /const \{ filter, kind \} = libraryRoute\.useSearch\(\);/);
  assert.match(router, /const search = adminUsersRoute\.useSearch\(\);/);
  assert.match(router, /<LibraryPage filter=\{filter\} kind=\{kind\} \/>/);
  assert.match(router, /<AdminUsersPage filter=\{search\} \/>/);
});

test("the admin directory reads the route filter and writes changes through navigation", () => {
  const page = read(ADMIN_USERS);
  assert.doesNotMatch(page, /useState<AdminUserFilter>/, "the filter no longer lives in local state");
  assert.doesNotMatch(page, /setFilter\(/);
  assert.match(page, /export default function AdminUsersPage\(\{ filter \}: \{ filter: AdminUserFilter \}\)/);
  assert.match(page, /const navigate = useNavigate\(\);/);
  assert.match(
    page,
    /void navigate\(\{ to: "\/admin\/users", search: adminUsersSearch\(\{ \.\.\.filter, \.\.\.next \}\) \}\);/,
  );
  assert.match(page, /queryKey: queryKeys\.admin\.users\(filter\)/);
  assert.match(
    page,
    /key=\{filter\.search\}/,
    "the field resets from the route search, so back and forward stay coherent",
  );
  assert.match(page, /defaultValue=\{filter\.search\}/);
});

test("the library reads the route filter and navigates when the filter changes", () => {
  const library = read(LIBRARY);
  assert.doesNotMatch(library, /initialFilter/, "the one-shot read of window.location is gone");
  assert.doesNotMatch(library, /useState<LibraryFilter>/);
  assert.match(library, /filter = "all"/);
  assert.match(library, /const navigate = useNavigate\(\);/);
  assert.match(library, /void navigate\(\{ to: "\/", search: librarySearch\(next, kind\) \}\);/);
  assert.match(library, /void navigate\(\{ to: "\/", search: librarySearch\(filter, next\) \}\);/);
  assert.match(library, /onFilter=\{selectFilter\}/);
});

test("the editor tab is validated route search and the main tab stays off the URL", () => {
  assert.deepEqual(parseEditorSearch({}), {});
  assert.deepEqual(parseEditorSearch({ tab: "notes" }), { tab: "notes" });
  assert.deepEqual(parseEditorSearch({ tab: "notes-2" }), { tab: "notes-2" });
  for (const bogus of ["", "Main", "under score", 3, null, true, ["notes"]]) {
    assert.deepEqual(parseEditorSearch({ tab: bogus }), {}, JSON.stringify(bogus));
  }
  assert.deepEqual(editorTabSearch("main"), {}, "the main tab is the absence of a tab parameter");
  assert.deepEqual(editorTabSearch("notes"), { tab: "notes" });
  assert.deepEqual(editorTabSearch("Not A Tab"), {});
  assert.deepEqual(parseEditorSearch(editorTabSearch("notes")), { tab: "notes" });

  const router = read(ROUTER);
  assert.match(
    router,
    /const validateEditorSearch = \(search: EditorSearchParams & SearchSchemaInput\) => parseEditorSearch\(search\);/,
  );
  assert.match(router, /path: "\/edit\/\$artifactId",[\s\S]*?validateSearch: validateEditorSearch,/);

  const page = read(`${SRC}/doc/EditorPage.tsx`);
  assert.doesNotMatch(page, /tabFromSearch|window\.location\.search/, "the editor no longer reads the ambient URL");
  assert.match(page, /const \{ tab, revision \} = useSearch\(\{ from: "\/edit\/\$artifactId" \}\);/);
  assert.match(page, /const tabId = tab \?\? DEFAULT_TAB_ID;/);
});

test("the editor revision is route search, so a pinned version survives a reload", () => {
  const id = "0f6a3c1e-2f6a-4a3f-9f3e-8f1c2b4d5e6a";
  assert.deepEqual(parseEditorSearch({ revision: id }), { revision: id });
  assert.deepEqual(parseEditorSearch({ tab: "notes", revision: id }), { tab: "notes", revision: id });
  assert.deepEqual(parseEditorSearch({ revision: ` ${id} ` }), { revision: id }, "the id is trimmed");
  for (const bogus of ["   ", 3, null, true, ["x"], {}, "\u0000"]) {
    assert.deepEqual(parseEditorSearch({ revision: bogus }), {}, JSON.stringify(bogus));
  }
  assert.deepEqual(editorSearch({ tab: "main", revision: id }), { revision: id }, "the main tab stays off the URL");
  assert.deepEqual(editorSearch({ tab: "notes", revision: null }), { tab: "notes" }, "a cleared pin leaves the tab");
  assert.deepEqual(editorSearch({}), {});
  assert.deepEqual(parseEditorSearch(editorSearch({ tab: "notes", revision: id })), { tab: "notes", revision: id });

  const page = read(`${SRC}/doc/EditorPage.tsx`);
  assert.match(page, /const pinnedRevision = revision \?\? null;/, "the pinned revision is read from route search");
  assert.match(
    page,
    /const structured = document !== null && !switched && isDocDocument\(document\) \? document : null;/,
  );
  assert.match(
    page,
    /canEdit=\{embed \? false : detail\.canEdit === true && pinnedRevision === null\}/,
    "a pinned revision is never editable",
  );
  assert.match(
    page,
    /search: editorSearch\(\{ tab: tabId, revision: next, view: reading \? "read" : null, embed: embed \? "1" : null \}\),\n\s+replace: true,/,
    "opening and closing a revision rewrites the URL instead of the history and keeps the mode",
  );
});

test("the embed param parses into all four surface searches and rides their navigations", () => {
  const id = "0f6a3c1e-2f6a-4a3f-9f3e-8f1c2b4d5e6a";
  for (const bogus of ["true", "0", 2, -1, true, null, "", ["1"]]) {
    assert.deepEqual(parseEditorSearch({ embed: bogus }), {}, JSON.stringify(bogus));
    assert.deepEqual(parseCanvasSearch({ embed: bogus }), {}, JSON.stringify(bogus));
    assert.deepEqual(parseDeckSearch({ embed: bogus }), {}, JSON.stringify(bogus));
    assert.deepEqual(parseViewSearch({ embed: bogus }), {}, JSON.stringify(bogus));
  }
  const parsedUrl = defaultParseSearch("?embed=1") as Record<string, unknown>;
  assert.equal(parsedUrl.embed, 1, "the router default parser hands validateSearch the number 1");
  assert.deepEqual(parseEditorSearch(parsedUrl), { embed: "1" });
  assert.deepEqual(parseCanvasSearch(parsedUrl), { embed: "1" });
  assert.deepEqual(parseDeckSearch(parsedUrl), { embed: "1" });
  assert.deepEqual(parseViewSearch(parsedUrl), { embed: "1" });
  assert.deepEqual(parseEditorSearch({ embed: 1 }), { embed: "1" });
  assert.deepEqual(parseCanvasSearch({ embed: 1 }), { embed: "1" });
  assert.deepEqual(parseDeckSearch({ embed: 1 }), { embed: "1" });
  assert.deepEqual(parseViewSearch({ embed: 1 }), { embed: "1" });
  const editorUrl = "?embed=1&view=read&revision=0f6a3c1e-2f6a-4a3f-9f3e-8f1c2b4d5e6a";
  assert.deepEqual(parseEditorSearch(defaultParseSearch(editorUrl)), {
    embed: "1",
    view: "read",
    revision: "0f6a3c1e-2f6a-4a3f-9f3e-8f1c2b4d5e6a",
  });
  assert.deepEqual(parseCanvasSearch(defaultParseSearch("?embed=1&view=play&frame=home&width=390")), {
    embed: "1",
    view: "play",
    frame: "home",
    width: 390,
  });
  assert.deepEqual(parseDeckSearch(defaultParseSearch(`?embed=1&frame=slide-2&revision=${id}`)), {
    embed: "1",
    frame: "slide-2",
    revision: id,
  });
  assert.deepEqual(parseViewSearch(defaultParseSearch(`?embed=1&revision=${id}&view=focus`)), {
    embed: "1",
    revision: id,
    view: "focus",
  });
  for (const roundTrip of [
    [parseEditorSearch, editorSearch({ embed: "1", view: "read" })],
    [parseCanvasSearch, canvasSearch({ embed: "1", frame: "home" })],
    [parseDeckSearch, deckSearch({ frame: "f", embed: "1" })],
    [parseViewSearch, viewSearch({ revision: id, embed: "1" })],
  ] as const) {
    const [parse, search] = roundTrip;
    assert.deepEqual(
      parse(defaultParseSearch(defaultStringifySearch(search))),
      search,
      "a navigation keeps embed across the router serializer",
    );
  }
  assert.deepEqual(parseEditorSearch({ embed: "1" }), { embed: "1" });
  assert.deepEqual(parseEditorSearch({ embed: "1", view: "read", tab: "notes", revision: id }), {
    embed: "1",
    view: "read",
    tab: "notes",
    revision: id,
  });
  assert.deepEqual(editorSearch({ embed: "1", view: "read" }), { embed: "1", view: "read" });
  assert.deepEqual(editorSearch({ embed: null, view: "read" }), { view: "read" });

  assert.deepEqual(parseCanvasSearch({ embed: "1" }), { embed: "1" });
  const play = parseCanvasSearch({ embed: "1", view: "play", frame: "home" });
  assert.equal(play.embed, "1");
  assert.equal(play.view, "play");
  assert.equal(play.frame, "home");
  assert.deepEqual(parseCanvasSearch({ embed: "1", frame: "home" }), { embed: "1", frame: "home" });
  assert.equal(canvasRouteOf(parseCanvasSearch({ embed: "1" })).embed, "1");
  assert.equal(canvasRouteOf(parseCanvasSearch({})).embed, null, "an absent embed stays off the route");
  assert.deepEqual(parseCanvasSearch(canvasSearch({ embed: "1", frame: "home" })), { embed: "1", frame: "home" });

  assert.deepEqual(parseDeckSearch({ embed: "1" }), { embed: "1" });
  assert.deepEqual(parseDeckSearch({ frame: "f", revision: id, compare: id, embed: "1" }), {
    frame: "f",
    revision: id,
    compare: id,
    embed: "1",
  });
  assert.deepEqual(parseDeckSearch(deckSearch({ frame: "f", embed: "1" })), { frame: "f", embed: "1" });
  assert.deepEqual(parseDeckSearch(deckSearch({ frame: "f", embed: null })), { frame: "f" });

  assert.deepEqual(parseViewSearch({ embed: "1" }), { embed: "1" });
  assert.deepEqual(viewSearch({ embed: "1" }), { embed: "1" });
  assert.deepEqual(viewSearch({ revision: id, embed: "1" }), { revision: id, embed: "1" });
  assert.deepEqual(viewSearch({ embed: null }), {}, "an absent embed writes nothing");

  const editor = read(`${SRC}/doc/EditorPage.tsx`);
  assert.match(
    editor,
    /const embed = useSearch\(\{ from: "\/edit\/\$artifactId", select: \(search\) => search\.embed === "1" \}\);/,
  );
  assert.match(
    editor,
    /search: embed \? \{ \.\.\.nextRoute\.search, embed: "1" as const \} : nextRoute\.search/,
    "the reading toggle keeps the embed param",
  );
  const deck = read(`${SRC}/deck/DeckPage.tsx`);
  assert.match(
    deck,
    /const embed = useSearch\(\{ from: "\/deck\/\$artifactId", select: \(search\) => search\.embed === "1" \}\);/,
  );
  assert.match(deck, /embed: embed \? "1" : null,/);
  const html = read(`${SRC}/html/HtmlViewPage.tsx`);
  assert.match(
    html,
    /const embed = useSearch\(\{ from: "\/view\/\$artifactId", select: \(search\) => search\.embed === "1" \}\);/,
  );
  assert.match(html, /viewSearch\(\{ revision: next, embed: embed \? "1" : null \}\)/);
  const canvas = read(`${SRC}/canvas/CanvasEditorPage.tsx`);
  assert.match(canvas, /const embed = route\.embed === "1";/);
  assert.match(canvas, /\.\.\.\(embed \? \{ embed: "1" as const \} : \{\}\)/);
  const workspace = read(`${SRC}/canvas/canvas-workspace.tsx`);
  assert.match(workspace, /embed: route\.embed \?\? null,/);
  assert.match(workspace, /embed=\{route\.embed === "1"\}/);
});

test("the reading view lives in the editor address beside tab and revision", () => {
  const id = "0f6a3c1e-2f6a-4a3f-9f3e-8f1c2b4d5e6a";
  assert.deepEqual(parseEditorSearch({ view: "read" }), { view: "read" });
  assert.deepEqual(parseEditorSearch({ view: "read", tab: "notes", revision: id }), {
    view: "read",
    tab: "notes",
    revision: id,
  });
  for (const bogus of ["play", "READ", "", 1, null, true, ["read"], {}]) {
    assert.deepEqual(parseEditorSearch({ view: bogus }), {}, JSON.stringify(bogus));
  }
  assert.deepEqual(editorSearch({ view: "read" }), { view: "read" });
  assert.deepEqual(editorSearch({ view: null, tab: "notes", revision: id }), { tab: "notes", revision: id });
  assert.deepEqual(editorSearch({ tab: "main", view: "read" }), { view: "read" });
  assert.deepEqual(parseEditorSearch(editorSearch({ view: "read", tab: "notes", revision: id })), {
    view: "read",
    tab: "notes",
    revision: id,
  });
});
