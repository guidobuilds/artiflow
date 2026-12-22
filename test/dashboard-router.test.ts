import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";

import { defaultParseSearch, defaultStringifySearch } from "@tanstack/router-core";

import { parseConsentSearch } from "../apps/dashboard/src/lib/auth-client.ts";

const ROUTER = "../apps/dashboard/src/router.tsx";
const LOADERS = "../apps/dashboard/src/access/artifact-loaders.ts";
const MAIN = "../apps/dashboard/src/main.tsx";

const SIGNED_BA_PARAMS = [
  "ba_iat",
  "ba_param",
  "client_id",
  "code_challenge",
  "code_challenge_method",
  "exp",
  "redirect_uri",
  "resource",
  "response_type",
  "scope",
  "state",
];
const SIGNED_SIG = "I0lT2L1w3v+8aX4lJAPwUVuGNtqS8dObb2ngH6PGI8Q=";
const SIGNED_EXP = "1840000000";
const SIGNED_CONSENT_QUERY = [
  "response_type=code",
  `redirect_uri=${encodeURIComponent("http://127.0.0.1:8123/callback")}`,
  "scope=artifacts%3Aread+artifacts%3Awrite+comments%3Awrite+shares%3Amanage+offline_access",
  "state=diag",
  "client_id=local-agent",
  `code_challenge=${encodeURIComponent("HaT-FVIXsRs09ac0zpEZ4vcq4n14Fzu4-xRDxEq4THo")}`,
  "code_challenge_method=S256",
  `resource=${encodeURIComponent("https://artiflow.invalid/api/v1")}`,
  `exp=${SIGNED_EXP}`,
  "ba_iat=1789999500000",
  ...SIGNED_BA_PARAMS.map((name) => `ba_param=${name}`),
  `sig=${encodeURIComponent(SIGNED_SIG)}`,
].join("&");

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");

function routeBlock(router: string, path: string): string {
  for (const candidate of router.split("createRoute({").slice(1)) {
    const block = candidate.split("\n});")[0]!;
    if (block.includes(`path: "${path}"`)) return block;
  }
  throw new Error(`the router no longer declares ${path}`);
}

test("the router owns the route tree and carries the query client", () => {
  const router = read(ROUTER);
  assert.match(router, /createRootRouteWithContext<\{ queryClient: QueryClient \}>\(\)/);
  assert.match(router, /import \{ queryClient \} from "\.\/query\/client\.ts";/);
  assert.match(router, /context: \{ queryClient \}/);
  assert.match(read("../apps/dashboard/src/query/client.ts"), /export const queryClient = createQueryClient\(\);/);
  assert.match(read("../apps/dashboard/src/query/provider.tsx"), /import \{ queryClient \} from "\.\/client\.ts";/);
  assert.doesNotMatch(router, /createFileRoute|routeTree\.gen/);
  assert.doesNotMatch(read("../apps/dashboard/vite.config.ts"), /tanstack/i);
  assert.equal(existsSync(new URL("../apps/dashboard/src/routeTree.gen.ts", import.meta.url)), false);
});

