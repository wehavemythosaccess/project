import { createHash, randomBytes } from "node:crypto";
import type { Customer } from "@/lib/account";
import { db, ensureSchema } from "@/lib/db";

// API keys that let an agent act as one customer through the MCP server at /api/mcp.
// A key is shown once when it is created; only its SHA-256 is stored.

export interface ApiKeySummary {
  id: string;
  name: string;
  /** The first characters of the key, to tell keys apart. */
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
}

const PREFIX = "srcy_";
const hash = (key: string) => createHash("sha256").update(key).digest("hex");

export async function createKey(customer: Customer, name: string): Promise<{ key: string; summary: ApiKeySummary }> {
  await ensureSchema();
  const key = PREFIX + randomBytes(24).toString("base64url");
  const prefix = key.slice(0, PREFIX.length + 6);
  const [row] = await db()`
    insert into api_keys (user_id, user_email, user_name, name, prefix, hash)
    values (${customer.id}, ${customer.email}, ${customer.name}, ${name}, ${prefix}, ${hash(key)})
    returning id, created_at`;
  return {
    key,
    summary: { id: row.id, name, prefix, createdAt: new Date(row.created_at).toISOString(), lastUsedAt: null },
  };
}

export async function listKeys(userId: string): Promise<ApiKeySummary[]> {
  await ensureSchema();
  const rows = await db()`
    select id, name, prefix, created_at, last_used_at from api_keys
    where user_id = ${userId} and revoked_at is null
    order by created_at desc`;
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    prefix: r.prefix,
    createdAt: new Date(r.created_at).toISOString(),
    lastUsedAt: r.last_used_at ? new Date(r.last_used_at).toISOString() : null,
  }));
}

/** True when a key of this user was revoked. */
export async function revokeKey(userId: string, id: string): Promise<boolean> {
  await ensureSchema();
  const rows = await db()`
    update api_keys set revoked_at = now()
    where id = ${id}::uuid and user_id = ${userId} and revoked_at is null
    returning id`;
  return rows.length > 0;
}

/** The customer a key belongs to, or null for an unknown or revoked key. */
export async function customerForKey(key: string): Promise<(Customer & { keyId: string }) | null> {
  if (!key.startsWith(PREFIX) || key.length > 100) return null;
  await ensureSchema();
  const rows = await db()`
    update api_keys set last_used_at = now()
    where hash = ${hash(key)} and revoked_at is null
    returning id, user_id, user_email, user_name`;
  const row = rows[0];
  return row ? { keyId: row.id, id: row.user_id, email: row.user_email, name: row.user_name } : null;
}
