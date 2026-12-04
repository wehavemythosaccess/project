import "server-only";
import { db, dbConfigured } from "./db";
import type { PartRiskResult } from "./partRisk/types";

// The last risk analysis of each component per customer (POST /api/part-risk writes it), so the
// detail panel shows it with its date instead of paying for Verda again. Its own table, created
// here on first use. Without DATABASE_URL nothing is stored and every read answers nothing.

export interface StoredRisk {
  result: PartRiskResult;
  /** ISO time of the analysis. */
  at: string;
  runId: string | null;
}

/** One component across runs: its orderable MPN, else the part term, trimmed, lower case, single spaces. */
export const componentKey = (orderableMpn: string | null | undefined, part: string) =>
  (orderableMpn?.trim() || part).trim().toLowerCase().replace(/\s+/g, " ");

let ready: Promise<void> | null = null;
function ensureTable(): Promise<void> {
  ready ??= (async () => {
    await db()`
      create table if not exists part_risk (
        user_id text not null,
        part_key text not null,
        result jsonb not null,
        run_id text,
        analyzed_at timestamptz not null default now(),
        primary key (user_id, part_key)
      )`;
  })().catch((error) => {
    ready = null;
    throw error;
  });
  return ready;
}

const row = (r: Record<string, unknown>): StoredRisk => ({
  result: r.result as PartRiskResult,
  at: new Date(r.analyzed_at as string).toISOString(),
  runId: (r.run_id as string | null) ?? null,
});

export async function saveRisk(userId: string, key: string, result: PartRiskResult, runId?: string): Promise<void> {
  if (!dbConfigured() || !key) return;
  await ensureTable();
  await db()`
    insert into part_risk (user_id, part_key, result, run_id, analyzed_at)
    values (${userId}, ${key}, ${JSON.stringify(result)}::jsonb, ${runId ?? null}, now())
    on conflict (user_id, part_key) do update set result = excluded.result, run_id = excluded.run_id, analyzed_at = now()`;
}

export async function getRisk(userId: string, key: string): Promise<StoredRisk | null> {
  if (!dbConfigured() || !key) return null;
  await ensureTable();
  const [r] = await db()`select result, run_id, analyzed_at from part_risk where user_id = ${userId} and part_key = ${key}`;
  return r ? row(r) : null;
}

/** Every stored analysis of the customer, by part key. */
export async function listRisks(userId: string): Promise<Map<string, StoredRisk>> {
  const out = new Map<string, StoredRisk>();
  if (!dbConfigured()) return out;
  await ensureTable();
  const rows = await db()`select part_key, result, run_id, analyzed_at from part_risk where user_id = ${userId}`;
  for (const r of rows) out.set(r.part_key as string, row(r));
  return out;
}
