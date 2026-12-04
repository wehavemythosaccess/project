// sourcer: SpacetimeDB module (database name `sourcer`) that receives the Keenable sourcing pipeline's results
// page by page and exposes them to subscribers. SpacetimeDB 2.17.0, TypeScript module.
import { schema, table, t, SenderError, Router, SyncResponse } from 'spacetimedb/server';
import { assembleRunDoc } from './assemble';
import { parseBomCsv, CsvError } from './csv';
import { opsTables, DEFAULT_SETTINGS, RISK_SCOPES, RISK_SEVERITIES, RISK_CATEGORIES } from './ops_tables';
import { cacheTables, cacheKey } from './cache_tables';
import { orderTables, creemEvent, ORDER_MODES, LINE_STATUSES } from './order_tables';
import { agentTables } from './agent_tables';
import { makeAgentHandlers } from './agent';
import { accessTables, grant, revokeAll, backfillGrants, GRANTED_TABLES, grantFilter } from './access';
import { addEvent, clip, setStatus, orderError, orderJson, ORDER_ID_RE, MAX_CENTS } from './orders';
import { makeWebHandlers } from './web_routes';
import { creditTables, chargeRun, refundCachedLine, refundRun, rescaleCredits, bookCredits } from './credits';
import { altTables, altLines, ALT_PASS_CREDITS, ALT_PENDING } from './alt_tables';
import { chatTables, partChatTurn, CHAT_MAX_ANSWER_CHARS, CHAT_STALE_MS } from './chat_tables';

// ---------------------------------------------------------------- nested types
const Evidence = t.object('Evidence', { url: t.string(), raw: t.option(t.string()), quote: t.option(t.string()) });
const PriceBreak = t.object('PriceBreak', { qty: t.f64(), price: t.f64() });
const ShardSpec = t.object('ShardSpec', { label: t.string(), keyLabel: t.string(), lineIds: t.array(t.u32()) });
const PageMeta = t.object('PageMeta', {
  pageNo: t.u32(), // 0-based page index within this query's logical result
  offset: t.u32(), // row offset of this page in the logical result (row_idx = offset + i)
  isLast: t.bool(),
  totalRows: t.option(t.u32()),
  resultSetId: t.string(), // logical result set (the stage query)
  pageResultSetId: t.string(), // result set of the LIMIT/OFFSET page query ('' if not paged)
  previewOnly: t.bool(), // the stage query itself came back as preview
  notes: t.array(t.string()), // Keenable server notes/warnings
  durationMs: t.option(t.u32()), // Keenable wall time for this page's query
  costUsd: t.f64(), // cost of the queries behind this page (0.10 each)
  nQueries: t.u32(), // successful Keenable queries behind this page (stage query, probes, page queries)
  sentAtMs: t.f64(), // orchestrator clock (ms since epoch) just before the HTTP call; for latency measurement
});

// common columns of every stage-row table
const rowCommon = {
  runId: t.string().index('btree'),
  lineId: t.u32(),
  lsKey: t.string().index('btree'), // `${runId}:${lineId}:${stage}`: unit of replacement
  stage: t.string(),
  queryKey: t.string(),
  resultSetId: t.string(),
  rowIdx: t.u32(),
  extraJson: t.string(), // remaining raw columns of the Keenable row, verbatim JSON
};

// ---------------------------------------------------------------- tables
// normalised and delivery columns of an offer (shared by the table and the reducer input)
const offerExtra = {
  src: t.option(t.string()),
  sellerClass: t.option(t.string()), // standard | standard_via_aggregator | broker | marketplace | unknown
  distKey: t.option(t.string()),
  supplierPn: t.option(t.string()), // the seller's own order code / SKU (not the manufacturer part number)
  stockN: t.option(t.f64()),
  needQty: t.option(t.f64()),
  orderQty: t.option(t.f64()),
  unitPriceAtNeed: t.option(t.f64()),
  leadWeeks: t.option(t.f64()),
  dispatchDays: t.option(t.f64()),
  factoryLeadWeeks: t.option(t.f64()),
  nextIncomingDate: t.option(t.string()),
  nextIncomingQty: t.option(t.f64()),
  shipsFrom: t.option(t.string()),
  dateCode: t.option(t.string()),
  condition: t.option(t.string()),
  warrantyClaim: t.option(t.string()),
  buyUrl: t.option(t.string()),
  searchUrl: t.option(t.string()),
  etaBasis: t.option(t.string()),
  etaEarliest: t.option(t.string()), // ISO date
  etaLatest: t.option(t.string()),
  dispatchDaysUsed: t.option(t.f64()),
  transitDaysUsed: t.option(t.f64()),
  outsideEu: t.option(t.bool()),
  shippingBasis: t.option(t.string()),
  flags: t.array(t.string()),
  stockEvidence: t.array(t.string()),
  priceEvidence: t.array(t.string()),
};

// extra verdict columns (shared by the table and the reducer input)
const verdictExtra = {
  bestUrl: t.option(t.string()),
  maxBrokerStock: t.option(t.f64()),
  minBrokerUsd: t.option(t.f64()),
  etaStandardEarliest: t.option(t.string()),
  etaOverallEarliest: t.option(t.string()),
  etaStandardUrl: t.option(t.string()),
  etaOverallUrl: t.option(t.string()),
};

const run = table(
  { name: 'run', public: true },
  {
    runId: t.string().primaryKey(),
    bomName: t.string(),
    status: t.string(), // queued | running | complete | partial | failed | cancelled
    nLines: t.u32(),
    buildQty: t.u32(),
    destination: t.string(), // ISO country of delivery
    workerId: t.option(t.string()),
    source: t.string(), // csv | api
    csvRows: t.u32(), // data rows read from an uploaded CSV (0 for api runs)
    shardLabels: t.array(t.string()),
    createdAt: t.timestamp(),
    updatedAt: t.timestamp(),
    finishedAt: t.option(t.timestamp()),
    costUsd: t.f64(),
    queriesOk: t.u32(),
    docVersion: t.u32(),
    note: t.string(),
    // Added later, so at the end and with a default (deploy/README.md, "Schema changes").
    ownerId: t.string().default(''), // Clerk user id of the customer who queued it; '' for worker, CLI and older runs
  }
);

const runRequestLine = table(
  { name: 'run_request_line', public: true },
  {
    id: t.string().primaryKey(), // `${runId}:${lineId}`
    runId: t.string().index('btree'),
    lineId: t.u32(),
    mpn: t.string(),
    qtyPerBoard: t.u32(),
    description: t.option(t.string()),
    refPriceUsd: t.option(t.f64()),
    kind: t.string(), // mpn | generic
  }
);

const shard = table(
  { name: 'shard', public: true },
  {
    shardId: t.string().primaryKey(), // `${runId}:${label}`
    runId: t.string().index('btree'),
    label: t.string(),
    keyLabel: t.string(), // human label of the Keenable key/org, never the key
    lineIds: t.array(t.u32()),
    status: t.string(), // pending | running | done | failed
    stage: t.string(),
    queriesOk: t.u32(),
    queriesFailed: t.u32(),
    costUsd: t.f64(),
    error: t.option(t.string()),
    updatedAt: t.timestamp(),
    finishedAt: t.option(t.timestamp()),
  }
);

const query = table(
  { name: 'query', public: true },
  {
    queryKey: t.string().primaryKey(), // `${runId}/${shard}/${stage}/b${batch}/a${attempt}`
    seq: t.u32().unique().autoInc(), // global arrival order of begin_query; newer attempt wins
    runId: t.string().index('btree'),
    shardLabel: t.string(),
    stage: t.string(),
    batch: t.u32(),
    attempt: t.u32(),
    keyLabel: t.string(),
    lineIds: t.array(t.u32()),
    tag: t.string(),
    sqlSha: t.string(),
    resultSetId: t.option(t.string()),
    pageResultSetIds: t.array(t.string()),
    pagesSeen: t.array(t.u32()),
    status: t.string(), // running | paging | done | failed | abandoned
    startedAt: t.timestamp(),
    finishedAt: t.option(t.timestamp()),
    durationMs: t.option(t.u32()),
    totalRows: t.option(t.u32()),
    rowsReceived: t.u32(),
    previewOnly: t.bool(),
    notes: t.array(t.string()),
    costUsd: t.f64(),
    error: t.option(t.string()),
    lastSentAtMs: t.f64(),
  }
);

const lineStage = table(
  { name: 'line_stage', public: true },
  {
    lsId: t.string().primaryKey(), // `${runId}:${lineId}:${stage}`
    runId: t.string().index('btree'),
    lineId: t.u32(),
    stage: t.string(),
    status: t.string(), // running | paging | done | failed | stale
    queryKey: t.string(), // query whose rows are current for this line+stage
    seq: t.u32(),
    nRows: t.u32(),
    updatedAt: t.timestamp(),
  }
);

const bomLine = table(
  { name: 'bom_line', public: true },
  {
    id: t.string().primaryKey(), // `${runId}:${lineId}`
    ...rowCommon,
    shardLabel: t.string(),
    mpn: t.string(),
    qtyPerBoard: t.u32(),
    description: t.option(t.string()),
    refPriceUsd: t.option(t.f64()),
    kind: t.string(), // mpn | generic
  }
);

const prelim = table(
  { name: 'prelim', public: true },
  {
    id: t.string().primaryKey(), // `${runId}:${lineId}`
    ...rowCommon,
    orderableMpn: t.option(t.string()),
    manufacturer: t.option(t.string()),
    pkg: t.option(t.string()),
    func: t.option(t.string()),
    lifecycle: t.option(t.string()),
    nPages: t.option(t.u32()),
    medianUsd: t.option(t.f64()),
    leadTime: t.option(t.string()),
    datasheetUrl: t.option(t.string()),
    productUrl: t.option(t.string()),
    sources: t.array(Evidence),
  }
);

const offer = table(
  { name: 'offer', public: true },
  {
    id: t.string().primaryKey(), // `${queryKey}#${rowIdx}`
    ...rowCommon,
    role: t.string(), // original | alternative
    candidateMpn: t.string(),
    distributor: t.option(t.string()),
    offeredMpn: t.option(t.string()),
    url: t.option(t.string()),
    domain: t.option(t.string()),
    stock: t.option(t.f64()),
    stockRaw: t.option(t.string()),
    moq: t.option(t.f64()),
    currency: t.option(t.string()),
    priceBreaks: t.array(PriceBreak),
    packaging: t.option(t.string()),
    ...offerExtra,
    // Added later, so at the end and with a default (deploy/README.md, "Schema changes").
    orderMultiple: t.option(t.f64()).default(undefined), // the seller sells only multiples of this (reel, tray, "multiples of 10")
    fullReelQty: t.option(t.f64()).default(undefined), // pieces on one full reel when the offer is sold as full reels only
  }
);

const offerCheck = table(
  { name: 'offer_check', public: true },
  {
    id: t.string().primaryKey(), // `${runId}:${lineId}:${hash(url)}`
    ...rowCommon,
    role: t.string(),
    candidateMpn: t.string(),
    url: t.string(),
    distributor: t.option(t.string()),
    checkStatus: t.string(), // confirmed | changed | unreadable
    prevStockN: t.option(t.f64()),
    freshStockN: t.option(t.f64()),
    prevUnitPrice: t.option(t.f64()),
    freshUnitPrice: t.option(t.f64()),
    freshEvidence: t.array(t.string()),
    checkedAt: t.timestamp(),
  }
);

const verdict = table(
  { name: 'verdict', public: true },
  {
    id: t.string().primaryKey(), // `${runId}:${lineId}:${role}:${candidateMpn}`
    ...rowCommon,
    role: t.string(),
    candidateMpn: t.string(),
    verdict: t.string(), // OK | UNAVAILABLE | PRICE_CRAZY | NO_PRICE | NO_DATA
    needQty: t.option(t.f64()),
    totalStandardStock: t.option(t.f64()),
    bestDist: t.option(t.string()),
    bestMpn: t.option(t.string()),
    bestUnitUsd: t.option(t.f64()),
    bestExtUsd: t.option(t.f64()),
    refPrice: t.option(t.f64()),
    priceRatio: t.option(t.f64()),
    leadWeeksMin: t.option(t.f64()),
    nOffers: t.option(t.u32()),
    ...verdictExtra,
  }
);

