import { issuerOf, oauthConfigured, serverMetadata } from "@/lib/oauth";

// OAuth authorization server metadata (RFC 8414) for agents connecting to the ordering MCP server.
// The MCP server's protected resource metadata names this origin as its authorization server.

export async function GET(request: Request) {
  if (!oauthConfigured) return Response.json({ error: "OAuth is not configured (SOURCER_MCP_SECRET)." }, { status: 503 });
  return Response.json(serverMetadata(issuerOf(request)), { headers: { "Cache-Control": "public, max-age=300" } });
}
