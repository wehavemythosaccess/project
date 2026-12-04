import { neon } from "@neondatabase/serverless";

/** Postgres on Neon. DATABASE_URL is set by the Vercel integration. Boards, profiles, plans and usage; runs and orders live in the sourcing backend. */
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
    // The customer's company and delivery address. `country` is where orders ship and what
    // sourcing runs price delivery to.
    await sql`
      create table if not exists profiles (
        user_id text primary key,
        company text not null default '',
        vat_id text not null default '',
        contact text not null default '',
        phone text not null default '',
        address1 text not null default '',
        address2 text not null default '',
        postal_code text not null default '',
        city text not null default '',
        country text not null default '',
        updated_at timestamptz not null default now()
      )`;
    // Saved delivery addresses. The default one is mirrored into profiles (lib/account.ts syncDefault),
    // so orders and the sourcing backend keep reading a single address from there.
    await sql`
      create table if not exists addresses (
        id uuid primary key default gen_random_uuid(),
        user_id text not null,
        label text not null default '',
        contact text not null default '',
        phone text not null default '',
        address1 text not null default '',
        address2 text not null default '',
        postal_code text not null default '',
        city text not null default '',
        country text not null default '',
        is_default boolean not null default false,
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now()
      )`;
    await sql`create index if not exists addresses_user on addresses (user_id, created_at)`;
    // The monitoring plan, as Creem's webhooks report it.
    await sql`
      create table if not exists subscriptions (
        user_id text primary key,
        status text not null,
        creem_customer_id text not null default '',
        creem_subscription_id text not null default '',
        current_period_end timestamptz,
        updated_at timestamptz not null default now()
      )`;
    // The customer's Creem customer id, from their first paid order or plan: opens Creem's portal (receipts).
    await sql`
      create table if not exists billing (
        user_id text primary key,
        creem_customer_id text not null,
        updated_at timestamptz not null default now()
      )`;
    // The board of each sourcing run (the order page's session and its uploaded file), so the
    // run opens with its board and 3D model on any device, not only in the browser that started it.
    await sql`
      create table if not exists run_boards (
        run_id text primary key,
        user_id text not null,
        session jsonb not null,
        file bytea,
        file_name text,
        created_at timestamptz not null default now()
      )`;
    // Every file a customer drops into the board or schematic tool, from the moment it is dropped,
    // with the page's state for it, so a reload or another device shows the same upload (lib/uploadStore.ts).
    await sql`
      create table if not exists uploads (
        id uuid primary key default gen_random_uuid(),
        user_id text not null,
        kind text not null,
        name text not null,
        state jsonb not null default '{}',
        run_id text,
        file bytea,
        file_name text,
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now()
      )`;
    await sql`create index if not exists uploads_user on uploads (user_id, kind, updated_at desc)`;
    // Job applications from the public /careers page (lib/careers.ts): the answer and the CV file.
    await sql`
      create table if not exists applications (
        id uuid primary key default gen_random_uuid(),
        built text not null,
        cv bytea not null,
        cv_name text not null,
        cv_type text not null default '',
        ip text not null default '',
        user_agent text not null default '',
        created_at timestamptz not null default now()
      )`;
    // Rate limits of paid upstream services, one row per use.
    await sql`
      create table if not exists usage_events (
        user_id text not null,
        kind text not null,
        at timestamptz not null default now()
      )`;
    await sql`create index if not exists usage_events_user on usage_events (user_id, kind, at desc)`;
  })().catch((error) => {
    ready = null;
    throw error;
  });
  return ready;
}

export const dbConfigured = () => Boolean(process.env.DATABASE_URL);

/**
 * Counts one use of `kind` by the customer and tells whether it is within `limit` uses per
 * `windowMs`. Without a database it allows the use (nothing to count in).
 */
export async function withinLimit(userId: string, kind: string, limit: number, windowMs: number): Promise<boolean> {
  if (!dbConfigured()) return true;
  await ensureSchema();
  const sql = db();
  const since = new Date(Date.now() - windowMs).toISOString();
  const [row] = await sql`select count(*)::int as n from usage_events where user_id = ${userId} and kind = ${kind} and at > ${since}`;
  if (Number(row?.n ?? 0) >= limit) return false;
  await sql`insert into usage_events (user_id, kind) values (${userId}, ${kind})`;
  return true;
}