const alternative = table(
  { name: 'alternative', public: true },
  {
    id: t.string().primaryKey(), // `${queryKey}#${rowIdx}`
    ...rowCommon,
    origMpn: t.string(),
    altMpn: t.string(),
    altManufacturer: t.option(t.string()),
    dropIn: t.string(), // drop_in | drop_in_check | not_drop_in | unverified
    tagBasis: t.option(t.string()),
    diffClass: t.option(t.string()),
    pkgMatch: t.option(t.string()),
    altPkg: t.option(t.string()),
    orderable: t.option(t.bool()),
    relations: t.option(t.string()),
    compat: t.option(t.string()),
    diffs: t.option(t.string()),
    nPages: t.option(t.u32()),
    nHosts: t.option(t.u32()),
    evidence: t.array(t.string()),
    urls: t.array(t.string()),
  }
);

const runDoc = table(
  { name: 'run_doc', public: true },
  {
    runId: t.string().primaryKey(),
    version: t.u32(),
    status: t.string(), // run status the doc was built for
    builtAt: t.timestamp(),
    sizeBytes: t.u32(),
    json: t.string(),
  }
);

const spacetimedb = schema(
  { run, runRequestLine, shard, query, lineStage, bomLine, prelim, offer, offerCheck, verdict, alternative, runDoc, ...opsTables, ...orderTables, ...agentTables, ...cacheTables, ...accessTables, ...creditTables, ...altTables, ...chatTables },
  {
    env: {
      INGEST_IDENTITIES: t.string(),
      SERVICE_IDENTITIES: t.string(),
      AUTH_ISSUERS: t.string(),
      // Ordering MCP (agent.ts): secret shared with the web app, and the web app's base URL.
      SOURCER_MCP_SECRET: t.option(t.string()),
      MCP_WEB_URL: t.option(t.string()),
    },
  }
);
export default spacetimedb;

// Row-level security (access.ts): every caller but the owner sees only the runs and orders it holds a grant for.
export const rlsAccessGrant = spacetimedb.clientVisibilityFilter.sql('SELECT * FROM access_grant WHERE who = :sender');
export const rlsGranted = spacetimedb.exportGroup(
  Object.fromEntries(GRANTED_TABLES.map(([tbl, col]) => [`rls_${tbl}`, spacetimedb.clientVisibilityFilter.sql(grantFilter(tbl, col))]))
);

// ---------------------------------------------------------------- input row types
const SeedIn = t.object('SeedIn', {
  lineId: t.u32(),
  mpn: t.string(),
  qtyPerBoard: t.u32(),
  description: t.option(t.string()),
  refPriceUsd: t.option(t.f64()),
  kind: t.string(), // mpn | generic
  extraJson: t.string(),
});
const BomLineIn = t.object('BomLineIn', {
  lineId: t.u32(),
  mpn: t.string(),
  qtyPerBoard: t.u32(),
  description: t.option(t.string()),
  refPriceUsd: t.option(t.f64()),
  kind: t.option(t.string()), // mpn (default) | generic
});
const PrelimIn = t.object('PrelimIn', {
  lineId: t.u32(),
  orderableMpn: t.option(t.string()),
  manufacturer: t.option(t.string()),
  pkg: t.option(t.string()),
  func: t.option(t.string()),
  lifecycle: t.option(t.string()),
  nPages: t.option(t.u32()),
  medianUsd: t.option(t.f64()),
  leadTime: t.option(t.string()),
  datasheetUrl: t.option(t.string()),
  productUrl: t.option(t.string()),
  sources: t.array(Evidence),
  extraJson: t.string(),
});
const OfferIn = t.object('OfferIn', {
  lineId: t.u32(),
  role: t.string(),
  candidateMpn: t.string(),
  distributor: t.option(t.string()),
  offeredMpn: t.option(t.string()),
  url: t.option(t.string()),
  domain: t.option(t.string()),
  stock: t.option(t.f64()),
  stockRaw: t.option(t.string()),
  moq: t.option(t.f64()),
  currency: t.option(t.string()),
  priceBreaks: t.array(PriceBreak),
  packaging: t.option(t.string()),
  ...offerExtra,
  orderMultiple: t.option(t.f64()),
  fullReelQty: t.option(t.f64()),
  extraJson: t.string(),
});
const CheckIn = t.object('CheckIn', {
  lineId: t.u32(),
  role: t.string(),
  candidateMpn: t.string(),
  url: t.string(),
  distributor: t.option(t.string()),
  checkStatus: t.string(),
  prevStockN: t.option(t.f64()),
  freshStockN: t.option(t.f64()),
  prevUnitPrice: t.option(t.f64()),
  freshUnitPrice: t.option(t.f64()),
  freshEvidence: t.array(t.string()),
  extraJson: t.string(),
});
const VerdictIn = t.object('VerdictIn', {
  lineId: t.u32(),
  role: t.string(),
  candidateMpn: t.string(),
  verdict: t.string(),
  needQty: t.option(t.f64()),
  totalStandardStock: t.option(t.f64()),
  bestDist: t.option(t.string()),
  bestMpn: t.option(t.string()),
  bestUnitUsd: t.option(t.f64()),
  bestExtUsd: t.option(t.f64()),
  refPrice: t.option(t.f64()),
  priceRatio: t.option(t.f64()),
  leadWeeksMin: t.option(t.f64()),
  nOffers: t.option(t.u32()),
  ...verdictExtra,
  extraJson: t.string(),
});
const AltIn = t.object('AltIn', {
  lineId: t.u32(),
  origMpn: t.string(),
  altMpn: t.string(),
  altManufacturer: t.option(t.string()),
  dropIn: t.string(),
  tagBasis: t.option(t.string()),
  diffClass: t.option(t.string()),
  pkgMatch: t.option(t.string()),
  altPkg: t.option(t.string()),
  orderable: t.option(t.bool()),
  relations: t.option(t.string()),
  compat: t.option(t.string()),
  diffs: t.option(t.string()),
  nPages: t.option(t.u32()),
  nHosts: t.option(t.u32()),
  evidence: t.array(t.string()),
  urls: t.array(t.string()),
  extraJson: t.string(),
});

// ---------------------------------------------------------------- helpers
const STAGE_ORDER = ['S0', 'S1', 'S3', 'S3B', 'S4', 'S5', 'S6', 'S6V', 'S8'];
// stage -> accessor of the table holding its rows
const STAGE_TABLE: Record<string, string> = {
  S0: 'bomLine',
  S1: 'prelim',
  S3: 'offer',
  S4: 'verdict',
  S3B: 'offer',
  S5: 'alternative',
  S6: 'offer',
  S6V: 'verdict',
  S8: 'offerCheck',
};