test("every path the entry dispatched still mounts the same screen", () => {
  const router = read(ROUTER);
  const routes = [
    ["/", "component: IndexRoute"],
    ["/library", "component: LibraryRoute"],
    ["/connect", "component: ConnectRoute"],
    ["/login", "component: LoginRoute"],
    ["/register", "component: RegisterRoute"],
    ["/reset-password", "component: ResetRoute"],
    ["/consent", "component: ConsentRoute"],
    ["/account", "component: AccountPage"],
    ["/admin/users", "component: AdminUsersRoute"],
    ["/admin/access", "component: AdminAccessPage"],
    ["/admin/sso", "component: AdminSsoPage"],
    ["/admin/password-policy", "component: AdminPasswordPolicyPage"],
    ["/admin/email", "component: AdminEmailPage"],
    ["/admin/invitations", "component: AdminInvitationsPage"],
    ["/edit/$artifactId", "component: EditorRoute"],
    ["/canvas/$artifactId", "component: CanvasRoute"],
    ["/deck/$artifactId", "component: DeckRoute"],
    ["/view/$artifactId", "component: ViewRoute"],
  ] as const;
  for (const [path, component] of routes) {
    assert.ok(router.includes(`path: "${path}"`), `the router keeps the ${path} route`);
    assert.ok(router.includes(component), `the ${path} route mounts ${component.slice("component: ".length)}`);
  }
  assert.match(router, /<LibraryPage connect \/>/);
  assert.match(router, /<LibraryPage filter=\{filter\} kind=\{kind\} \/>/);
  assert.match(router, /<AdminUsersPage filter=\{search\} \/>/);
  assert.match(router, /<EditorPage artifactId=\{artifactId\} \/>/);
  assert.match(router, /<CanvasEditorPage artifactId=\{artifactId\} route=\{canvasRouteOf\(search\)\} \/>/);
  const loaders = read(LOADERS);
  assert.match(loaders, /presentMigrationOf\(Object\.fromEntries\(new URLSearchParams\(location\.searchStr\)\)\)/);
  assert.match(loaders, /search: canvasSearch\(migrated\),\s*replace: true,/);
  assert.match(
    router,
    /<DeckPage\s+artifactId=\{artifactId\}\s+frame=\{search\.frame \?\? null\}\s+revision=\{search\.revision \?\? null\}\s+compare=\{search\.compare \?\? null\}\s+\/>/,
  );
});

