// Run credits. A customer buys credits through the web app (Creem); every run a customer queues costs
// one credit, debited here in the same transaction that queues the run, so neither the browser
// (upload_bom_csv, request_run) nor an agent (MCP source_bom) can start a run without one.
// Both tables are private: only the module's reducers and HTTP handlers (web_routes.ts) read them.
import { table, t, SenderError } from 'spacetimedb/server';

type Any = any;

/** What one run costs. */
export const RUN_COST = 1;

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
    id: t.string().primaryKey(), // `creem:<checkout id>`, `run:<run id>`, `refund:<run id>`, ...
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
  if (!Number.isInteger(delta) || delta === 0 || Math.abs(delta) > 100_000) throw new SenderError('credit change must be a whole number');
  if (tx.db.creditEvent.id.find(eventId)) return false;
  const now = creditsOf(tx, userId);
  if (now.balance + delta < 0)
    throw new SenderError(
      `No credits left: every sourcing run costs ${RUN_COST} credit. Buy credits in your Sourcery workspace (Credits page).`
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

/** Charges a customer's run. Runs without an owner (worker, CLI, staff) are free. */
export function chargeRun(tx: Any, runId: string, ownerId: string) {
  if (ownerId) bookCredits(tx, ownerId, `run:${runId}`, -RUN_COST, 'run');
}

/** Gives the credit back for a run that was cancelled before a worker started it. */
export function refundRun(tx: Any, runId: string, ownerId: string) {
  if (!ownerId || !tx.db.creditEvent.id.find(`run:${runId}`)) return;
  bookCredits(tx, ownerId, `refund:${runId}`, RUN_COST, 'refund');
}
