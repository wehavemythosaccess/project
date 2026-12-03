import { neon } from "@neondatabase/serverless";

/** Postgres on Neon. DATABASE_URL is set by the Vercel integration. */
export function db() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  return neon(url);
}

let ready: Promise<void> | null = null;

/** Creates the tables on first use; later calls in the same instance are free. */
export function ensureSchema(): Promise<void> {
  ready ??= (async () => {
    const sql = db();
    await sql`
      create table if not exists boards (
        id uuid primary key default gen_random_uuid(),
        user_id text not null,
        user_email text not null default '',
        user_name text not null default '',
        name text not null,
        placements jsonb not null,
        parts integer not null,
        lines integer not null,
        uploads integer not null default 1,
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now(),
        unique (user_id, name)
      )`;
    await sql`
      create table if not exists orders (
        id text primary key,
        user_id text not null,
        user_email text not null default '',
        user_name text not null default '',
        board_name text not null,
        mode text not null,
        total_cents integer not null,
        paid boolean not null default false,
        lines jsonb not null,
        placed_at timestamptz not null default now()
      )`;
    await sql`create index if not exists orders_user on orders (user_id, placed_at desc)`;
    // API keys for agents calling the MCP server at /api/mcp. Only the SHA-256 of a key is stored.
    await sql`
      create table if not exists api_keys (
        id uuid primary key default gen_random_uuid(),
        user_id text not null,
        user_email text not null default '',
        user_name text not null default '',
        name text not null,
        prefix text not null,
        hash text not null unique,
        created_at timestamptz not null default now(),
        last_used_at timestamptz,
        revoked_at timestamptz
      )`;
    await sql`create index if not exists api_keys_user on api_keys (user_id, created_at desc)`;
    // A BOM an agent sent for sourcing: the lines, and the sourcing backend's run id when one was started.
    await sql`
      create table if not exists agent_quotes (
        id uuid primary key default gen_random_uuid(),
        user_id text not null,
        board_name text not null,
        lines jsonb not null,
        run_id text,
        live_line_ids jsonb not null default '[]'::jsonb,
        created_at timestamptz not null default now()
      )`;
  })().catch((error) => {
    ready = null;
    throw error;
  });
  return ready;
}