test("the consent and login screens forward the raw signed oauth query", () => {
  const router = read(ROUTER);
  assert.match(router, /function LoginRoute\(\) \{\s*return <LoginPage search=\{window\.location\.search\} \/>;/);
  assert.match(router, /function ConsentRoute\(\) \{\s*return <ConsentPage search=\{window\.location\.search\} \/>;/);
  assert.doesNotMatch(router, /<LoginPage search=\{location\./);
  assert.doesNotMatch(router, /<ConsentPage search=\{location\./);
  assert.doesNotMatch(router, /<ConsentPage search=\{[^}]*searchStr/);
  assert.match(
    router,
    /function RegisterRoute\(\) \{\s*const location = useLocation\(\);\s*return <RegisterPage hash=\{fragmentOf\(location\.hash\)\} \/>;/,
  );
  assert.match(
    router,
    /function ResetRoute\(\) \{\s*const location = useLocation\(\);\s*return <ResetPage hash=\{fragmentOf\(location\.hash\)\} \/>;/,
  );
  assert.match(router, /\n  useLocation,\n/);
  assert.match(router, /function fragmentOf\(hash: string\): string \{\s*return hash === "" \? "" : `#\$\{hash\}`;/);
});

test("an unknown path still renders the not-found page", () => {
  const router = read(ROUTER);
  assert.match(router, /import NotFoundPage from "\.\/components\/app\/NotFoundPage\.tsx";/);
  assert.match(router, /notFoundComponent: NotFoundPage/);
  assert.doesNotMatch(read(MAIN), /NotFoundPage/);
});

test("a failed route offers a retry that resets the query error boundary", () => {
  const router = read(ROUTER);
  assert.match(router, /errorComponent: RouteError/);
  assert.match(router, /const queryErrorResetBoundary = useQueryErrorResetBoundary\(\);/);
  assert.match(
    router,
    /useEffect\(\(\) => \{\s*queryErrorResetBoundary\.reset\(\);\s*\}, \[queryErrorResetBoundary\]\);/,
  );
  assert.match(router, /onClick=\{reset\}/);
});

test("the entry mounts the router inside the unchanged provider stack", () => {
  const main = read(MAIN);
  assert.match(main, /import \{ router \} from "\.\/router\.tsx";/);
  assert.match(main, /import \{ RouterProvider \} from "@tanstack\/react-router";/);
  assert.match(main, /import "\.\/styles\/globals\.css";/);
  assert.match(
    main,
    /<StrictMode>\s*<QueryProvider>\s*<ThemeProvider>\s*<TooltipProvider>\s*<ToastProvider>\s*<RouterProvider router=\{router\} \/>\s*(?:<Retouche config=\{retoucheConfig\} \/>\s*)?<\/ToastProvider>\s*<\/TooltipProvider>\s*<\/ThemeProvider>\s*<\/QueryProvider>\s*<\/StrictMode>/,
  );
  assert.doesNotMatch(main, /window\.location/);
});

test("nothing dehydrates or hydrates the query cache", () => {
  for (const path of [ROUTER, MAIN]) {
    assert.doesNotMatch(read(path), /dehydrate|hydrate/i, path);
  }
});

test("the detail routes prefetch their read on intent", () => {
  const router = read(ROUTER);
  const loaders = read(LOADERS);
  assert.match(loaders, /import \{ getDocument \} from "\.\.\/lib\/editor-api\.ts";/);
  assert.match(loaders, /import \{ getPublishedScene, getScene \} from "\.\.\/canvas\/scene-api\.ts";/);
  assert.match(router, /defaultPreload: "intent"/);
  assert.match(
    loaders,
    /async function prefetchDocument\(\{[\s\S]*?queryKey: queryKeys\.artifact\.document\(params\.artifactId\)[\s\S]*?queryFn: \(\) => getDocument\(params\.artifactId\)/,
  );
  assert.match(
    loaders,
    /async function prefetchScene\(\{[\s\S]*?queryKey: queryKeys\.artifact\.published\(params\.artifactId\)[\s\S]*?queryFn: \(\) => getPublishedScene\(params\.artifactId\)/,
    "the canvas route asks for the published read, which every requester may see",
  );
  assert.match(
    loaders,
    /canvasOpeningOf\(published\)\.kind !== "edit"[\s\S]*?queryKey: queryKeys\.artifact\.scene\(params\.artifactId\)[\s\S]*?queryFn: \(\) => getScene\(params\.artifactId\)/,
    "only an editor also prefetches the draft",
  );
  assert.match(router, /path: "\/edit\/\$artifactId",\s*loader: prefetchDocument,/);
  assert.match(
    router,
    /path: "\/canvas\/\$artifactId",\s*validateSearch: validateCanvasSearch,\s*loader: prefetchScene,/,
    "the canvas route validates its search, normalizes the legacy present and still prefetches the published read",
  );
  for (const route of ["/edit/$artifactId", "/canvas/$artifactId", "/deck/$artifactId", "/view/$artifactId"])
    assert.doesNotMatch(routeBlock(router, route), /beforeLoad: requireSession/, route);
  assert.match(router, /const ArtifactAccessGate|ArtifactAccessGate/);
  assert.match(router, /<ArtifactAccessGate key=\{artifactId\} artifactId=\{artifactId\}>/);
});

test("the dashboard leaves tanstack's default search round-trip to the unsigned routes", () => {
  const router = read(ROUTER);
  assert.doesNotMatch(router, /parseSearch:|stringifySearch:/);
  assert.doesNotMatch(read(MAIN), /parseSearch:|stringifySearch:/);
});

test("the tanstack search round-trip rewrites the server's signed consent query", () => {
  const search = `?${SIGNED_CONSENT_QUERY}`;
  const roundTrip = `?${defaultStringifySearch(defaultParseSearch(search))}`;
  assert.notEqual(roundTrip, search);
  const params = new URLSearchParams(roundTrip);
  const baParam = params.getAll("ba_param");
  assert.equal(baParam.length, 1);
  assert.deepEqual(JSON.parse(baParam[0] as string), SIGNED_BA_PARAMS);
  assert.equal(params.get("sig"), SIGNED_SIG);
  assert.equal(params.get("exp"), SIGNED_EXP);
});

test("a browser navigation preserves the signed query byte for byte", () => {
  const url = new URL(`https://artiflow.invalid/consent?${SIGNED_CONSENT_QUERY}`);
  assert.equal(url.search, `?${SIGNED_CONSENT_QUERY}`);
  const request = parseConsentSearch(url.search);
  assert.ok(request);
  assert.equal(request.oauthQuery, SIGNED_CONSENT_QUERY);
  assert.deepEqual(request.scopes, [
    "artifacts:read",
    "artifacts:write",
    "comments:write",
    "shares:manage",
    "offline_access",
  ]);
  assert.equal(request.resource, "https://artiflow.invalid/api/v1");
  assert.deepEqual(new URLSearchParams(request.oauthQuery).getAll("ba_param"), SIGNED_BA_PARAMS);
});
