#!/usr/bin/env node
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";

const USAGE = `Usage: bun run api:token -- --origin <origin> --scope "<scopes>"

Requests OAuth 2.1 access token for an Artiflow instance API with a browser sign-in.

Options:
  --origin <url>    Instance origin, for example https://artifacts.example.com
  --scope <scopes>  Space-separated scopes, for example "artifacts:read artifacts:write"
  -h, --help        Print this help

Exit codes:
  0  token printed to stdout
  1  the authorization server refused the request
  2  usage error
`;

const CLIENT_NAME = "Artiflow API token CLI";

export function parseArgs(argv) {
  const result = { origin: null, scope: null, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "-h" || argument === "--help") {
      result.help = true;
      continue;
    }
    const equals = argument.indexOf("=");
    const flag = equals === -1 ? argument : argument.slice(0, equals);
    if (flag !== "--origin" && flag !== "--scope") return { error: `unknown option: ${flag}` };
    const value = equals === -1 ? argv[(index += 1)] : argument.slice(equals + 1);
    if (value === undefined || value === "") return { error: `${flag} needs a value` };
    if (flag === "--origin") result.origin = value;
    if (flag === "--scope") result.scope = value;
  }
  return result;
}

export function normalizeOrigin(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return { error: "--origin must be an absolute http or https URL" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return { error: "--origin must use http or https" };
  if (url.pathname !== "/" || url.search !== "" || url.hash !== "") {
    return { error: "--origin must be the instance origin without a path, query or fragment" };
  }
  return { origin: url.origin };
}

export function pkcePair() {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

export function buildAuthorizeUrl(input) {
  const url = new URL(input.authorizationEndpoint);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", input.clientId);
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("scope", input.scope);
  url.searchParams.set("state", input.state);
  url.searchParams.set("code_challenge", input.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("resource", input.resource);
  return url.toString();
}

export function authorizationServerMetadataUrl(issuer) {
  const url = new URL(issuer);
  const pathname = url.pathname.replace(/\/$/, "");
  return new URL(`/.well-known/oauth-authorization-server${pathname}`, url.origin).toString();
}

class OAuthRefusal extends Error {}

async function readJson(response) {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    return { error: text.slice(0, 200) };
  }
}

function describeOAuthError(body) {
  const error = typeof body.error === "string" ? body.error : "request_refused";
  const description = typeof body.error_description === "string" ? `: ${body.error_description}` : "";
  return `${error}${description}`;
}

async function requireOk(response) {
  if (response.ok) return readJson(response);
  throw new OAuthRefusal(describeOAuthError(await readJson(response)));
}

async function discover(origin) {
  const resource = `${origin}/api/v1`;
  const protectedResource = await requireOk(await fetch(`${origin}/.well-known/oauth-protected-resource/api/v1`));
  const authorizationServers = Array.isArray(protectedResource.authorization_servers)
    ? protectedResource.authorization_servers
    : [];
  const issuer = typeof authorizationServers[0] === "string" ? authorizationServers[0] : null;
  if (issuer === null) throw new OAuthRefusal("the protected resource document has no authorization server");
  const metadata = await requireOk(await fetch(authorizationServerMetadataUrl(issuer)));
  const registrationEndpoint = metadata.registration_endpoint;
  const authorizationEndpoint = metadata.authorization_endpoint;
  const tokenEndpoint = metadata.token_endpoint;
  for (const [name, value] of Object.entries({ registrationEndpoint, authorizationEndpoint, tokenEndpoint })) {
    if (typeof value !== "string" || value.length === 0) throw new OAuthRefusal(`the server metadata has no ${name}`);
  }
  return { resource, registrationEndpoint, authorizationEndpoint, tokenEndpoint };
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve(address !== null && typeof address === "object" ? address.port : 0);
    });
  });
}

export async function main(argv, io = { stdout: process.stdout, stderr: process.stderr }) {
  const args = parseArgs(argv);
  if ("error" in args) {
    io.stderr.write(`api-token: ${args.error}\n\n${USAGE}`);
    return 2;
  }
  if (args.help) {
    io.stdout.write(USAGE);
    return 0;
  }
  if (args.origin === null || args.scope === null) {
    io.stderr.write(`api-token: --origin and --scope are required\n\n${USAGE}`);
    return 2;
  }
  const normalized = normalizeOrigin(args.origin);
  if ("error" in normalized) {
    io.stderr.write(`api-token: ${normalized.error}\n\n${USAGE}`);
    return 2;
  }
  const origin = normalized.origin;
  const scope = args.scope.trim();
  if (scope.length === 0) {
    io.stderr.write(`api-token: --scope needs at least one scope\n\n${USAGE}`);
    return 2;
  }

  let callbackResolve;
  let callbackReject;
  const callback = new Promise((resolve, reject) => {
    callbackResolve = resolve;
    callbackReject = reject;
  });
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (url.pathname !== "/callback") {
      response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      response.end("Not found");
      return;
    }
    const error = url.searchParams.get("error");
    const state = url.searchParams.get("state");
    const code = url.searchParams.get("code");
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    if (error !== null) {
      response.end("<p>Authorization refused. You can close this window.</p>");
      callbackReject(
        new OAuthRefusal(
          describeOAuthError({ error, error_description: url.searchParams.get("error_description") ?? undefined }),
        ),
      );
      return;
    }
    if (code === null || state === null) {
      response.end("<p>The callback is missing its code. You can close this window.</p>");
      callbackReject(new OAuthRefusal("the callback carried no authorization code"));
      return;
    }
    response.end("<p>Authorization complete. You can close this window and return to the terminal.</p>");
    callbackResolve({ code, state });
  });

  try {
    const port = await listen(server);
    const redirectUri = `http://127.0.0.1:${port}/callback`;
    const discovery = await discover(origin);
    const registration = await requireOk(
      await fetch(discovery.registrationEndpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          client_name: CLIENT_NAME,
          redirect_uris: [redirectUri],
          application_type: "native",
          token_endpoint_auth_method: "none",
          grant_types: ["authorization_code"],
          response_types: ["code"],
          resources: [discovery.resource],
        }),
      }),
    );
    if (typeof registration.client_id !== "string" || registration.client_id.length === 0) {
      throw new OAuthRefusal("the registration response carried no client_id");
    }
    const pkce = pkcePair();
    const state = randomBytes(16).toString("base64url");
    const authorizeUrl = buildAuthorizeUrl({
      authorizationEndpoint: discovery.authorizationEndpoint,
      clientId: registration.client_id,
      redirectUri,
      scope,
      state,
      codeChallenge: pkce.challenge,
      resource: discovery.resource,
    });
    io.stderr.write(`Open this URL in your browser to authorize:\n${authorizeUrl}\n`);
    const result = await callback;
    if (result.state !== state) throw new OAuthRefusal("the callback state does not match the request");
    const tokens = await requireOk(
      await fetch(discovery.tokenEndpoint, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code: result.code,
          redirect_uri: redirectUri,
          client_id: registration.client_id,
          code_verifier: pkce.verifier,
          resource: discovery.resource,
        }).toString(),
      }),
    );
    if (typeof tokens.access_token !== "string" || tokens.access_token.length === 0) {
      throw new OAuthRefusal("the token response carried no access_token");
    }
    io.stdout.write(`${tokens.access_token}\n`);
    return 0;
  } catch (error) {
    io.stderr.write(`api-token: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  } finally {
    await new Promise((resolve) => server.close(() => resolve()));
  }
}

const entry = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : "";
if (import.meta.url === entry) process.exitCode = await main(process.argv.slice(2));
