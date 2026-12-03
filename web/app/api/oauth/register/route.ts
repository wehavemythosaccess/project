import { oauthConfigured, redirectAllowed, registerClient } from "@/lib/oauth";

// Dynamic client registration (RFC 7591) for public clients (no secret, PKCE required).
// The client id is a signed value that carries the name and redirect URIs; nothing is stored.

export async function POST(request: Request) {
  if (!oauthConfigured) return Response.json({ error: "temporarily_unavailable" }, { status: 503 });
  const body = await request.json().catch(() => null);
  const redirectUris: unknown = body?.redirect_uris;
  if (!Array.isArray(redirectUris) || redirectUris.length === 0 || redirectUris.length > 10) {
    return Response.json({ error: "invalid_redirect_uri", error_description: "redirect_uris must list 1 to 10 URIs." }, { status: 400 });
  }
  if (!redirectUris.every((u) => typeof u === "string" && u.length <= 500 && redirectAllowed(u))) {
    return Response.json(
      { error: "invalid_redirect_uri", error_description: "Redirect URIs must be https, or http on localhost / 127.0.0.1." },
      { status: 400 },
    );
  }
  const name = typeof body?.client_name === "string" && body.client_name.trim() ? body.client_name.trim().slice(0, 60) : "MCP client";
  const clientId = registerClient({ name, redirectUris });
  return Response.json(
    {
      client_id: clientId,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: name,
      redirect_uris: redirectUris,
      grant_types: ["authorization_code"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    },
    { status: 201 },
  );
}
