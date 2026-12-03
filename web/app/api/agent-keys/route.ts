import { getCustomer, unauthorized } from "@/lib/account";
import { createKey, listKeys, revokeKey } from "@/lib/agent/keys";

// API keys for the MCP server at /api/mcp, managed by the signed-in customer.
// GET lists the active keys, POST { name } creates one (the key is returned once),
// DELETE ?id=<uuid> revokes one.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_KEYS = 20;

export async function GET() {
  const customer = await getCustomer();
  if (!customer) return unauthorized();
  return Response.json({ keys: await listKeys(customer.id) });
}

export async function POST(request: Request) {
  const customer = await getCustomer();
  if (!customer) return unauthorized();
  const body = await request.json().catch(() => null);
  const name = typeof body?.name === "string" && body.name.trim() ? body.name.trim().slice(0, 60) : "Agent";
  if ((await listKeys(customer.id)).length >= MAX_KEYS) {
    return Response.json({ error: `At most ${MAX_KEYS} keys. Revoke one first.` }, { status: 400 });
  }
  return Response.json(await createKey(customer, name));
}

export async function DELETE(request: Request) {
  const customer = await getCustomer();
  if (!customer) return unauthorized();
  const id = new URL(request.url).searchParams.get("id") ?? "";
  if (!UUID.test(id)) return Response.json({ error: "Unknown key." }, { status: 400 });
  const revoked = await revokeKey(customer.id, id);
  return Response.json({ revoked }, { status: revoked ? 200 : 404 });
}
