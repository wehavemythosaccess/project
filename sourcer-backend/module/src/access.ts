// Who sees which rows. The run and order tables stay public (the browser follows its own run over a
// subscription, the worker reads them over /sql), but row-level security in index.ts limits every
// caller to the runs and orders it holds a grant for in `access_grant`:
//   the customer who queued a run (the identity of their Clerk session token),
//   the worker and the server-side callers (INGEST_IDENTITIES, SERVICE_IDENTITIES), for everything.
// The web server reads and changes orders through the web routes (web_routes.ts), which run inside
// the module and are not limited by grants. The database owner is not limited either.
import { table, t } from 'spacetimedb/server';
import { Identity } from 'spacetimedb';

export const accessGrant = table(
  { name: 'access_grant', public: true },
  {
    id: t.string().primaryKey(), // `${subject}|${identity hex}`
    subject: t.string().index('btree'), // run id or order id
    who: t.identity().index('btree'),
  }
);

// Per customer settings the module needs itself: the delivery country of MCP runs.
export const userProfile = table(
  { name: 'user_profile' },
  {
    userId: t.string().primaryKey(), // Clerk user id
    destination: t.string(), // ISO country
    updatedAt: t.timestamp(),
  }
);

// One-off data migrations that already ran, by name.
export const migrationMark = table(
  { name: 'migration_mark' },
  { name: t.string().primaryKey(), at: t.timestamp() }
);

export const accessTables = { accessGrant, userProfile, migrationMark };

type Any = any;

function envIdentities(ctx: Any, name: string): Identity[] {
  const out: Identity[] = [];
  for (const raw of String(ctx.env[name] || '').split(',')) {
    const hex = raw.trim().toLowerCase().replace(/^0x/, '');
    if (/^[0-9a-f]{64}$/.test(hex)) out.push(Identity.fromString(hex));
  }
  return out;
}

/** The worker and the server-side callers: they see every run and order. */
export const staffIdentities = (ctx: Any) => [...envIdentities(ctx, 'INGEST_IDENTITIES'), ...envIdentities(ctx, 'SERVICE_IDENTITIES')];

/** Lets `who` (plus the staff identities) see the rows of a run or an order. Repeats are no-ops. */
export function grant(ctx: Any, subject: string, who: Identity[] = []) {
  for (const id of [...who, ...staffIdentities(ctx)]) {
    const key = `${subject}|${id.toHexString()}`;
    if (!ctx.db.accessGrant.id.find(key)) ctx.db.accessGrant.insert({ id: key, subject, who: id });
  }
}

export function revokeAll(ctx: Any, subject: string) {
  for (const key of [...ctx.db.accessGrant.subject.filter(subject)].map((g: Any) => g.id)) ctx.db.accessGrant.id.delete(key);
}

/**
 * Runs and orders stored before grants existed are visible to the staff only. Runs once, from the
 * first writer call after the deploy (a reducer, so the grants land in one transaction).
 */
export function backfillGrants(ctx: Any) {
  if (ctx.db.migrationMark.name.find('grants_v1')) return;
  for (const r of ctx.db.run.iter()) grant(ctx, r.runId);
  for (const o of ctx.db.purchaseOrder.iter()) grant(ctx, o.id);
  ctx.db.migrationMark.insert({ name: 'grants_v1', at: ctx.timestamp });
}

// Row-level security, registered in index.ts: [table, column that holds the run or order id].
export const GRANTED_TABLES: [string, string][] = [
  ['run', 'run_id'],
  ['run_request_line', 'run_id'],
  ['shard', 'run_id'],
  ['query', 'run_id'],
  ['line_stage', 'run_id'],
  ['bom_line', 'run_id'],
  ['prelim', 'run_id'],
  ['offer', 'run_id'],
  ['offer_check', 'run_id'],
  ['verdict', 'run_id'],
  ['alternative', 'run_id'],
  ['alt_request', 'run_id'],
  ['run_doc', 'run_id'],
  ['line_cache', 'run_id'],
  ['cached_line', 'run_id'],
  ['purchase_order', 'id'],
  ['purchase_order_line', 'order_id'],
  ['rescue', 'order_id'],
];
// access_grant must come first: SpacetimeDB 2.17 only plans an index join when the probed (right)
// table is a plain scan, and with `tbl` on the right every subscription failed with "Subscriptions
// require indexes on join columns".
export const grantFilter = (tbl: string, col: string) =>
  `SELECT ${tbl}.* FROM access_grant JOIN ${tbl} ON access_grant.subject = ${tbl}.${col} WHERE access_grant.who = :sender`;

/** Delivery country when a customer has set none: the transit model's profile (worker t0_transit.sql). */
export const DEFAULT_DESTINATION = 'DE';
export const destinationOf = (tx: Any, userId: string): string => tx.db.userProfile.userId.find(userId)?.destination ?? DEFAULT_DESTINATION;
