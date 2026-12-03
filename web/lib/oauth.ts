import { createHash, createHmac, timingSafeEqual } from "node:crypto";

// OAuth 2.1 authorization server for the ordering MCP server (which lives in the SpacetimeDB
// module). Agents such as Codex or Claude Code discover it from the MCP server's protected
// resource metadata, register themselves (RFC 7591), send the user to the consent page in the
// dashboard (Clerk sign-in), and exchange the code (PKCE S256) for an access token. The access
// token is an ordinary Sourcery API key, so the module checks it like any other key.
//
// Nothing is stored here: client ids and codes are HMAC-signed, self-contained values.
// The signing key is derived from SOURCER_MCP_SECRET.

const SECRET = process.env.SOURCER_MCP_SECRET ?? "";
export const oauthConfigured = SECRET.length >= 24;
const CODE_TTL_MS = 5 * 60_000;
export const SCOPE = "orders";

const b64 = (data: string | Buffer) => Buffer.from(data).toString("base64url");
const mac = (purpose: string, payload: string) => createHmac("sha256", `oauth:${purpose}:${SECRET}`).update(payload).digest("base64url");

function seal(purpose: string, value: object): string {
  const payload = b64(JSON.stringify(value));
  return `${payload}.${mac(purpose, payload)}`;
}

function open<T>(purpose: string, token: string): T | null {
  if (!oauthConfigured || typeof token !== "string" || token.length > 4000) return null;
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return null;
  const want = Buffer.from(mac(purpose, payload));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  try {
    return JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as T;
  } catch {
    return null;
  }
}

/** The public origin of this web app as the issuer, e.g. https://example.com. */
export const issuerOf = (request: Request) => new URL(request.url).origin;

export function serverMetadata(issuer: string) {
  return {
    issuer,
    authorization_endpoint: `${issuer}/dashboard/agents/authorize`,
    token_endpoint: `${issuer}/api/oauth/token`,
    registration_endpoint: `${issuer}/api/oauth/register`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: [SCOPE],
    service_documentation: `${issuer}/dashboard/agents`,
  };
}

// ---------------------------------------------------------------- clients (RFC 7591)

export interface Client {
  /** Name the agent gave itself, e.g. "Codex". */
  name: string;
  redirectUris: string[];
}

/** Loopback (http or https, any port) or https redirect URIs, as OAuth 2.1 allows for native and web clients. */
export function redirectAllowed(uri: string): boolean {
  try {
    const u = new URL(uri);
    if (u.hash) return false;
    if (u.protocol === "https:") return true;
    return u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  } catch {
    return false;
  }
}

export const registerClient = (client: Client) => seal("client", { n: client.name, r: client.redirectUris });

export function readClient(clientId: string): Client | null {
  const c = open<{ n: string; r: string[] }>("client", clientId);
  return c && Array.isArray(c.r) ? { name: String(c.n), redirectUris: c.r.map(String) } : null;
}

// ---------------------------------------------------------------- authorization requests and codes

export interface AuthorizeRequest {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  state: string | null;
  scope: string;
}

/** Checks an authorization request. Errors before the redirect URI is trusted are shown, not redirected. */
export function checkAuthorize(params: URLSearchParams): { request: AuthorizeRequest; client: Client } | { error: string } {
  const clientId = params.get("client_id") ?? "";
  const client = readClient(clientId);
  if (!client) return { error: "Unknown client. Add the server again in your agent so it registers anew." };
  const redirectUri = params.get("redirect_uri") ?? "";
  if (!client.redirectUris.includes(redirectUri) || !redirectAllowed(redirectUri)) {
    return { error: "The redirect URI does not match what the client registered." };
  }
  if (params.get("response_type") !== "code") return { error: "Only response_type=code is supported." };
  const codeChallenge = params.get("code_challenge") ?? "";
  if (params.get("code_challenge_method") !== "S256" || !/^[\w-]{43,128}$/.test(codeChallenge)) {
    return { error: "PKCE with code_challenge_method=S256 is required." };
  }
  return { request: { clientId, redirectUri, codeChallenge, state: params.get("state"), scope: SCOPE }, client };
}

interface CodeClaims {
  c: string; // client id
  r: string; // redirect uri
  p: string; // code challenge
  u: string; // Clerk user id
  e: string; // email
  n: string; // name
  x: number; // expiry, ms
}

export function issueCode(request: AuthorizeRequest, user: { id: string; email: string; name: string }): string {
  return seal("code", {
    c: request.clientId, r: request.redirectUri, p: request.codeChallenge,
    u: user.id, e: user.email, n: user.name, x: Date.now() + CODE_TTL_MS,
  } satisfies CodeClaims);
}

/** The user a code was issued to, if the code, client, redirect URI and PKCE verifier all match. */
export function redeemCode(code: string, clientId: string, redirectUri: string, verifier: string) {
  const claims = open<CodeClaims>("code", code);
  if (!claims || claims.x < Date.now()) return null;
  if (claims.c !== clientId || claims.r !== redirectUri) return null;
  if (!/^[\w.~-]{43,128}$/.test(verifier)) return null;
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  if (challenge !== claims.p) return null;
  return { id: claims.u, email: claims.e, name: claims.n };
}
