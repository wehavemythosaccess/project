import { readClient, redeemCode, SCOPE } from "@/lib/oauth";
import { AgentBackendError, createAgentKey } from "@/lib/sourcer/agent";

// Token endpoint: authorization_code + PKCE only. The access token is a new Sourcery API key for
// the user who approved the request; it shows up (and can be revoked) on /dashboard/agents.

const oauthError = (error: string, description: string, status = 400) =>
  Response.json({ error, error_description: description }, { status, headers: { "Cache-Control": "no-store" } });

async function formOrJson(request: Request): Promise<Record<string, string>> {
  const type = request.headers.get("content-type") ?? "";
  if (type.includes("application/json")) return (await request.json().catch(() => ({}))) ?? {};
  return Object.fromEntries(new URLSearchParams(await request.text()));
}

export async function POST(request: Request) {
  const p = await formOrJson(request);
  if (p.grant_type !== "authorization_code") return oauthError("unsupported_grant_type", "Only authorization_code is supported.");
  const clientId = p.client_id ?? "";
  const client = readClient(clientId);
  if (!client) return oauthError("invalid_client", "Unknown client.", 401);
  const user = redeemCode(p.code ?? "", clientId, p.redirect_uri ?? "", p.code_verifier ?? "");
  if (!user) return oauthError("invalid_grant", "The code is invalid, expired, or does not match the client, redirect URI or PKCE verifier.");
  try {
    const key = await createAgentKey(user, `${client.name} (OAuth)`);
    return Response.json(
      { access_token: key, token_type: "Bearer", scope: SCOPE },
      { headers: { "Cache-Control": "no-store", Pragma: "no-cache" } },
    );
  } catch (error) {
    console.error("OAuth token: could not create the key", error);
    return oauthError("server_error", error instanceof AgentBackendError ? error.message : "Could not create the key.", 500);
  }
}
