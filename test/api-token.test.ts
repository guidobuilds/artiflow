import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const scriptPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../scripts/api-token.mjs");
const modulePath = "../scripts/api-token.mjs";

type TokenModule = {
  parseArgs: (argv: string[]) => { origin: string | null; scope: string | null; help: boolean; error?: string };
  normalizeOrigin: (value: string) => { origin?: string; error?: string };
  pkcePair: () => { verifier: string; challenge: string };
  buildAuthorizeUrl: (input: {
    authorizationEndpoint: string;
    clientId: string;
    redirectUri: string;
    scope: string;
    state: string;
    codeChallenge: string;
    resource: string;
  }) => string;
  authorizationServerMetadataUrl: (issuer: string) => string;
};

const tokenModule = (await import(modulePath)) as TokenModule;

const run = (args: string[]) => spawnSync(process.execPath, [scriptPath, ...args], { encoding: "utf8" });

test("argument parsing reads both flag forms and reports unknown flags", () => {
  assert.deepEqual(tokenModule.parseArgs(["--origin", "https://artifacts.example.com", "--scope", "artifacts:read"]), {
    origin: "https://artifacts.example.com",
    scope: "artifacts:read",
    help: false,
  });
  assert.deepEqual(tokenModule.parseArgs(["--origin=https://artifacts.example.com", "--scope=a b"]), {
    origin: "https://artifacts.example.com",
    scope: "a b",
    help: false,
  });
  assert.equal(tokenModule.parseArgs(["--help"]).help, true);
  assert.equal(tokenModule.parseArgs(["--wat"]).error, "unknown option: --wat");
  assert.equal(tokenModule.parseArgs(["--origin"]).error, "--origin needs a value");
});

test("the origin must be a bare http or https origin", () => {
  assert.equal(tokenModule.normalizeOrigin("https://artifacts.example.com/").origin, "https://artifacts.example.com");
  assert.equal(tokenModule.normalizeOrigin("http://127.0.0.1:8787").origin, "http://127.0.0.1:8787");
  assert.ok(tokenModule.normalizeOrigin("ftp://artifacts.example.com").error);
  assert.ok(tokenModule.normalizeOrigin("https://artifacts.example.com/api").error);
  assert.ok(tokenModule.normalizeOrigin("not a url").error);
});

test("PKCE uses S256 and the authorize URL names the API resource", () => {
  const pair = tokenModule.pkcePair();
  assert.equal(pair.verifier.length >= 43, true);
  assert.equal(pair.challenge.length, 43);
  const url = new URL(
    tokenModule.buildAuthorizeUrl({
      authorizationEndpoint: "https://artifacts.example.com/api/auth/oauth2/authorize",
      clientId: "client-1",
      redirectUri: "http://127.0.0.1:4919/callback",
      scope: "artifacts:read artifacts:write",
      state: "state-1",
      codeChallenge: pair.challenge,
      resource: "https://artifacts.example.com/api/v1",
    }),
  );
  assert.equal(url.searchParams.get("response_type"), "code");
  assert.equal(url.searchParams.get("client_id"), "client-1");
  assert.equal(url.searchParams.get("redirect_uri"), "http://127.0.0.1:4919/callback");
  assert.equal(url.searchParams.get("scope"), "artifacts:read artifacts:write");
  assert.equal(url.searchParams.get("state"), "state-1");
  assert.equal(url.searchParams.get("code_challenge"), pair.challenge);
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(url.searchParams.get("resource"), "https://artifacts.example.com/api/v1");
});

test("authorization server metadata keeps the issuer path", () => {
  assert.equal(
    tokenModule.authorizationServerMetadataUrl("https://artifacts.example.com/api/auth"),
    "https://artifacts.example.com/.well-known/oauth-authorization-server/api/auth",
  );
  assert.equal(
    tokenModule.authorizationServerMetadataUrl("https://artifacts.example.com/api/auth/"),
    "https://artifacts.example.com/.well-known/oauth-authorization-server/api/auth",
  );
});

test("--help prints usage and exits 0", () => {
  const result = run(["--help"]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /Usage: bun run api:token/);
});

test("missing arguments and unknown flags exit 2", () => {
  const missing = run([]);
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /--origin and --scope are required/);

  const noScope = run(["--origin", "https://artifacts.example.com"]);
  assert.equal(noScope.status, 2);

  const unknown = run(["--wat"]);
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /unknown option: --wat/);
});
