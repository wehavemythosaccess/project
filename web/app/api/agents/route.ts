import { createHash, randomBytes, randomUUID } from "node:crypto";
import { getCustomer, unauthorized } from "@/lib/account";
import { AgentBackendError, agentConfigured, agentRoute, mcpUrl } from "@/lib/sourcer/agent";

// Agent setup for the signed-in customer. The MCP server and its tables live in the SpacetimeDB
// module; this route makes keys (only the hash leaves the web app) and proxies the module's
// /route/agent/* endpoints with the shared secret.
//   GET              { mcpUrl, configured, keys, orders }
//   POST { name }    creates a key; the key is in the response once and never again
//   DELETE ?id=<id>  revokes a key

export interface AgentKey {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface AgentOrder {
  orderId: string;
  board: string;
  mode: string;
  /** purchase_order status: placed, priced, paid, ordering, ordered, failed, cancelled. */
  status: string;
  totalEur: number;
  paid: boolean;
  checkoutUrl: string | null;
  placedAt: string;
  lineCount: number;
}

const KEY_PREFIX = "srcy_";

const failed = (error: unknown) =>
  Response.json(
    { error: error instanceof AgentBackendError ? error.message : "The MCP server could not be reached." },
    { status: 502 },
  );

export async function GET() {
  const customer = await getCustomer();
  if (!customer) return unauthorized();
  if (!agentConfigured) return Response.json({ mcpUrl, configured: false, keys: [], orders: [] });
  try {
    const user = encodeURIComponent(customer.id);
    const [{ keys }, { orders }] = await Promise.all([
      agentRoute<{ keys: AgentKey[] }>(`keys?user=${user}`),
      agentRoute<{ orders: AgentOrder[] }>(`orders?user=${user}`),
    ]);
    return Response.json({ mcpUrl, configured: true, keys, orders });
  } catch (error) {
    return failed(error);
  }
}

export async function POST(request: Request) {
  const customer = await getCustomer();
  if (!customer) return unauthorized();
  const body = await request.json().catch(() => null);
  const name = typeof body?.name === "string" && body.name.trim() ? body.name.trim().slice(0, 60) : "Agent";
  const key = KEY_PREFIX + randomBytes(24).toString("base64url");
  const keyId = randomUUID();
  try {
    await agentRoute("keys", {
      method: "POST",
      body: {
        keyId,
        hash: createHash("sha256").update(key).digest("hex"),
        prefix: key.slice(0, KEY_PREFIX.length + 6),
        name,
        userId: customer.id,
        userEmail: customer.email,
        userName: customer.name,
      },
    });
    return Response.json({ key, name });
  } catch (error) {
    return failed(error);
  }
}

export async function DELETE(request: Request) {
  const customer = await getCustomer();
  if (!customer) return unauthorized();
  const id = new URL(request.url).searchParams.get("id") ?? "";
  try {
    await agentRoute("keys/revoke", { method: "POST", body: { keyId: id, userId: customer.id } });
    return Response.json({ revoked: true });
  } catch (error) {
    return failed(error);
  }
}
