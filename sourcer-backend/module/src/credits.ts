// Credits. One credit is one cent. A customer buys credits through the web app (Creem); every run a
// customer queues costs LINE_COST per BOM line, debited here in the same transaction that queues the
// run, so neither the browser (upload_bom_csv, request_run) nor an agent (MCP source_bom) can start
// a run without them. A line the worker answers from the line cache costs CACHED_LINE_COST: the
// difference goes back when plan_cache finds the hit. The web app books a part risk analysis itself
// (POST /web/credits with a negative number).
// Both tables are private: only the module's reducers and HTTP handlers (web_routes.ts) read them.
import { table, t, SenderError } from 'spacetimedb/server';

type Any = any;

/** What one BOM line of a run costs: one component searched at the suppliers. */
export const LINE_COST = 50;
/** What a line costs that is answered from the line cache. */
export const CACHED_LINE_COST = 5;
/** Old credits (one per run, 5 EUR) are worth this many of today's (one cent). */
const RESCALE = 500;
const RESCALED = 'rescale:done';

export const creditAccount = table(
  { name: 'credit_account' },
  {
    userId: t.string().primaryKey(), // Clerk user id
    balance: t.u32(),
    purchased: t.u32(), // all credits ever added
    spent: t.u32(), // all credits ever used (less refunds)
    updatedAt: t.timestamp(),
  }
);

// Every change of a balance. The id makes grants idempotent: a Creem checkout or a run is booked once.
export const creditEvent = table(
  { name: 'credit_event' },
  {
    id: t.string().primaryKey(), // `creem:<checkout id>`, `run:<run id>`, `cache:<run id>:<line id>`, `refund:<run id>`, ...
    userId: t.string().index('btree'),
    delta: t.i32(),
    reason: t.string(),
    at: t.timestamp(),
  }
);

export const creditTables = { creditAccount, creditEvent };

export interface Credits {
  balance: number;
  purchased: number;
  spent: number;
}

export function creditsOf(tx: Any, userId: string): Credits {
  const a = tx.db.creditAccount.userId.find(userId);
  return { balance: a?.balance ?? 0, purchased: a?.purchased ?? 0, spent: a?.spent ?? 0 };
}

/**
 * Books `delta` credits once per `eventId`. Returns false when the event was booked already.
 * A debit larger than the balance throws, so the caller's transaction (the run) is rolled back.
 */
export function bookCredits(tx: Any, userId: string, eventId: string, delta: number, reason: string): boolean {
  if (!userId) throw new SenderError('credits need a customer');
  if (!Number.isInteger(delta) || delta === 0 || Math.abs(delta) > 10_000_000) throw new SenderError('credit change must be a whole number');
  rescaleCredits(tx);
  if (tx.db.creditEvent.id.find(eventId)) return false;
  const now = creditsOf(tx, userId);
  if (now.balance + delta < 0)
    throw new SenderError(
      `No credits left: this costs ${-delta} credits and the account has ${now.balance}. ` +
        `A sourcing run costs ${LINE_COST} credits per line. Buy credits in your Sourcery workspace (Credits page).`
    );
  const isRefund = reason === 'refund';
  const row = {
    userId,
    balance: now.balance + delta,
    purchased: delta > 0 && !isRefund ? now.purchased + delta : now.purchased,
    spent: delta < 0 ? now.spent - delta : isRefund ? Math.max(0, now.spent - delta) : now.spent,
    updatedAt: tx.timestamp,
  };
  if (tx.db.creditAccount.userId.find(userId)) tx.db.creditAccount.userId.update(row);
  else tx.db.creditAccount.insert(row);
  tx.db.creditEvent.insert({ id: eventId, userId, delta, reason: reason.slice(0, 120), at: tx.timestamp });
  return true;
}

/**
 * Once, after the deploy that made a credit one cent: every balance of the old kind (one credit per
 * run, 5 EUR) is multiplied by RESCALE. Called before every booking and from the worker's calls.
 */
export function rescaleCredits(tx: Any) {
  if (tx.db.creditEvent.id.find(RESCALED)) return;
  for (const a of [...tx.db.creditAccount.iter()]) {
    tx.db.creditAccount.userId.update({
      ...a, balance: a.balance * RESCALE, purchased: a.purchased * RESCALE, spent: a.spent * RESCALE, updatedAt: tx.timestamp,
    });
    if (a.balance > 0)
      tx.db.creditEvent.insert({ id: `rescale:${a.userId}`, userId: a.userId, delta: a.balance * (RESCALE - 1), reason: 'rescale', at: tx.timestamp });
  }
  tx.db.creditEvent.insert({ id: RESCALED, userId: '', delta: 0, reason: 'rescale', at: tx.timestamp });
}

/** Charges a customer's run by its lines. Runs without an owner (worker, CLI, staff) are free. */
export function chargeRun(tx: Any, runId: string, ownerId: string, nLines: number) {
  if (ownerId) bookCredits(tx, ownerId, `run:${runId}`, -nLines * LINE_COST, 'run');
}

/** A line of a queued run is answered from the cache: all but CACHED_LINE_COST of its price goes back. */
export function refundCachedLine(tx: Any, runId: string, lineId: number, ownerId: string) {
  if (!ownerId || !tx.db.creditEvent.id.find(`run:${runId}`)) return;
  bookCredits(tx, ownerId, `cache:${runId}:${lineId}`, LINE_COST - CACHED_LINE_COST, 'refund');
}

/** Gives back what a run still holds (its charge less the cache refunds) when it is cancelled before a worker started it. */
export function refundRun(tx: Any, runId: string, ownerId: string) {
  const charge = ownerId ? tx.db.creditEvent.id.find(`run:${runId}`) : undefined;
  if (!charge) return;
  let left = -charge.delta;
  for (const c of tx.db.cachedLine.runId.filter(runId)) left -= tx.db.creditEvent.id.find(`cache:${runId}:${c.lineId}`)?.delta ?? 0;
  if (left > 0) bookCredits(tx, ownerId, `refund:${runId}`, left, 'refund');
}