// stable 32-bit FNV-1a hash of a string, as 8 hex digits
function stableHash(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

// Who may call this database. SpacetimeDB accepts a JWT of ANY OpenID Connect issuer (it checks the
// signature and expiry against that issuer's JWKS) and hands out anonymous identities of its own,
// so the issuer is checked here. With AUTH_ISSUERS set, a caller must be one of:
//   writer:  identity in INGEST_IDENTITIES (the worker); may call every reducer
//   service: identity in SERVICE_IDENTITIES (server-side callers such as the web server)
//   user:    JWT whose issuer is listed in AUTH_ISSUERS (the Clerk session token of the web app)
// Services and users may call the reducers that are not reserved for writers. With AUTH_ISSUERS
// empty nothing but the writer check applies: every identity, anonymous ones included, is a user.
function envList(ctx: any, name: string): string[] {
  return String(ctx.env[name] || '')
    .split(',')
    .map((s: string) => s.trim())
    .filter((s: string) => s.length > 0);
}

const hexOf = (s: string) => s.toLowerCase().replace(/^0x/, '');
const isListed = (ctx: any, name: string) => envList(ctx, name).map(hexOf).includes(hexOf(ctx.sender.toHexString()));
const trimIssuer = (s: string) => s.replace(/\/+$/, '');

function isWriter(ctx: any): boolean {
  return isListed(ctx, 'INGEST_IDENTITIES');
}

/** The worker or a server-side caller (SERVICE_IDENTITIES). */
function isStaff(ctx: any): boolean {
  return ctx.senderAuth.isInternal || isWriter(ctx) || isListed(ctx, 'SERVICE_IDENTITIES');
}

function requireStaff(ctx: any) {
  if (!isStaff(ctx)) throw new SenderError('only the worker and the web server may call this; customers go through the web app');
}

/** The Clerk user id (JWT subject) of a signed-in customer, '' for every other caller. */
// Without AUTH_ISSUERS (local development) any token's subject counts.
function callerUserId(ctx: any): string {
  if (isStaff(ctx)) return '';
  const jwt = ctx.senderAuth.jwt;
  const issuers = envList(ctx, 'AUTH_ISSUERS').map(trimIssuer);
  if (!jwt || (issuers.length > 0 && !issuers.includes(trimIssuer(jwt.issuer)))) return '';
  return String(jwt.subject ?? '');
}

function isUser(ctx: any): boolean {
  const issuers = envList(ctx, 'AUTH_ISSUERS').map(trimIssuer);
  if (issuers.length === 0) return true;
  if (ctx.senderAuth.isInternal || isWriter(ctx) || isListed(ctx, 'SERVICE_IDENTITIES')) return true;
  const jwt = ctx.senderAuth.jwt;
  return jwt != null && issuers.includes(trimIssuer(jwt.issuer));
}

function requireUser(ctx: any) {
  if (!isUser(ctx)) throw new SenderError('not signed in: this database only accepts signed-in users');
}

function requireWriter(ctx: any) {
  if (!isWriter(ctx)) {
    const me = ctx.sender.toHexString().toLowerCase().replace(/^0x/, '');
    throw new SenderError(`identity ${me.slice(0, 12)}.. may not write`);
  }
  backfillGrants(ctx); // once, after the deploy that added grants
  rescaleCredits(ctx); // once, after the deploy that made a credit one cent
}

// Refuses the connection (WebSocket subscriptions included) of a caller that is not a user.
export const onConnect = spacetimedb.clientConnected((ctx) => {
  requireUser(ctx);
  if (isWriter(ctx)) backfillGrants(ctx);
});

// Labels only: refuse anything that looks like a credential.
function checkKeyLabel(label: string) {
  if (label.length > 32 || /[A-Za-z0-9_\-]{24,}/.test(label))
    throw new SenderError('keyLabel looks like a secret; pass a short human label, never the key');
}

const lsIdOf = (runId: string, lineId: number, stage: string) => `${runId}:${lineId}:${stage}`;

function mustRun(ctx: any, runId: string) {
  const r = ctx.db.run.runId.find(runId);
  if (!r) throw new SenderError(`unknown run ${runId}`);
  return r;
}

function collectRun(db: any, runId: string) {
  const r = db.run.runId.find(runId);
  if (!r) return null;
  return {
    run: r,
    shards: [...db.shard.runId.filter(runId)],
    requestLines: [...db.runRequestLine.runId.filter(runId)],
    lines: [...db.bomLine.runId.filter(runId)],
    lineStages: [...db.lineStage.runId.filter(runId)],
    queries: [...db.query.runId.filter(runId)],
    prelims: [...db.prelim.runId.filter(runId)],
    offers: [...db.offer.runId.filter(runId)],
    checks: [...db.offerCheck.runId.filter(runId)],
    verdicts: [...db.verdict.runId.filter(runId)],
    alternatives: [...db.alternative.runId.filter(runId)],
    altRequests: [...db.altRequest.runId.filter(runId)],
  };
}

function rebuildDoc(ctx: any, runId: string) {
  const rows = collectRun(ctx.db, runId);
  if (!rows) return;
  const json = JSON.stringify(assembleRunDoc(rows));
  const r = rows.run;
  const version = r.docVersion + 1;
  const doc = { runId, version, status: r.status, builtAt: ctx.timestamp, sizeBytes: json.length, json };
  if (ctx.db.runDoc.runId.find(runId)) ctx.db.runDoc.runId.update(doc);
  else ctx.db.runDoc.insert(doc);
  ctx.db.run.runId.update({ ...ctx.db.run.runId.find(runId), docVersion: version, updatedAt: ctx.timestamp });
}

function maybeFinishRun(ctx: any, runId: string) {
  const r = mustRun(ctx, runId);
  if (r.status === 'cancelled') return; // a cancelled run never changes status again
  const shards = [...ctx.db.shard.runId.filter(runId)];
  const finished = shards.every((s: any) => s.status === 'done' || s.status === 'failed');
  if (!finished) return;
  const status = shards.every((s: any) => s.status === 'done') ? 'complete' : 'partial';
  ctx.db.run.runId.update({ ...r, status, finishedAt: r.finishedAt ?? ctx.timestamp, updatedAt: ctx.timestamp });
  rebuildDoc(ctx, runId);
  indexRunForCache(ctx, runId);
}

// ---------------------------------------------------------------- line cache (tables in cache_tables.ts)
const UNFINISHED_STAGE = ['running', 'paging', 'failed'];

// Remember where the result of each well-sourced line of a finished run is stored. A line that was itself
// replayed is skipped, so that the age of a cached result is the age of the run that really sourced it.
function indexRunForCache(ctx: any, runId: string) {
  const r = mustRun(ctx, runId);
  const doneShards = new Set<string>();
  for (const s of ctx.db.shard.runId.filter(runId)) if (s.status === 'done') doneShards.add(s.label);
  const unfinished = new Set<number>();
  for (const ls of ctx.db.lineStage.runId.filter(runId)) if (UNFINISHED_STAGE.includes(ls.status)) unfinished.add(ls.lineId);
  const answered = new Set<number>();
  for (const v of ctx.db.verdict.runId.filter(runId))
    if (v.stage === 'S4' && v.verdict !== 'NO_DATA') answered.add(v.lineId);
  for (const l of ctx.db.bomLine.runId.filter(runId)) {
    if (!doneShards.has(l.shardLabel) || unfinished.has(l.lineId) || !answered.has(l.lineId)) continue;
    if (ctx.db.cachedLine.id.find(`${runId}:${l.lineId}`)) continue;
    const row = {
      key: cacheKey(l.kind, l.mpn, Number(l.qtyPerBoard) * Number(r.buildQty), r.destination),
      runId, lineId: l.lineId, cachedAt: ctx.timestamp,
    };
    if (ctx.db.lineCache.key.find(row.key)) ctx.db.lineCache.key.update(row);
    else ctx.db.lineCache.insert(row);
  }
}

// Core of every ingest reducer. One call = one page of one stage query = one transaction.
function ingestPage(
  ctx: any,
  runId: string,
  queryKey: string,
  stage: string,
  meta: any,
  rows: Array<{ lineId: number }>,
  makeRow: (row: any, rowIdx: number, lsKey: string, q: any) => any
) {
  requireWriter(ctx);
  if (!STAGE_TABLE[stage]) throw new SenderError(`stage ${stage} has no table to ingest into`);
  const r = mustRun(ctx, runId);
  if (r.status === 'cancelled') return; // late pages of a cancelled run are dropped
  const q0 = ctx.db.query.queryKey.find(queryKey);
  if (!q0) throw new SenderError(`unknown query ${queryKey}; call begin_query first`);
  const q = { ...q0, resultSetId: meta.resultSetId };
  if (q.runId !== runId || q.stage !== stage)
    throw new SenderError(`query ${queryKey} is ${q.runId}/${q.stage}, not ${runId}/${stage}`);
  if (q.status === 'abandoned') {
    console.warn(`ignored page ${meta.pageNo} of abandoned query ${queryKey}`);
    return;
  }
  for (const row of rows)
    if (!q.lineIds.includes(row.lineId)) throw new SenderError(`row for line ${row.lineId} not in query ${queryKey}`);

  const tbl = (ctx.db as any)[STAGE_TABLE[stage]];
  const active = new Set<number>();
  for (const lineId of q.lineIds) {
    const lsId = lsIdOf(runId, lineId, stage);
    const ls = ctx.db.lineStage.lsId.find(lsId);
    if (!ls) {
      ctx.db.lineStage.insert({ lsId, runId, lineId, stage, status: 'paging', queryKey, seq: q.seq, nRows: 0, updatedAt: ctx.timestamp });
      active.add(lineId);
    } else if (ls.queryKey === queryKey) {
      active.add(lineId);
    } else if (ls.seq > q.seq) {
      console.warn(`line ${lineId} ${stage}: page of older query ${queryKey} ignored (current ${ls.queryKey})`);
    } else {
      // newer attempt / rerun: replace this line's rows for this stage
      tbl.lsKey.delete(lsId);
      ctx.db.lineStage.lsId.update({ ...ls, status: 'paging', queryKey, seq: q.seq, nRows: 0, updatedAt: ctx.timestamp });
      for (const later of STAGE_ORDER.slice(STAGE_ORDER.indexOf(stage) + 1)) {
        const dl = ctx.db.lineStage.lsId.find(lsIdOf(runId, lineId, later));
        if (dl && dl.status === 'done') ctx.db.lineStage.lsId.update({ ...dl, status: 'stale', updatedAt: ctx.timestamp });
      }
      active.add(lineId);
    }
  }

  rows.forEach((row, i) => {
    if (!active.has(row.lineId)) return;
    const rec = makeRow(row, meta.offset + i, lsIdOf(runId, row.lineId, stage), q);
    if (tbl.id.find(rec.id)) tbl.id.update(rec);
    else tbl.insert(rec);
  });

  const newPage = !q.pagesSeen.includes(meta.pageNo);
  let rowsReceived = 0;
  for (const lineId of active) {
    const lsId = lsIdOf(runId, lineId, stage);
    const cnt = [...tbl.lsKey.filter(lsId)].length;
    rowsReceived += cnt;
    const ls = ctx.db.lineStage.lsId.find(lsId);
    ctx.db.lineStage.lsId.update({ ...ls, nRows: cnt, status: meta.isLast ? 'done' : 'paging', updatedAt: ctx.timestamp });
  }
  const pageIds = meta.pageResultSetId && !q.pageResultSetIds.includes(meta.pageResultSetId)
    ? [...q.pageResultSetIds, meta.pageResultSetId] : q.pageResultSetIds;
  const notes = [...q.notes];
  for (const nt of meta.notes) if (!notes.includes(nt)) notes.push(nt);
  const wasDone = q.status === 'done';
  ctx.db.query.queryKey.update({
    ...q,
    resultSetId: meta.resultSetId,
    pageResultSetIds: pageIds,
    pagesSeen: newPage ? [...q.pagesSeen, meta.pageNo] : q.pagesSeen,
    status: wasDone || meta.isLast ? 'done' : 'paging',
    finishedAt: meta.isLast ? ctx.timestamp : q.finishedAt,
    durationMs: newPage && meta.durationMs !== undefined ? (q.durationMs ?? 0) + meta.durationMs : q.durationMs,
    totalRows: meta.totalRows ?? q.totalRows,
    rowsReceived,
    previewOnly: q.previewOnly || meta.previewOnly,
    notes,
    costUsd: newPage ? q.costUsd + meta.costUsd : q.costUsd,
    lastSentAtMs: meta.sentAtMs,
  });
  if (newPage) {
    const s = ctx.db.shard.shardId.find(`${runId}:${q.shardLabel}`);
    ctx.db.shard.shardId.update({
      ...s,
      costUsd: s.costUsd + meta.costUsd,
      queriesOk: s.queriesOk + meta.nQueries,
      updatedAt: ctx.timestamp,
    });
    ctx.db.run.runId.update({
      ...r,
      costUsd: r.costUsd + meta.costUsd,
      queriesOk: r.queriesOk + meta.nQueries,
      updatedAt: ctx.timestamp,
    });
  }
  // a rerun after the run finished keeps the stored document current
  if (meta.isLast && mustRun(ctx, runId).status !== 'running') rebuildDoc(ctx, runId);
}

const common = (row: any, rowIdx: number, lsKey: string, q: any, stage: string) => ({
  runId: q.runId,
  lineId: row.lineId,
  lsKey,
  stage,
  queryKey: q.queryKey,
  resultSetId: q.resultSetId ?? '',
  rowIdx,
  extraJson: row.extraJson,
});

// ---------------------------------------------------------------- reducers
function insertShards(ctx: any, runId: string, shards: Array<{ label: string; keyLabel: string; lineIds: number[] }>) {
  const all = new Set<number>();
  const labels = new Set<string>();
  for (const s of shards) {
    checkKeyLabel(s.keyLabel);
    if (labels.has(s.label)) throw new SenderError(`duplicate shard label ${s.label}`);
    labels.add(s.label);
    for (const l of s.lineIds) {
      if (all.has(l)) throw new SenderError(`line ${l} in two shards`);
      all.add(l);
    }
  }
  for (const s of shards)
    ctx.db.shard.insert({
      shardId: `${runId}:${s.label}`, runId, label: s.label, keyLabel: s.keyLabel, lineIds: s.lineIds,
      status: 'pending', stage: '', queriesOk: 0, queriesFailed: 0, costUsd: 0, error: undefined,
      updatedAt: ctx.timestamp, finishedAt: undefined,
    });
}

// Direct run (CLI): creates the run already running.
export const create_run = spacetimedb.reducer(
  {
    runId: t.string(), bomName: t.string(), nLines: t.u32(), buildQty: t.u32(), destination: t.string(),
    shards: t.array(ShardSpec), note: t.string(),
  },
  (ctx, { runId, bomName, nLines, buildQty, destination, shards, note }) => {
    requireWriter(ctx);
    const existing = ctx.db.run.runId.find(runId);
    if (existing) {
      const same = JSON.stringify(existing.shardLabels) === JSON.stringify(shards.map((s) => s.label));
      if (!same) throw new SenderError(`run ${runId} exists with other shards`);
      return; // idempotent: resume after crash
    }
    ctx.db.run.insert({
      runId, bomName, status: 'running', nLines, buildQty, destination, workerId: undefined, source: 'api', csvRows: 0,
      shardLabels: shards.map((s) => s.label),
      createdAt: ctx.timestamp, updatedAt: ctx.timestamp, finishedAt: undefined, costUsd: 0, queriesOk: 0, docVersion: 0, note,
      ownerId: '',
    });
    grant(ctx, runId);
    insertShards(ctx, runId, shards);
  }
);

function queueRun(
  ctx: any, runId: string, bomName: string,
  lines: Array<{ lineId: number; mpn: string; qtyPerBoard: number; description?: string; refPriceUsd?: number; kind?: string }>,
  buildQty: number, destination: string, source: string, csvRows: number, ownerId: string
) {
  if (!runId.trim() || runId.length > 128) throw new SenderError('run_id must be 1..128 characters');
  if (destination.length > 8) throw new SenderError('destination must be an ISO country code');
  if (ctx.db.run.runId.find(runId)) throw new SenderError(`run ${runId} already exists`);
  if (lines.length === 0) throw new SenderError('lines must not be empty');
  if (buildQty < 1) throw new SenderError('build_qty must be at least 1');
  const seen = new Set<number>();
  for (const l of lines) {
    if (seen.has(l.lineId)) throw new SenderError(`duplicate line id ${l.lineId}`);
    seen.add(l.lineId);
  }
  for (const l of lines)
    ctx.db.runRequestLine.insert({
      id: `${runId}:${l.lineId}`, runId, lineId: l.lineId, mpn: l.mpn, qtyPerBoard: l.qtyPerBoard,
      description: l.description, refPriceUsd: l.refPriceUsd, kind: l.kind === 'generic' ? 'generic' : 'mpn',
    });
  ctx.db.run.insert({
    runId, bomName, status: 'queued', nLines: lines.length, buildQty, destination, workerId: undefined,
    source, csvRows, shardLabels: [], createdAt: ctx.timestamp, updatedAt: ctx.timestamp, finishedAt: undefined,
    costUsd: 0, queriesOk: 0, docVersion: 0, note: '', ownerId,
  });
  // LINE_COST credits per line of a customer run (credits.ts); without them the whole call is rolled back.
  chargeRun(ctx, runId, ownerId, lines.length);
  // The customer's session sees the run (it is a reducer call); MCP runs are read through the module's routes.
  grant(ctx, runId, ownerId && ctx.sender ? [ctx.sender] : []);
}

// Queue a run: callable by any user; the run belongs to the caller. A worker picks it up with claim_run.
export const request_run = spacetimedb.reducer(
  { runId: t.string(), bomName: t.string(), lines: t.array(BomLineIn), buildQty: t.u32(), destination: t.string() },
  (ctx, { runId, bomName, lines, buildQty, destination }) => {
    requireUser(ctx);
    queueRun(ctx, runId, bomName, lines, buildQty, destination, 'api', 0, callerUserId(ctx));
  }
);

// Queue a run from CSV text uploaded by the frontend: callable by any user; the run belongs to the caller.
export const upload_bom_csv = spacetimedb.reducer(
  { runId: t.string(), bomName: t.string(), csv: t.string(), buildQty: t.u32(), destination: t.string() },
  (ctx, { runId, bomName, csv, buildQty, destination }) => {
    requireUser(ctx);
    let parsed;
    try {
      parsed = parseBomCsv(csv);
    } catch (e) {
      if (e instanceof CsvError) throw new SenderError(e.message);
      throw e;
    }
    queueRun(ctx, runId, bomName, parsed.lines, buildQty, destination, 'csv', parsed.csvRows, callerUserId(ctx));
  }
);

// A worker claims a queued run and defines its shards. Fails unless the run is queued.
export const claim_run = spacetimedb.reducer(
  { runId: t.string(), workerId: t.string(), shards: t.array(ShardSpec) },
  (ctx, { runId, workerId, shards }) => {
    requireWriter(ctx);
    const r = mustRun(ctx, runId);
    if (r.status !== 'queued') throw new SenderError(`run ${runId} is ${r.status}, not queued`);
    const requested = new Set<number>([...ctx.db.runRequestLine.runId.filter(runId)].map((l: any) => l.lineId));
    for (const s of shards)
      for (const l of s.lineIds)
        if (!requested.has(l)) throw new SenderError(`line ${l} of shard ${s.label} is not part of run ${runId}`);
    insertShards(ctx, runId, shards);
    ctx.db.run.runId.update({
      ...r, status: 'running', workerId, shardLabels: shards.map((s) => s.label), updatedAt: ctx.timestamp,
    });
  }
);

export const begin_query = spacetimedb.reducer(
  {
    runId: t.string(), shardLabel: t.string(), queryKey: t.string(), stage: t.string(), batch: t.u32(),
    attempt: t.u32(), keyLabel: t.string(), lineIds: t.array(t.u32()), tag: t.string(), sqlSha: t.string(),
    sentAtMs: t.f64(),
  },
  (ctx, a) => {
    requireWriter(ctx);
    mustRun(ctx, a.runId);
    if (!a.stage.trim()) throw new SenderError('stage must not be empty');
    checkKeyLabel(a.keyLabel);
    const s = ctx.db.shard.shardId.find(`${a.runId}:${a.shardLabel}`);
    if (!s) throw new SenderError(`unknown shard ${a.shardLabel}`);
    for (const l of a.lineIds) if (!s.lineIds.includes(l)) throw new SenderError(`line ${l} is not in shard ${a.shardLabel}`);
    if (ctx.db.query.queryKey.find(a.queryKey)) return; // duplicate delivery
    for (const old of ctx.db.query.runId.filter(a.runId))
      if (old.shardLabel === a.shardLabel && old.stage === a.stage && old.batch === a.batch &&
          old.attempt < a.attempt && (old.status === 'running' || old.status === 'paging'))
        ctx.db.query.queryKey.update({ ...old, status: 'abandoned', finishedAt: ctx.timestamp });
    ctx.db.query.insert({
      queryKey: a.queryKey, seq: 0, runId: a.runId, shardLabel: a.shardLabel, stage: a.stage, batch: a.batch,
      attempt: a.attempt, keyLabel: a.keyLabel, lineIds: a.lineIds, tag: a.tag, sqlSha: a.sqlSha,
      resultSetId: undefined, pageResultSetIds: [], pagesSeen: [], status: 'running', startedAt: ctx.timestamp,
      finishedAt: undefined, durationMs: undefined, totalRows: undefined, rowsReceived: 0, previewOnly: false,
      notes: [], costUsd: 0, error: undefined, lastSentAtMs: a.sentAtMs,
    });
    // stages without a row table (intermediate queries) have no line_stage
    for (const lineId of STAGE_TABLE[a.stage] ? a.lineIds : []) {
      const lsId = lsIdOf(a.runId, lineId, a.stage);
      const ls = ctx.db.lineStage.lsId.find(lsId);
      if (ls) ctx.db.lineStage.lsId.update({ ...ls, status: 'running', updatedAt: ctx.timestamp });
      else ctx.db.lineStage.insert({ lsId, runId: a.runId, lineId, stage: a.stage, status: 'running', queryKey: '', seq: 0, nRows: 0, updatedAt: ctx.timestamp });
    }
    // a rerun after the shard finished does not reopen it; the doc is rebuilt when the rerun lands
    const st = s.status === 'done' || s.status === 'failed' ? s.status : 'running';
    ctx.db.shard.shardId.update({ ...s, status: st, stage: a.stage, updatedAt: ctx.timestamp });
  }
);

export const fail_query = spacetimedb.reducer(
  { runId: t.string(), queryKey: t.string(), error: t.string(), durationMs: t.option(t.u32()), notes: t.array(t.string()) },
  (ctx, a) => {
    requireWriter(ctx);
    const q = ctx.db.query.queryKey.find(a.queryKey);
    if (!q) throw new SenderError(`unknown query ${a.queryKey}`);
    if (q.status === 'failed' || q.status === 'done') return;
    ctx.db.query.queryKey.update({ ...q, status: 'failed', error: a.error, durationMs: a.durationMs, notes: a.notes, finishedAt: ctx.timestamp });
    for (const lineId of q.lineIds) {
      const ls = ctx.db.lineStage.lsId.find(lsIdOf(q.runId, lineId, q.stage));
      // keep an earlier attempt's rows as current if there are any
      if (ls && ls.queryKey !== a.queryKey)
        ctx.db.lineStage.lsId.update({ ...ls, status: ls.queryKey ? 'done' : 'failed', updatedAt: ctx.timestamp });
      // pages of this very query were already ingested: the line stage is incomplete, not "paging"
      else if (ls) ctx.db.lineStage.lsId.update({ ...ls, status: 'failed', updatedAt: ctx.timestamp });
    }
    const s = ctx.db.shard.shardId.find(`${q.runId}:${q.shardLabel}`)!;
    ctx.db.shard.shardId.update({ ...s, queriesFailed: s.queriesFailed + 1, updatedAt: ctx.timestamp });
  }
);

// Closes an intermediate query (no ingested rows). A second call is a no-op.
export const finish_query = spacetimedb.reducer(
  {
    runId: t.string(), queryKey: t.string(), resultSetId: t.string(), totalRows: t.option(t.u32()),
    durationMs: t.option(t.u32()), notes: t.array(t.string()), costUsd: t.f64(), nQueries: t.u32(),
  },
  (ctx, a) => {
    requireWriter(ctx);
    const r = mustRun(ctx, a.runId);
    const q = ctx.db.query.queryKey.find(a.queryKey);
    if (!q || q.runId !== a.runId) throw new SenderError(`unknown query ${a.queryKey} in run ${a.runId}`);
    if (q.status === 'done') return;
    ctx.db.query.queryKey.update({
      ...q, status: 'done', resultSetId: a.resultSetId, totalRows: a.totalRows, durationMs: a.durationMs,
      notes: a.notes, costUsd: a.costUsd, finishedAt: ctx.timestamp,
    });
    const s = ctx.db.shard.shardId.find(`${a.runId}:${q.shardLabel}`);
    if (s)
      ctx.db.shard.shardId.update({ ...s, costUsd: s.costUsd + a.costUsd, queriesOk: s.queriesOk + a.nQueries, updatedAt: ctx.timestamp });
    ctx.db.run.runId.update({ ...r, costUsd: r.costUsd + a.costUsd, queriesOk: r.queriesOk + a.nQueries, updatedAt: ctx.timestamp });
  }
);

export const ingest_seed = spacetimedb.reducer(
  { runId: t.string(), queryKey: t.string(), meta: PageMeta, rows: t.array(SeedIn) },
  (ctx, { runId, queryKey, meta, rows }) =>
    ingestPage(ctx, runId, queryKey, 'S0', meta, rows, (row, i, ls, q) => ({
      id: `${runId}:${row.lineId}`, ...common(row, i, ls, q, 'S0'),
      shardLabel: q.shardLabel, mpn: row.mpn, qtyPerBoard: row.qtyPerBoard, description: row.description,
      refPriceUsd: row.refPriceUsd, kind: row.kind,
    }))
);

export const ingest_prelim = spacetimedb.reducer(
  { runId: t.string(), queryKey: t.string(), meta: PageMeta, rows: t.array(PrelimIn) },
  (ctx, { runId, queryKey, meta, rows }) =>
    ingestPage(ctx, runId, queryKey, 'S1', meta, rows, (row, i, ls, q) => {
      const { lineId, extraJson, ...rest } = row;
      return { id: `${runId}:${lineId}`, ...common(row, i, ls, q, 'S1'), ...rest };
    })
);

export const ingest_offers = spacetimedb.reducer(
  { runId: t.string(), queryKey: t.string(), stage: t.string(), meta: PageMeta, rows: t.array(OfferIn) },
  (ctx, { runId, queryKey, stage, meta, rows }) => {
    if (stage !== 'S3' && stage !== 'S3B' && stage !== 'S6') throw new SenderError('offers belong to S3, S3B or S6');
    ingestPage(ctx, runId, queryKey, stage, meta, rows, (row, i, ls, q) => {
      const { lineId, extraJson, ...rest } = row;
      return { id: `${q.queryKey}#${i}`, ...common(row, i, ls, q, stage), ...rest };
    });
  }
);

export const ingest_verdicts = spacetimedb.reducer(
  { runId: t.string(), queryKey: t.string(), stage: t.string(), meta: PageMeta, rows: t.array(VerdictIn) },
  (ctx, { runId, queryKey, stage, meta, rows }) => {
    if (stage !== 'S4' && stage !== 'S6V') throw new SenderError('verdicts belong to S4 or S6V');
    ingestPage(ctx, runId, queryKey, stage, meta, rows, (row, i, ls, q) => {
      const { lineId, extraJson, ...rest } = row;
      return { id: `${runId}:${lineId}:${row.role}:${row.candidateMpn}`, ...common(row, i, ls, q, stage), ...rest };
    });
  }
);

export const ingest_alternatives = spacetimedb.reducer(
  { runId: t.string(), queryKey: t.string(), meta: PageMeta, rows: t.array(AltIn) },
  (ctx, { runId, queryKey, meta, rows }) =>
    ingestPage(ctx, runId, queryKey, 'S5', meta, rows, (row, i, ls, q) => {
      const { lineId, extraJson, ...rest } = row;
      return { id: `${q.queryKey}#${i}`, ...common(row, i, ls, q, 'S5'), ...rest };
    })
);

export const ingest_checks = spacetimedb.reducer(
  { runId: t.string(), queryKey: t.string(), meta: PageMeta, rows: t.array(CheckIn) },
  (ctx, { runId, queryKey, meta, rows }) =>
    ingestPage(ctx, runId, queryKey, 'S8', meta, rows, (row, i, ls, q) => {
      const { lineId, extraJson, ...rest } = row;
      return { id: `${runId}:${lineId}:${stableHash(row.url)}`, ...common(row, i, ls, q, 'S8'), ...rest, checkedAt: ctx.timestamp };
    })
);

export const finish_shard = spacetimedb.reducer(
  { runId: t.string(), shardLabel: t.string(), status: t.string(), error: t.option(t.string()) },
  (ctx, a) => {
    requireWriter(ctx);
    if (a.status !== 'done' && a.status !== 'failed') throw new SenderError('status must be done or failed');
    const s = ctx.db.shard.shardId.find(`${a.runId}:${a.shardLabel}`);
    if (!s) throw new SenderError(`unknown shard ${a.shardLabel}`);
    if (mustRun(ctx, a.runId).status === 'cancelled') return; // shards of a cancelled run stay as cancel_run left them
    ctx.db.shard.shardId.update({ ...s, status: a.status, error: a.error, finishedAt: ctx.timestamp, updatedAt: ctx.timestamp });
    maybeFinishRun(ctx, a.runId);
  }
);

// queued -> cancelled; running -> cancelled with its unfinished shards failed; finished runs: no-op.
function cancelRun(ctx: any, runId: string, note: string) {
  const r = mustRun(ctx, runId);
  if (r.status !== 'queued' && r.status !== 'running') return;
  // No worker has touched a queued run: its credits go back.
  if (r.status === 'queued') refundRun(ctx, runId, r.ownerId);
  for (const s of ctx.db.shard.runId.filter(runId))
    if (s.status !== 'done' && s.status !== 'failed')
      ctx.db.shard.shardId.update({ ...s, status: 'failed', error: 'cancelled', finishedAt: ctx.timestamp, updatedAt: ctx.timestamp });
  ctx.db.run.runId.update({
    ...r, status: 'cancelled', note: note || r.note, finishedAt: r.finishedAt ?? ctx.timestamp, updatedAt: ctx.timestamp,
  });
  rebuildDoc(ctx, runId);
}

// Cancel a run: by the customer who queued it, or by the staff. The worker stops a running run at its next poll.
export const cancel_run = spacetimedb.reducer({ runId: t.string() }, (ctx, { runId }) => {
  requireUser(ctx);
  const r = mustRun(ctx, runId);
  if (!isStaff(ctx) && (!r.ownerId || r.ownerId !== callerUserId(ctx))) throw new SenderError(`run ${runId} is not yours`);
  cancelRun(ctx, runId, 'cancelled');
});

// The worker closes runs it gives up on (expired in the queue, left running too long) with a note.
export const close_run = spacetimedb.reducer({ runId: t.string(), note: t.string() }, (ctx, { runId, note }) => {
  requireWriter(ctx);
  cancelRun(ctx, runId, note.slice(0, 200));
});

// The worker asks which lines of a queued run the cache can answer: one `cached_line` row per hit that
// is at most `ttlS` seconds old (0: none). A second call adds nothing to the lines already planned.
export const plan_cache = spacetimedb.reducer({ runId: t.string(), ttlS: t.u32() }, (ctx, { runId, ttlS }) => {
  requireWriter(ctx);
  const r = mustRun(ctx, runId);
  if (r.status !== 'queued') throw new SenderError(`run ${runId} is ${r.status}, not queued`);
  const maxAge = BigInt(ttlS) * 1_000_000n;
  for (const l of ctx.db.runRequestLine.runId.filter(runId)) {
    const id = `${runId}:${l.lineId}`;
    if (ctx.db.cachedLine.id.find(id)) continue;
    const hit = ctx.db.lineCache.key.find(cacheKey(l.kind, l.mpn, Number(l.qtyPerBoard) * Number(r.buildQty), r.destination));
    if (!hit) continue;
    if (ctx.timestamp.microsSinceUnixEpoch - hit.cachedAt.microsSinceUnixEpoch > maxAge) continue;
    if (!ctx.db.bomLine.id.find(`${hit.runId}:${hit.lineId}`)) {
      ctx.db.lineCache.key.delete(hit.key); // the run that held the rows is gone
      continue;
    }
    ctx.db.cachedLine.insert({
      id, runId, lineId: l.lineId, sourceRunId: hit.runId, sourceLineId: hit.lineId, cachedAt: hit.cachedAt, replayed: false,
    });
    refundCachedLine(ctx, runId, l.lineId, r.ownerId); // a cached line costs less (credits.ts)
  }
});

// Copies the rows of a planned line from the run that sourced it into this run, in one transaction, so
// that subscribers see the whole line arrive at once. Row ids are new, `stage` is kept, `query_key` is
// `${runId}/${shard}/C0/b${lineId}/a1` (no `query` row exists for it: nothing was queried or charged).
export const replay_line = spacetimedb.reducer({ runId: t.string(), lineId: t.u32() }, (ctx, { runId, lineId }) => {
  requireWriter(ctx);
  const r = mustRun(ctx, runId);
  const c = ctx.db.cachedLine.id.find(`${runId}:${lineId}`);
  if (!c) throw new SenderError(`line ${lineId} of run ${runId} is not planned from the cache`);
  if (c.replayed || r.status === 'cancelled') return;
  if (r.status !== 'running') throw new SenderError(`run ${runId} is ${r.status}, not running`);
  const req = ctx.db.runRequestLine.id.find(`${runId}:${lineId}`);
  const src = ctx.db.bomLine.id.find(`${c.sourceRunId}:${c.sourceLineId}`);
  if (!req || !src) throw new SenderError(`line ${lineId}: the request line or the cached rows are gone`);
  const sh = [...ctx.db.shard.runId.filter(runId)].find((s: any) => s.lineIds.includes(lineId));
  if (!sh) throw new SenderError(`line ${lineId} is in no shard of run ${runId}`);
  const queryKey = `${runId}/${sh.label}/C0/b${lineId}/a1`;
  const db: any = ctx.db;
  const put = (tbl: any, rec: any) => (tbl.id.find(rec.id) ? tbl.id.update(rec) : tbl.insert(rec));

  put(db.bomLine, {
    ...src, id: `${runId}:${lineId}`, runId, lineId, lsKey: lsIdOf(runId, lineId, 'S0'), queryKey, shardLabel: sh.label,
    mpn: req.mpn, qtyPerBoard: req.qtyPerBoard, description: req.description, refPriceUsd: req.refPriceUsd, kind: req.kind,
  });
  let n = 0; // offers and alternatives are numbered through, their ids only have to be unique
  for (const stage of STAGE_ORDER) {
    const from = db.lineStage.lsId.find(lsIdOf(c.sourceRunId, c.sourceLineId, stage));
    if (!from) continue;
    const lsId = lsIdOf(runId, lineId, stage);
    const ls = { ...from, lsId, runId, lineId, queryKey, seq: 0, updatedAt: ctx.timestamp };
    if (db.lineStage.lsId.find(lsId)) db.lineStage.lsId.update(ls);
    else db.lineStage.insert(ls);
    if (stage === 'S0') continue;
    const name = STAGE_TABLE[stage];
    for (const row of [...db[name].lsKey.filter(from.lsId)]) {
      const id =
        name === 'prelim' ? `${runId}:${lineId}`
        : name === 'verdict' ? `${runId}:${lineId}:${row.role}:${row.candidateMpn}`
        : name === 'offerCheck' ? `${runId}:${lineId}:${stableHash(row.url)}`
        : `${queryKey}#${n++}`;
      put(db[name], { ...row, id, runId, lineId, lsKey: lsId, queryKey });
    }
  }
  ctx.db.cachedLine.id.update({ ...c, replayed: true });
  ctx.db.run.runId.update({ ...r, updatedAt: ctx.timestamp });
});

export const rebuild_doc = spacetimedb.reducer({ runId: t.string() }, (ctx, { runId }) => {
  requireWriter(ctx);
  mustRun(ctx, runId);
  rebuildDoc(ctx, runId);
});

// ---------------------------------------------------------------- alternatives on request (alt_tables.ts)
// The run owner asks for alternatives for lines that have none yet (empty line_ids: every such line).
// A no-op while a request of the run is queued or running, and when no requested line is eligible.
// Asked while the run is still queued or running, the lines are picked when the worker claims it.
export const request_alternatives = spacetimedb.reducer(
  { runId: t.string(), lineIds: t.array(t.u32()) },
  (ctx, { runId, lineIds }) => {
    requireUser(ctx);
    const r = mustRun(ctx, runId);
    const caller = callerUserId(ctx);
    if (!isStaff(ctx) && (!r.ownerId || caller !== r.ownerId))
      throw new SenderError('only the customer who queued the run may ask for its alternatives');
    if (r.status === 'failed' || r.status === 'cancelled') throw new SenderError(`run ${runId} is ${r.status}`);
    const all = [...ctx.db.altRequest.runId.filter(runId)];
    if (all.some((q: any) => ALT_PENDING.includes(q.status))) return; // one pass at a time; a second click does nothing
    const finished = r.status === 'complete' || r.status === 'partial';
    const lines = finished ? altLines(ctx, runId, lineIds) : [...new Set(lineIds)].sort((a, b) => a - b);
    if (finished && lines.length === 0) return; // every requested line has alternatives or was searched
    const n = all.reduce((m: number, q: any) => Math.max(m, q.n), 0) + 1;
    const id = `${runId}:A${n}`;
    if (ALT_PASS_CREDITS > 0 && r.ownerId) bookCredits(ctx, r.ownerId, `alts:${id}`, -ALT_PASS_CREDITS, 'alternatives');
    ctx.db.altRequest.insert({
      id, runId, n, lineIds: lines, status: 'queued', ownerId: isStaff(ctx) ? '' : caller, workerId: '',
      credits: r.ownerId ? ALT_PASS_CREDITS : 0, error: '', createdAt: ctx.timestamp, updatedAt: ctx.timestamp,
      finishedAt: undefined,
    });
    if (finished) rebuildDoc(ctx, runId);
  }
);

// The worker takes a queued request of a finished run and fixes its lines. A request with no line left
// is finished as done at once. Fails unless the request is queued and its run complete or partial.
export const claim_alternatives = spacetimedb.reducer({ id: t.string(), workerId: t.string() }, (ctx, { id, workerId }) => {
  requireWriter(ctx);
  const q = ctx.db.altRequest.id.find(id);
  if (!q) throw new SenderError(`unknown alternatives request ${id}`);
  if (q.status !== 'queued') throw new SenderError(`alternatives request ${id} is ${q.status}, not queued`);
  const r = mustRun(ctx, q.runId);
  if (r.status !== 'complete' && r.status !== 'partial') throw new SenderError(`run ${q.runId} is ${r.status}, not finished`);
  const lineIds = altLines(ctx, q.runId, q.lineIds);
  const done = lineIds.length === 0;
  ctx.db.altRequest.id.update({
    ...q, lineIds: done ? q.lineIds : lineIds, status: done ? 'done' : 'running', workerId, updatedAt: ctx.timestamp,
    finishedAt: done ? ctx.timestamp : undefined, error: done ? 'no line left to search' : '',
  });
  rebuildDoc(ctx, q.runId);
});

// The worker ends a running request (status done or failed); the run document is rebuilt.
export const finish_alternatives = spacetimedb.reducer(
  { id: t.string(), status: t.string(), error: t.string() },
  (ctx, { id, status, error }) => {
    requireWriter(ctx);
    if (status !== 'done' && status !== 'failed') throw new SenderError('status must be done or failed');
    const q = ctx.db.altRequest.id.find(id);
    if (!q) throw new SenderError(`unknown alternatives request ${id}`);
    if (q.status === 'done' || q.status === 'failed') return;
    ctx.db.altRequest.id.update({ ...q, status, error: clip(error, 1000), updatedAt: ctx.timestamp, finishedAt: ctx.timestamp });
    if (ctx.db.run.runId.find(q.runId)) rebuildDoc(ctx, q.runId);
  }
);

export const delete_run = spacetimedb.reducer({ runId: t.string() }, (ctx, { runId }) => {
  requireWriter(ctx);
  deleteRun(ctx, runId);
});

// Removes a run with every row that belongs to it (also used when a customer deletes their account).
function deleteRun(ctx: any, runId: string) {
  const db: any = ctx.db;
  for (const name of ['runRequestLine', 'shard', 'query', 'lineStage', 'bomLine', 'prelim', 'offer', 'offerCheck', 'verdict', 'alternative', 'altRequest']) {
    const pk = name === 'shard' ? 'shardId' : name === 'query' ? 'queryKey' : name === 'lineStage' ? 'lsId' : 'id';
    const keys = [...db[name].runId.filter(runId)].map((row: any) => row[pk]);
    for (const k of keys) db[name][pk].delete(k);
  }
  for (const k of [...db.cachedLine.runId.filter(runId)].map((row: any) => row.id)) db.cachedLine.id.delete(k);
  for (const k of [...db.lineCache.runId.filter(runId)].map((row: any) => row.key)) db.lineCache.key.delete(k);
  ctx.db.runDoc.runId.delete(runId);
  ctx.db.run.runId.delete(runId);
  revokeAll(ctx, runId);
}

// ---------------------------------------------------------------- HTTP (beta) for non-browser consumers
function runParam(req: any): string | null {
  const m = /[?&]run=([^&]+)/.exec(req.url || req.uri || '');
  return m ? decodeURIComponent(m[1]) : null;
}
const json = (body: string, status = 200) =>
  new SyncResponse(body, { status, headers: { 'content-type': 'application/json' } });

export const getDoc = spacetimedb.httpHandler((ctx, req) => {
  const id = runParam(req);
  if (!id) return json('{"error":"run parameter missing"}', 400);
  const d = ctx.withTx((tx) => tx.db.runDoc.runId.find(id));
  return d ? json(d.json) : json('{"error":"no document for run"}', 404);
});

export const getDocLive = spacetimedb.httpHandler((ctx, req) => {
  const id = runParam(req);
  if (!id) return json('{"error":"run parameter missing"}', 400);
  const body = ctx.withTx((tx) => {
    const rows = collectRun(tx.db, id);
    return rows ? JSON.stringify(assembleRunDoc(rows)) : null;
  });
  return body ? json(body) : json('{"error":"unknown run"}', 404);
});

// ---------------------------------------------------------------- dashboard (tables in ops_tables.ts)
const MAX_INPUT_JSON = 60_000; // characters of caller input per analysis
const MAX_QUEUED_ANALYSES = 20; // any signed-in user may queue: bound what the worker can be made to spend
const MAX_FINDINGS = 60;
const iso = (v: any): string | null => (v === undefined || v === null ? null : typeof v.toISOString === 'function' ? v.toISOString() : String(v));

// The rules of the admin System page, set by the web server for an admin (web_routes.ts) or by the
// staff directly; values are clamped to the ranges of the page.
function saveSettings(ctx: any, a: { marginPct: number; onTimeTarget: number; minLines: number; autoRescueDays: number }) {
    for (const v of [a.marginPct, a.onTimeTarget, a.minLines, a.autoRescueDays]) if (!Number.isFinite(v)) throw new SenderError('settings must be numbers');
    const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
    const row = {
      id: 0,
      marginPct: clamp(a.marginPct, 0, 50),
      onTimeTarget: clamp(a.onTimeTarget, 50, 100),
      minLines: Math.round(clamp(a.minLines, 1, 100)),
      autoRescueDays: Math.round(clamp(a.autoRescueDays, 1, 14)),
      updatedAt: ctx.timestamp,
    };
    if (ctx.db.opsSettings.id.find(0)) ctx.db.opsSettings.id.update(row);
    else ctx.db.opsSettings.insert(row);
}

export const set_settings = spacetimedb.reducer(
  { marginPct: t.f64(), onTimeTarget: t.f64(), minLines: t.u32(), autoRescueDays: t.u32() },
  (ctx, a) => {
    requireStaff(ctx);
    saveSettings(ctx, a);
  }
);

// Record that late order lines are reordered by express. Keys are `<orderId>:<lineIndex>`; a key
// that is already rescued is left as it is.
function rescueLines(ctx: any, keys: string[]) {
  if (keys.length === 0 || keys.length > 200) throw new SenderError('keys must hold 1..200 entries');
  const parsed = keys.map((key) => {
    const m = /^(.{1,120}):(\d{1,6})$/.exec(key);
    if (!m) throw new SenderError(`bad key ${clip(key, 40)}: expected <orderId>:<lineIndex>`);
    return { key, orderId: m[1], lineIndex: Number(m[2]) };
  });
  for (const r of parsed) if (!ctx.db.rescue.key.find(r.key)) ctx.db.rescue.insert({ ...r, createdAt: ctx.timestamp });
}

export const rescue_lines = spacetimedb.reducer({ keys: t.array(t.string()) }, (ctx, { keys }) => {
  requireStaff(ctx);
  rescueLines(ctx, keys);
});

export const unrescue_line = spacetimedb.reducer({ key: t.string() }, (ctx, { key }) => {
  requireStaff(ctx);
  ctx.db.rescue.key.delete(key);
});

// Ask the risk worker for an analysis: callable by any user. `id` is chosen by the caller and
// identifies the result rows; asking again with an existing id does nothing.
//   scope run:        subject = run id, inputJson = ''
//   scope orders:     subject = '', inputJson = {"today": ISO date, "lines": [...]}        (see CONTRACT.md)
//   scope suppliers:  subject = '', inputJson = {"settings": {...}, "suppliers": [...]}
export const request_risk_analysis = spacetimedb.reducer(
  { id: t.string(), scope: t.string(), subject: t.string(), inputJson: t.string() },
  (ctx, { id, scope, subject, inputJson }) => {
    requireUser(ctx);
    if (!/^[\w.:-]{1,160}$/.test(id)) throw new SenderError('id must be 1..160 characters of letters, digits, _ . : -');
    if (!RISK_SCOPES.includes(scope)) throw new SenderError(`scope must be one of ${RISK_SCOPES.join(', ')}`);
    if (ctx.db.riskAnalysis.id.find(id)) return;
    if (scope === 'run') {
      mustRun(ctx, subject);
      if (inputJson !== '') throw new SenderError('scope run takes no input_json: the worker reads the run');
    } else {
      if (subject !== '') throw new SenderError(`scope ${scope} takes an empty subject`);
      if (inputJson.length > MAX_INPUT_JSON) throw new SenderError(`input_json is longer than ${MAX_INPUT_JSON} characters`);
      let parsed: unknown;
      try {
        parsed = JSON.parse(inputJson);
      } catch {
        throw new SenderError('input_json is not JSON');
      }
      const list = (parsed as any)?.[scope === 'orders' ? 'lines' : 'suppliers'];
      if (!Array.isArray(list) || list.length === 0)
        throw new SenderError(`input_json needs a non-empty "${scope === 'orders' ? 'lines' : 'suppliers'}" array`);
    }
    let waiting = 0;
    for (const a of ctx.db.riskAnalysis.iter()) if (a.status === 'queued' || a.status === 'running') waiting++;
    if (waiting >= MAX_QUEUED_ANALYSES) throw new SenderError('too many analyses are waiting, try again later');
    ctx.db.riskAnalysis.insert({
      id, scope, subject, status: 'queued', inputJson, requestedAt: ctx.timestamp, startedAt: undefined, finishedAt: undefined,
      model: '', summary: '', error: '', nFindings: 0, inputTokens: 0, outputTokens: 0,
    });
  }
);

function mustAnalysis(ctx: any, id: string) {
  const a = ctx.db.riskAnalysis.id.find(id);
  if (!a) throw new SenderError(`unknown analysis ${id}`);
  return a;
}

// Worker: take a queued analysis. Fails unless it is queued, so two workers cannot both take it.
// A running analysis can be claimed again once it is older than ten minutes (the worker died).
export const claim_analysis = spacetimedb.reducer({ id: t.string(), model: t.string() }, (ctx, { id, model }) => {
  requireWriter(ctx);
  const a = mustAnalysis(ctx, id);
  const stale =
    a.status === 'running' && a.startedAt &&
    ctx.timestamp.microsSinceUnixEpoch - a.startedAt.microsSinceUnixEpoch > 600_000_000n;
  if (a.status !== 'queued' && !stale) throw new SenderError(`analysis ${id} is ${a.status}, not queued`);
  ctx.db.riskAnalysis.id.update({ ...a, status: 'running', model, startedAt: ctx.timestamp, error: '' });
});

const FindingIn = t.object('FindingIn', {
  ref: t.string(),
  title: t.string(),
  category: t.string(),
  severity: t.string(),
  score: t.u32(),
  headline: t.string(),
  detail: t.string(),
  action: t.string(),
  needsAttention: t.bool(),
  evidence: t.array(t.string()),
});

// Worker: store the findings of a running analysis and finish it. The findings of older analyses
// of the same scope and subject are removed; findings the team dismissed stay dismissed when the
// new analysis reports the same ref and category again.
export const ingest_findings = spacetimedb.reducer(
  { id: t.string(), summary: t.string(), findings: t.array(FindingIn), inputTokens: t.u32(), outputTokens: t.u32() },
  (ctx, { id, summary, findings, inputTokens, outputTokens }) => {
    requireWriter(ctx);
    const a = mustAnalysis(ctx, id);
    if (a.status !== 'running') throw new SenderError(`analysis ${id} is ${a.status}, not running`);
    if (findings.length > MAX_FINDINGS) throw new SenderError(`more than ${MAX_FINDINGS} findings`);
    for (const f of findings) {
      if (!RISK_SEVERITIES.includes(f.severity)) throw new SenderError(`severity ${clip(f.severity, 20)} is not one of ${RISK_SEVERITIES.join(', ')}`);
      if (!RISK_CATEGORIES.includes(f.category)) throw new SenderError(`unknown category ${clip(f.category, 40)}`);
      if (f.score > 100) throw new SenderError('score must be 0..100');
    }
    const dismissed = new Set<string>();
    const old = [...ctx.db.riskFinding.scope.filter(a.scope)].filter((f: any) => f.subject === a.subject);
    for (const f of old) {
      if (f.status === 'dismissed') dismissed.add(`${f.ref}|${f.category}`);
      ctx.db.riskFinding.id.delete(f.id);
    }
    const sorted = [...findings].sort((x, y) => y.score - x.score);
    let rank = 0;
    sorted.forEach((f, n) => {
      ctx.db.riskFinding.insert({
        id: `${id}:${n}`, analysisId: id, scope: a.scope, subject: a.subject,
        ref: clip(f.ref, 200), title: clip(f.title, 120), category: f.category, severity: f.severity, score: f.score,
        headline: clip(f.headline, 160), detail: clip(f.detail, 1200), action: clip(f.action, 400),
        needsAttention: f.needsAttention, rank: f.needsAttention ? ++rank : 0,
        evidence: f.evidence.slice(0, 8).map((e) => clip(e, 400)),
        status: dismissed.has(`${f.ref}|${f.category}`) ? 'dismissed' : 'open', createdAt: ctx.timestamp,
      });
    });
    ctx.db.riskAnalysis.id.update({
      ...a, status: 'done', finishedAt: ctx.timestamp, summary: clip(summary, 600), error: '',
      nFindings: findings.length, inputTokens, outputTokens, inputJson: '',
    });
  }
);

export const fail_analysis = spacetimedb.reducer({ id: t.string(), error: t.string() }, (ctx, { id, error }) => {
  requireWriter(ctx);
  const a = mustAnalysis(ctx, id);
  if (a.status === 'done') return;
  ctx.db.riskAnalysis.id.update({ ...a, status: 'failed', finishedAt: ctx.timestamp, error: clip(error, 400), inputJson: '' });
});

// Take a finding out of the "Needs attention" queue, or put it back.
export const set_finding_status = spacetimedb.reducer({ id: t.string(), status: t.string() }, (ctx, { id, status }) => {
  requireUser(ctx);
  if (status !== 'open' && status !== 'dismissed') throw new SenderError('status must be open or dismissed');
  const f = ctx.db.riskFinding.id.find(id);
  if (!f) throw new SenderError(`unknown finding ${clip(id, 60)}`);
  ctx.db.riskFinding.id.update({ ...f, status });
});

// Worker: report the state of an integration for the System page.
export const report_status = spacetimedb.reducer(
  { name: t.string(), state: t.string(), detail: t.string() },
  (ctx, { name, state, detail }) => {
    requireWriter(ctx);
    if (!/^[a-z0-9_]{1,40}$/.test(name)) throw new SenderError('name must be 1..40 characters of a-z, 0-9, _');
    if (!['on', 'off', 'error'].includes(state)) throw new SenderError('state must be on, off or error');
    const row = { name, state, detail: clip(detail, 300), checkedAt: ctx.timestamp };
    if (ctx.db.integrationStatus.name.find(name)) ctx.db.integrationStatus.name.update(row);
    else ctx.db.integrationStatus.insert(row);
  }
);

// ---------------------------------------------------------------- part chat (chat_tables.ts)
// The web server queues turns over `POST /route/web/part-chat`; the chat worker reads the queued
// ones from the view `part_chat_queue` and answers them with these three reducers.
function mustTurn(ctx: any, id: string) {
  const r = ctx.db.partChatTurn.id.find(id);
  if (!r) throw new SenderError(`unknown part chat turn ${clip(id, 60)}`);
  return r;
}

// Worker: take a queued turn. Fails unless it is queued, so two workers cannot both take it; a
// running turn older than CHAT_STALE_MS (the worker died) can be taken again.
export const claim_part_chat = spacetimedb.reducer({ id: t.string(), model: t.string() }, (ctx, { id, model }) => {
  requireWriter(ctx);
  const r = mustTurn(ctx, id);
  const stale = r.status === 'running' && Number(ctx.timestamp.toMillis()) - Number(r.updatedAt.toMillis()) > CHAT_STALE_MS;
  if (r.status !== 'queued' && !stale) throw new SenderError(`part chat turn ${id} is ${r.status}, not queued`);
  ctx.db.partChatTurn.id.update({ ...r, status: 'running', model: clip(model, 120), error: '', updatedAt: ctx.timestamp });
});

// Worker: the model's answer, one JSON object. Fails unless the turn is running.
export const finish_part_chat = spacetimedb.reducer({ id: t.string(), answerJson: t.string() }, (ctx, { id, answerJson }) => {
  requireWriter(ctx);
  const r = mustTurn(ctx, id);
  if (r.status !== 'running') throw new SenderError(`part chat turn ${id} is ${r.status}, not running`);
  if (answerJson.length > CHAT_MAX_ANSWER_CHARS) throw new SenderError(`answer_json is longer than ${CHAT_MAX_ANSWER_CHARS} characters`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(answerJson);
  } catch {
    throw new SenderError('answer_json is not JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new SenderError('answer_json is not a JSON object');
  ctx.db.partChatTurn.id.update({ ...r, status: 'done', answerJson, error: '', requestJson: '', updatedAt: ctx.timestamp });
});

// Worker: the turn could not be answered. `error` is shown to the customer.
export const fail_part_chat = spacetimedb.reducer({ id: t.string(), error: t.string() }, (ctx, { id, error }) => {
  requireWriter(ctx);
  const r = mustTurn(ctx, id);
  if (r.status === 'done' || r.status === 'failed') return;
  ctx.db.partChatTurn.id.update({ ...r, status: 'failed', error: clip(error, 400), requestJson: '', updatedAt: ctx.timestamp });
});

// Queued part chat turns, for the worker identity only (every other identity sees no rows). The
// worker reads it like a table: `SELECT * FROM part_chat_queue` over /sql.
export const part_chat_queue = spacetimedb.view(
  { name: 'part_chat_queue', public: true },
  t.array(partChatTurn.rowType),
  (ctx) => (isWriter(ctx) ? [...ctx.db.partChatTurn.status.filter('queued')] : [])
);

// Everything the dashboard needs in one document, for consumers that poll instead of subscribing.
// Optional `?run=<id>` limits the run findings to that run.
function opsJson(db: any, runId: string | null): string {
    const s = db.opsSettings.id.find(0);
    const analyses = [...db.riskAnalysis.iter()]
      .sort((x: any, y: any) => (x.requestedAt.microsSinceUnixEpoch < y.requestedAt.microsSinceUnixEpoch ? 1 : -1))
      .slice(0, 50)
      .map((a: any) => ({
        id: a.id, scope: a.scope, subject: a.subject, status: a.status, model: a.model, summary: a.summary, error: a.error,
        n_findings: a.nFindings, input_tokens: a.inputTokens, output_tokens: a.outputTokens,
        requested_at: iso(a.requestedAt), started_at: iso(a.startedAt), finished_at: iso(a.finishedAt),
      }));
    const findings = [...db.riskFinding.iter()]
      .filter((f: any) => !runId || f.scope !== 'run' || f.subject === runId)
      .sort((x: any, y: any) => y.score - x.score)
      .map((f: any) => ({
        id: f.id, analysis_id: f.analysisId, scope: f.scope, subject: f.subject, ref: f.ref, title: f.title,
        category: f.category, severity: f.severity, score: f.score, headline: f.headline, detail: f.detail, action: f.action,
        needs_attention: f.needsAttention, rank: f.rank, evidence: f.evidence, status: f.status, created_at: iso(f.createdAt),
      }));
    return JSON.stringify({
      settings: {
        margin_pct: s?.marginPct ?? DEFAULT_SETTINGS.marginPct,
        on_time_target: s?.onTimeTarget ?? DEFAULT_SETTINGS.onTimeTarget,
        min_lines: s?.minLines ?? DEFAULT_SETTINGS.minLines,
        auto_rescue_days: s?.autoRescueDays ?? DEFAULT_SETTINGS.autoRescueDays,
        updated_at: iso(s?.updatedAt),
      },
      rescues: [...db.rescue.iter()].map((r: any) => ({ key: r.key, order_id: r.orderId, line_index: r.lineIndex, created_at: iso(r.createdAt) })),
      needs_attention: findings.filter((f: any) => f.needs_attention && f.status === 'open'),
      findings,
      analyses,
      integrations: [...db.integrationStatus.iter()].map((i: any) => ({ name: i.name, state: i.state, detail: i.detail, checked_at: iso(i.checkedAt) })),
    });
}

export const getOps = spacetimedb.httpHandler((ctx, req) => {
  const runId = runParam(req);
  return json(ctx.withTx((tx) => opsJson(tx.db, runId)));
});

// ---------------------------------------------------------------- orders (tables in order_tables.ts)
// Customers create and pay orders through the web app, which calls the web routes (web_routes.ts,
// orders.ts) with the shared secret: prices come from the run on the server, never from the browser.
// The reducers below are for the worker and server-side callers only (SERVICE_IDENTITIES).
const MAX_ORDER_LINES = 2000;
const MAX_LINES_JSON = 1_000_000; // characters

function parseJsonArray(text: string, what: string): any[] {
  if (text.length > MAX_LINES_JSON) throw new SenderError(`${what} is longer than ${MAX_LINES_JSON} characters`);
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    throw new SenderError(`${what} is not JSON`);
  }
  if (!Array.isArray(v)) throw new SenderError(`${what} must be a JSON array`);
  if (v.length > MAX_ORDER_LINES) throw new SenderError(`${what} holds more than ${MAX_ORDER_LINES} lines`);
  return v;
}

// A string field of a JSON line: required ones must be non-empty; too long is an error.
function strField(o: any, name: string, max: number, required: boolean, at: string): string {
  const v = o?.[name];
  if (v === undefined || v === null || v === '') {
    if (required) throw new SenderError(`${at}: ${name} is required`);
    return '';
  }
  if (typeof v !== 'string') throw new SenderError(`${at}: ${name} must be a string`);
  if (v.length > max) throw new SenderError(`${at}: ${name} is longer than ${max} characters`);
  return v;
}

function numField(o: any, name: string, lo: number, hi: number, integer: boolean, at: string): number {
  const v = o?.[name];
  if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi || (integer && !Number.isInteger(v)))
    throw new SenderError(`${at}: ${name} must be ${integer ? 'an integer' : 'a number'} in ${lo}..${hi}`);
  return v;
}

function mustOrder(ctx: any, id: string) {
  const o = ctx.db.purchaseOrder.id.find(id);
  if (!o) throw new SenderError(`unknown order ${clip(id, 80)}`);
  return o;
}

const asSender = <T,>(f: () => T): T => {
  try {
    return f();
  } catch (e) {
    throw new SenderError(orderError(e));
  }
};

// Record a new order (staff only). An id that exists already is refused.
// lines_json: [{part, mpn?, qty, supplier, supplier_pn?, unit_price_eur, lead_days, source_url?}];
// the array index is the line index.
export const place_order = spacetimedb.reducer(
  { id: t.string(), runId: t.string(), board: t.string(), mode: t.string(), totalCents: t.u64(), linesJson: t.string() },
  (ctx, { id, runId, board, mode, totalCents, linesJson }) => {
    requireStaff(ctx);
    if (!ORDER_ID_RE.test(id)) throw new SenderError('id must be 1..80 characters of letters, digits, _ . : -');
    if (ctx.db.purchaseOrder.id.find(id)) throw new SenderError(`order ${clip(id, 80)} exists already: choose a new id`);
    if (runId.length > 128) throw new SenderError('run_id is longer than 128 characters');
    if (!ORDER_MODES.includes(mode)) throw new SenderError(`mode must be one of ${ORDER_MODES.join(', ')}`);
    if (totalCents > MAX_CENTS) throw new SenderError('total_cents is out of range');
    const raw = parseJsonArray(linesJson, 'lines_json');
    if (raw.length === 0) throw new SenderError('lines_json must hold at least one line');
    const lines = raw.map((l, i) => {
      const at = `line ${i}`;
      if (typeof l !== 'object' || l === null || Array.isArray(l)) throw new SenderError(`${at} is not an object`);
      return {
        key: `${id}:${i}`, orderId: id, lineIndex: i,
        part: strField(l, 'part', 200, true, at),
        mpn: strField(l, 'mpn', 120, false, at),
        qty: numField(l, 'qty', 1, 10_000_000, true, at),
        supplier: strField(l, 'supplier', 120, true, at),
        supplierPn: strField(l, 'supplier_pn', 120, false, at),
        unitPriceEur: numField(l, 'unit_price_eur', 0, 1_000_000, false, at),
        leadDays: numField(l, 'lead_days', 0, 3650, true, at),
        sourceUrl: strField(l, 'source_url', 2000, false, at),
        status: 'pending', supplierOrderId: '', detail: '', category: '', origin: '',
        needQty: l.need_qty === undefined ? 0 : numField(l, 'need_qty', 0, 10_000_000, true, at),
      };
    });
    const owner = runId ? ctx.db.run.runId.find(runId)?.ownerId ?? '' : '';
    ctx.db.purchaseOrder.insert({
      id, runId, board: clip(board, 200), mode, status: 'placed', totalCents, currency: 'EUR', checkoutId: '', detail: '',
      placedAt: ctx.timestamp, updatedAt: ctx.timestamp, cartKey: undefined, cartTotalCents: undefined, extraCents: 0n,
      ownerId: owner, destination: '', source: '', checkoutUrl: '', chargedCents: 0n, paidCents: 0n, promoCode: '',
      discountPct: 0, supplierOrderId: '', paymentId: '',
    });
    for (const l of lines) ctx.db.purchaseOrderLine.insert(l);
    grant(ctx, id);
    addEvent(ctx, id, 'placed', `${lines.length} lines`, isWriter(ctx) ? 'worker' : 'system');
  }
);

// Move an order forward: placed < priced < paid < ordering < ordered (skipping ahead is allowed),
// or from any status that is not final to failed or cancelled. Repeating the current status does
// nothing; any other move fails. Empty checkout_id / detail keep the stored value.
export const set_order_status = spacetimedb.reducer(
  { id: t.string(), status: t.string(), checkoutId: t.string(), detail: t.string() },
  (ctx, { id, status, checkoutId, detail }) => {
    requireStaff(ctx);
    if (checkoutId.length > 200) throw new SenderError('checkout_id is longer than 200 characters');
    asSender(() => setStatus(ctx, id, { status, checkoutId, detail, actor: isWriter(ctx) ? 'worker' : 'system' }));
  }
);

// Set the status of order lines by key (`<orderId>:<lineIndex>`). Unknown keys are ignored.
// Empty supplier_order_id / detail keep the stored value.
export const set_order_lines_status = spacetimedb.reducer(
  { keys: t.array(t.string()), status: t.string(), supplierOrderId: t.string(), detail: t.string() },
  (ctx, { keys, status, supplierOrderId, detail }) => {
    requireStaff(ctx);
    if (!LINE_STATUSES.includes(status)) throw new SenderError(`status must be one of ${LINE_STATUSES.join(', ')}`);
    if (keys.length === 0 || keys.length > MAX_ORDER_LINES) throw new SenderError(`keys must hold 1..${MAX_ORDER_LINES} entries`);
    if (supplierOrderId.length > 200) throw new SenderError('supplier_order_id is longer than 200 characters');
    const touched = new Set<string>();
    for (const key of keys) {
      const l = ctx.db.purchaseOrderLine.key.find(key);
      if (!l) continue;
      ctx.db.purchaseOrderLine.key.update({
        ...l, status, supplierOrderId: supplierOrderId || l.supplierOrderId, detail: detail ? clip(detail, 1000) : l.detail,
      });
      touched.add(l.orderId);
    }
    for (const oid of touched) {
      const o = ctx.db.purchaseOrder.id.find(oid);
      if (o) ctx.db.purchaseOrder.id.update({ ...o, updatedAt: ctx.timestamp });
    }
  }
);

// Worker: the order was priced in a supplier cart. Stores the cart, updates the given lines and
// moves the order from placed to priced; on a priced order it only updates.
// lines_json: [{key, supplier_pn, unit_price_eur, status}] with status pending or skipped. Keys of
// other orders are an error, unknown keys of this order are ignored.
export const set_order_priced = spacetimedb.reducer(
  { id: t.string(), cartKey: t.option(t.string()), cartTotalCents: t.option(t.u64()), extraCents: t.u64(), linesJson: t.string() },
  (ctx, { id, cartKey, cartTotalCents, extraCents, linesJson }) => {
    requireWriter(ctx);
    const o = mustOrder(ctx, id);
    if (o.status !== 'placed' && o.status !== 'priced') throw new SenderError(`order ${clip(id, 80)} is ${o.status}, not placed or priced`);
    if (cartKey !== undefined && cartKey.length > 200) throw new SenderError('cart_key is longer than 200 characters');
    if ((cartTotalCents ?? 0n) > MAX_CENTS || extraCents > MAX_CENTS) throw new SenderError('cents are out of range');
    const updates = parseJsonArray(linesJson, 'lines_json').map((l, i) => {
      const at = `line ${i}`;
      const key = strField(l, 'key', 200, true, at);
      if (!key.startsWith(`${id}:`)) throw new SenderError(`${at}: key ${clip(key, 80)} is not a line of order ${clip(id, 80)}`);
      const status = strField(l, 'status', 20, true, at);
      if (status !== 'pending' && status !== 'skipped') throw new SenderError(`${at}: status must be pending or skipped`);
      return {
        key, status,
        supplierPn: strField(l, 'supplier_pn', 120, false, at),
        unitPriceEur: numField(l, 'unit_price_eur', 0, 1_000_000, false, at),
      };
    });
    for (const u of updates) {
      const l = ctx.db.purchaseOrderLine.key.find(u.key);
      if (!l) continue;
      ctx.db.purchaseOrderLine.key.update({ ...l, status: u.status, supplierPn: u.supplierPn || l.supplierPn, unitPriceEur: u.unitPriceEur });
    }
    ctx.db.purchaseOrder.id.update({ ...o, status: 'priced', cartKey, cartTotalCents, extraCents, updatedAt: ctx.timestamp });
    addEvent(ctx, id, 'priced', 'priced in a supplier cart', 'worker');
  }
);

// Worker: a Creem event was processed. A second call does nothing.
export const mark_creem_event_handled = spacetimedb.reducer({ id: t.string() }, (ctx, { id }) => {
  requireWriter(ctx);
  const e = ctx.db.creemEvent.id.find(id);
  if (!e) throw new SenderError(`unknown creem event ${clip(id, 80)}`);
  if (!e.handled) ctx.db.creemEvent.id.update({ ...e, handled: true });
});

// Unhandled Creem events, for the worker identity only (every other identity sees no rows). The
// worker reads it like a table: `SELECT * FROM creem_event_queue` over /sql, or a subscription.
export const creem_event_queue = spacetimedb.view(
  { name: 'creem_event_queue', public: true },
  t.array(creemEvent.rowType),
  (ctx) => (isWriter(ctx) ? [...ctx.db.creemEvent.iter()].filter((e) => !e.handled) : [])
);

// Creem webhook endpoint: stores the delivery as it came and answers 200. The signature is NOT
// checked here (the secret is only on the worker), so the worker must verify `signature` against
// `body` before acting on an event. A repeated event id is acknowledged and not stored again.
const MAX_WEBHOOK_BODY = 65_536; // bytes
export const creemWebhook = spacetimedb.httpHandler((ctx, req) => {
  const bytes = req.bytes();
  if (bytes.length > MAX_WEBHOOK_BODY) return json(`{"error":"body larger than ${MAX_WEBHOOK_BODY} bytes"}`, 413);
  const body = req.text();
  let id: unknown;
  try {
    id = JSON.parse(body)?.id;
  } catch {
    return json('{"error":"body is not JSON"}', 400);
  }
  if (typeof id !== 'string' || id.length === 0 || id.length > 200) return json('{"error":"body has no string id"}', 400);
  const signature = clip(req.headers.get('creem-signature') ?? '', 512);
  const stored = ctx.withTx((tx) => {
    if (tx.db.creemEvent.id.find(id as string)) return false;
    tx.db.creemEvent.insert({ id: id as string, body, signature, receivedAt: tx.timestamp, handled: false });
    return true;
  });
  return json(JSON.stringify({ ok: true, duplicate: !stored }));
});

// All orders with their lines, newest first (at most 200), or one with `?id=<orderId>`. Docker network only.
export const getOrders = spacetimedb.httpHandler((ctx, req) => {
  const m = /[?&]id=([^&]+)/.exec(req.url || req.uri || '');
  const only = m ? decodeURIComponent(m[1]) : null;
  const body = ctx.withTx((tx) => {
    const db: any = tx.db;
    const picked = only ? [db.purchaseOrder.id.find(only)].filter(Boolean) : [...db.purchaseOrder.iter()];
    const orders = picked
      .sort((x: any, y: any) => (x.placedAt.microsSinceUnixEpoch < y.placedAt.microsSinceUnixEpoch ? 1 : -1))
      .slice(0, 200)
      .map((o: any) => orderJson(tx, o, false));
    return JSON.stringify({ orders });
  });
  return json(body);
});

// ---------------------------------------------------------------- ordering MCP for agents (agent.ts)
const loadDoc = (db: any, runId: string) => {
  const rows = collectRun(db, runId);
  return rows ? assembleRunDoc(rows) : null;
};
const agent = makeAgentHandlers({ queueRun, loadDoc });
export const mcp = spacetimedb.httpHandler(agent.mcp);
export const mcpProtectedResource = spacetimedb.httpHandler(agent.protectedResource);
export const agentKeysCreate = spacetimedb.httpHandler(agent.createKey);
export const agentKeysList = spacetimedb.httpHandler(agent.listKeys);
export const agentKeysRevoke = spacetimedb.httpHandler(agent.revokeKey);
export const agentOrdersList = spacetimedb.httpHandler(agent.listOrders);

// ---------------------------------------------------------------- web app routes (web_routes.ts)
const web = makeWebHandlers({ loadDoc, deleteRun, opsJson, saveSettings, rescueLines });
export const webRuns = spacetimedb.httpHandler(web.runs);
export const webRun = spacetimedb.httpHandler(web.run);
export const webOrders = spacetimedb.httpHandler(web.orders);
export const webOrder = spacetimedb.httpHandler(web.order);
export const webOrderCreate = spacetimedb.httpHandler(web.createOrder);
export const webOrderCheckout = spacetimedb.httpHandler(web.checkout);
export const webOrderStatus = spacetimedb.httpHandler(web.status);
export const webOps = spacetimedb.httpHandler(web.ops);
export const webSettings = spacetimedb.httpHandler(web.settings);
export const webRescue = spacetimedb.httpHandler(web.rescue);
export const webProfile = spacetimedb.httpHandler(web.profile);
export const webExport = spacetimedb.httpHandler(web.exportData);
export const webDeleteAccount = spacetimedb.httpHandler(web.deleteAccount);
export const webCredits = spacetimedb.httpHandler(web.credits);
export const webCreditsGrant = spacetimedb.httpHandler(web.grantCredits);
export const webPartChatAsk = spacetimedb.httpHandler(web.chatAsk);
export const webPartChatTurn = spacetimedb.httpHandler(web.chatTurn);

// Runs waiting or running, without ids or owners: each customer sees how many are ahead of theirs.
export const run_queue = spacetimedb.anonymousView(
  { name: 'run_queue', public: true },
  t.array(t.object('RunQueueRow', { createdAt: t.timestamp(), status: t.string() })),
  (ctx) =>
    [...ctx.db.run.iter()]
      .filter((r: any) => r.status === 'queued' || r.status === 'running')
      .map((r: any) => ({ createdAt: r.createdAt, status: r.status }))
);

export const routes = spacetimedb.httpRouter(
  new Router()
    .get('/doc', getDoc)
    .get('/doc-live', getDocLive)
    .get('/ops', getOps)
    .get('/orders', getOrders)
    .post('/creem-webhook', creemWebhook)
    .post('/mcp', mcp)
    .get('/mcp', mcp)
    .get('/oauth-protected-resource', mcpProtectedResource)
    .post('/agent/keys', agentKeysCreate)
    .get('/agent/keys', agentKeysList)
    .post('/agent/keys/revoke', agentKeysRevoke)
    .get('/agent/orders', agentOrdersList)
    .get('/web/runs', webRuns)
    .get('/web/run', webRun)
    .get('/web/orders', webOrders)
    .get('/web/order', webOrder)
    .post('/web/orders', webOrderCreate)
    .post('/web/order/checkout', webOrderCheckout)
    .post('/web/order/status', webOrderStatus)
    .get('/web/ops', webOps)
    .post('/web/settings', webSettings)
    .post('/web/rescue', webRescue)
    .post('/web/profile', webProfile)
    .get('/web/export', webExport)
    .post('/web/account/delete', webDeleteAccount)
    .get('/web/credits', webCredits)
    .post('/web/credits', webCreditsGrant)
    .post('/web/part-chat', webPartChatAsk)
    .get('/web/part-chat', webPartChatTurn)
);
