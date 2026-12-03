import { createHash, randomBytes, randomUUID } from "node:crypto";

// Server-only link to the ordering MCP server, which lives in the SpacetimeDB module
// (sourcer-backend/module/src/agent.ts). Agents talk to the module directly; the web app only
// manages API keys and reads the customer's agent orders through the module's /route/agent/*
// endpoints (shared secret SOURCER_MCP_SECRET). Agent orders are ordinary purchase_order rows:
// the module sends their id to POST /api/checkout, and the Creem webhook reports their status
// like any other order (lib/sourcer/orders.ts).

const BASE = process.env.NEXT_PUBLIC_SOURCER_URL?.replace(/\/$/, "");
const DB = process.env.NEXT_PUBLIC_SOURCER_DB || "sourcer";
const SECRET = process.env.SOURCER_MCP_SECRET ?? "";

/** True when the web app can reach the MCP server's management routes. */
export const agentConfigured = Boolean(BASE && SECRET.length >= 24);

/** The URL agents connect to, or null without a sourcing backend. */
export const mcpUrl = BASE ? `${BASE}/v1/database/${DB}/route/mcp` : null;

export class AgentBackendError extends Error {}

/** Calls a /route/agent/* endpoint of the module and returns its JSON. */
export async function agentRoute<T>(path: string, init?: { method?: "GET" | "POST"; body?: unknown }): Promise<T> {
  if (!agentConfigured) throw new AgentBackendError("The MCP server is not configured (NEXT_PUBLIC_SOURCER_URL, SOURCER_MCP_SECRET).");
  const res = await fetch(`${BASE}/v1/database/${DB}/route/agent/${path}`, {
    method: init?.method ?? "GET",
    headers: { "x-sourcery-secret": SECRET, "Content-Type": "application/json" },
    body: init?.body === undefined ? undefined : JSON.stringify(init.body),
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new AgentBackendError(data?.error ?? `MCP server answered ${res.status}`);
  return data as T;
}

const KEY_PREFIX = "srcy_";

/**
 * Creates an API key for a customer and registers its hash with the MCP server. Returns the key,
 * which is shown once (dashboard) or handed to an agent as its OAuth access token.
 */
export async function createAgentKey(customer: { id: string; email: string; name: string }, name: string): Promise<string> {
  const key = KEY_PREFIX + randomBytes(24).toString("base64url");
  await agentRoute("keys", {
    method: "POST",
    body: {
      keyId: randomUUID(),
      hash: createHash("sha256").update(key).digest("hex"),
      prefix: key.slice(0, KEY_PREFIX.length + 6),
      name: name.slice(0, 60),
      userId: customer.id,
      userEmail: customer.email,
      userName: customer.name,
    },
  });
  return key;
}
