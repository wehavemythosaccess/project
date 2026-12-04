// Alternatives on request: a customer asks for alternative parts for the lines of a run that have
// none yet (`request_alternatives` in index.ts), and the worker runs only the alternatives phase
// (S5S ... S6V) for those lines, with S5S seeding every requested line instead of the flagged ones.
import { table, t } from 'spacetimedb/server';

type Any = any;

/**
 * Credits one alternatives pass costs the run owner. 0: free (the default until the humans decide
 * on billing). Above 0 it is booked through `bookCredits` (credits.ts) under `alts:<request id>`,
 * in the transaction of `request_alternatives`, so a customer without the credits gets an error.
 */
export const ALT_PASS_CREDITS = 0;

/** Request statuses that are still pending: a second request for the run is a no-op meanwhile. */
export const ALT_PENDING = ['queued', 'running'];

export const altRequest = table(
  { name: 'alt_request', public: true },
  {
    id: t.string().primaryKey(), // `${runId}:A${n}`
    runId: t.string().index('btree'),
    n: t.u32(), // 1, 2, ... per run; the worker numbers the pass's query batches by it
    // Lines to search. Set to the eligible lines when the run has finished; a request made while the
    // run is queued or running holds the requested ids (empty: all) until `claim_alternatives`.
    lineIds: t.array(t.u32()),
    status: t.string(), // queued | running | done | failed
    ownerId: t.string(), // who asked ('' for staff)
    workerId: t.string(),
    credits: t.u32(), // credits charged for it (ALT_PASS_CREDITS at the time)
    error: t.string(),
    createdAt: t.timestamp(),
    updatedAt: t.timestamp(),
    finishedAt: t.option(t.timestamp()),
  }
);

export const altTables = { altRequest };

/**
 * Lines of a run that may get alternatives on request: seeded lines that are not generic, have no
 * alternative rows, and were not searched by a finished (`done`) request already.
 */
export function altEligible(tx: Any, runId: string): number[] {
  const has = new Set<number>();
  for (const a of tx.db.alternative.runId.filter(runId)) has.add(a.lineId);
  for (const q of tx.db.altRequest.runId.filter(runId)) if (q.status === 'done') for (const l of q.lineIds) has.add(l);
  const out: number[] = [];
  for (const l of tx.db.bomLine.runId.filter(runId)) if (l.kind !== 'generic' && !has.has(l.lineId)) out.push(l.lineId);
  return out.sort((a, b) => a - b);
}

/** `wanted` restricted to the eligible lines; an empty `wanted` means all of them. */
export function altLines(tx: Any, runId: string, wanted: number[]): number[] {
  const ok = altEligible(tx, runId);
  if (wanted.length === 0) return ok;
  const want = new Set(wanted);
  return ok.filter((l) => want.has(l));
}
