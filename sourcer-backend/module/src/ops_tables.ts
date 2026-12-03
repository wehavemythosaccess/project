// Tables behind the team dashboard ("control center"): the rules of the System page, rescues,
// risk analyses with their findings, and the state of the integrations. Reducers are in index.ts.
// Orders are not stored here: they belong to the ordering backend. Rows refer to an order line
// only by the key `<orderId>:<lineIndex>`.
import { table, t } from 'spacetimedb/server';

// One row, id 0. Missing row means the defaults in DEFAULT_SETTINGS.
export const opsSettings = table(
  { name: 'ops_settings', public: true },
  {
    id: t.u32().primaryKey(),
    marginPct: t.f64(), // Sourcery margin on order volume, percent
    onTimeTarget: t.f64(), // on-time share below which a supplier gets "fix" advice, percent
    minLines: t.u32(), // suppliers with fewer lines get no advice
    autoRescueDays: t.u32(), // the rescue rule reorders lines tracked this many days late or more
    updatedAt: t.timestamp(),
  }
);
export const DEFAULT_SETTINGS = { marginPct: 8, onTimeTarget: 90, minLines: 8, autoRescueDays: 3 };

// A late order line the team decided to reorder by express. Records the decision only.
export const rescue = table(
  { name: 'rescue', public: true },
  {
    key: t.string().primaryKey(), // `<orderId>:<lineIndex>`
    orderId: t.string().index('btree'),
    lineIndex: t.u32(),
    createdAt: t.timestamp(),
  }
);

// One request to the risk worker. `scope` says what is analysed:
//   run        the sourcing run `subject` (a run id); the worker reads the run document itself
//   orders     open order lines, passed in `inputJson` by the caller
//   suppliers  supplier numbers, passed in `inputJson` by the caller
export const riskAnalysis = table(
  { name: 'risk_analysis', public: true },
  {
    id: t.string().primaryKey(),
    scope: t.string().index('btree'), // run | orders | suppliers
    subject: t.string(), // run id for scope run, '' otherwise
    status: t.string(), // queued | running | done | failed
    inputJson: t.string(), // '' for scope run
    requestedAt: t.timestamp(),
    startedAt: t.option(t.timestamp()),
    finishedAt: t.option(t.timestamp()),
    model: t.string(), // model id that answered, '' until claimed
    summary: t.string(), // one or two sentences for the whole analysis
    error: t.string(),
    nFindings: t.u32(),
    inputTokens: t.u32(),
    outputTokens: t.u32(),
  }
);

// One risk the model found. The findings of the newest finished analysis of a scope and subject
// replace the older ones, so the table always holds the current picture.
export const riskFinding = table(
  { name: 'risk_finding', public: true },
  {
    id: t.string().primaryKey(), // `${analysisId}:${n}`
    analysisId: t.string().index('btree'),
    scope: t.string().index('btree'), // run | orders | suppliers
    subject: t.string(), // as in risk_analysis
    ref: t.string(), // run: `<runId>:<lineId>`; orders: `<orderId>:<lineIndex>`; suppliers: supplier name
    title: t.string(), // part number or supplier name, for display
    category: t.string(), // see RISK_CATEGORIES
    severity: t.string(), // high | medium | low
    score: t.u32(), // 0..100, higher is worse
    headline: t.string(),
    detail: t.string(),
    action: t.string(), // what to do about it
    needsAttention: t.bool(), // belongs in the "Needs attention" queue
    rank: t.u32(), // position in that queue across the analysis, 1 = first; 0 if not in it
    evidence: t.array(t.string()), // URLs or the input facts the finding rests on
    status: t.string(), // open | dismissed
    createdAt: t.timestamp(),
  }
);
export const RISK_SCOPES = ['run', 'orders', 'suppliers'];
export const RISK_SEVERITIES = ['high', 'medium', 'low'];
export const RISK_CATEGORIES = [
  'no_source', // nothing orderable was found
  'single_source', // one standard seller only
  'broker_only', // only brokers or marketplaces offer it
  'thin_stock', // stock barely covers the need
  'price', // price far from the reference or from other sellers
  'lead_time', // long or unknown lead time
  'lifecycle', // not recommended for new designs, end of life, obsolete
  'no_alternative', // a risky part without a drop-in alternative
  'data_quality', // the facts themselves are thin or contradictory
  'late_delivery', // an order line that is or will be late
  'supplier_reliability', // a supplier that keeps missing dates
  'supplier_concentration', // too much volume on one supplier
  'other',
];

// What the System page shows per integration. Written by the workers.
export const integrationStatus = table(
  { name: 'integration_status', public: true },
  {
    name: t.string().primaryKey(), // sourcer_worker | keenable | inference | ...
    state: t.string(), // on | off | error
    detail: t.string(),
    checkedAt: t.timestamp(),
  }
);

export const opsTables = { opsSettings, rescue, riskAnalysis, riskFinding, integrationStatus };
