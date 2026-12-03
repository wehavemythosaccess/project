import { createMcpHandler, getPublicOrigin, withMcpAuth } from "mcp-handler";
import { customerForKey } from "@/lib/agent/keys";
import { registerTools, type AgentAuth } from "@/lib/agent/tools";

// Sourcery MCP server (Streamable HTTP) for agents that source and order parts.
// Clients connect to <origin>/api/mcp with `Authorization: Bearer <API key>`; keys are
// created on /dashboard/agents and act as the customer who created them.

export const maxDuration = 60;

const handler = createMcpHandler(registerTools, {
  serverInfo: { name: "sourcery", version: "1.0.0" },
  instructions:
    "Sourcery sources a PCB bill of materials across distributors and orders it. " +
    "Flow: source_bom -> get_quote (repeat until status is ready) -> confirm plan and total with the user -> " +
    "place_order -> give the user the checkoutUrl to pay. Prices are in EUR.",
});

const authed = withMcpAuth(
  handler,
  async (request, token) => {
    if (!token) return undefined;
    const customer = await customerForKey(token);
    if (!customer) return undefined;
    const extra: AgentAuth = { ...customer, origin: getPublicOrigin(request) };
    return { token, clientId: customer.keyId, scopes: [], extra: { ...extra } };
  },
  { required: true },
);

export { authed as GET, authed as POST, authed as DELETE };
