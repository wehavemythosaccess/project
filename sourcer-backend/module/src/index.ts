// sourcer: SpacetimeDB module (database name `sourcer`) that receives the Keenable sourcing pipeline's results
// page by page and exposes them to subscribers. SpacetimeDB 2.17.0, TypeScript module.
import { schema, table, t, SenderError, Router, SyncResponse } from 'spacetimedb/server';
import { assembleRunDoc } from './assemble';
import { parseBomCsv, CsvError } from './csv';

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
    status: t.string(), // queued | running | complete | partial | failed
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
  { run, runRequestLine, shard, query, lineStage, bomLine, prelim, offer, offerCheck, verdict, alternative, runDoc },
  { env: { INGEST_IDENTITIES: t.string() } }
);
export default spacetimedb;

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

function requireWriter(ctx: any) {
  const allowed = String(ctx.env.INGEST_IDENTITIES || '')
    .split(',')
    .map((s: string) => s.trim().toLowerCase().replace(/^0x/, ''))
    .filter((s: string) => s.length > 0);
  const me = ctx.sender.toHexString().toLowerCase().replace(/^0x/, '');
  if (!allowed.includes(me)) throw new SenderError(`identity ${me.slice(0, 12)}.. may not write`);
}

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
  const shards = [...ctx.db.shard.runId.filter(runId)];
  const finished = shards.every((s: any) => s.status === 'done' || s.status === 'failed');
  if (!finished) return;
  const status = shards.every((s: any) => s.status === 'done') ? 'complete' : 'partial';
  ctx.db.run.runId.update({ ...r, status, finishedAt: r.finishedAt ?? ctx.timestamp, updatedAt: ctx.timestamp });
  rebuildDoc(ctx, runId);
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
    });
    insertShards(ctx, runId, shards);
  }
);

function queueRun(
  ctx: any, runId: string, bomName: string,
  lines: Array<{ lineId: number; mpn: string; qtyPerBoard: number; description?: string; refPriceUsd?: number; kind?: string }>,
  buildQty: number, destination: string, source: string, csvRows: number
) {
  if (!runId.trim() || runId.length > 128) throw new SenderError('run_id must be 1..128 characters');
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
    costUsd: 0, queriesOk: 0, docVersion: 0, note: '',
  });
}

// Queue a run: callable by any identity. A worker picks it up with claim_run.
export const request_run = spacetimedb.reducer(
  { runId: t.string(), bomName: t.string(), lines: t.array(BomLineIn), buildQty: t.u32(), destination: t.string() },
  (ctx, { runId, bomName, lines, buildQty, destination }) =>
    queueRun(ctx, runId, bomName, lines, buildQty, destination, 'api', 0)
);

// Queue a run from CSV text uploaded by the frontend: callable by any identity.
export const upload_bom_csv = spacetimedb.reducer(
  { runId: t.string(), bomName: t.string(), csv: t.string(), buildQty: t.u32(), destination: t.string() },
  (ctx, { runId, bomName, csv, buildQty, destination }) => {
    let parsed;
    try {
      parsed = parseBomCsv(csv);
    } catch (e) {
      if (e instanceof CsvError) throw new SenderError(e.message);
      throw e;
    }
    queueRun(ctx, runId, bomName, parsed.lines, buildQty, destination, 'csv', parsed.csvRows);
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
    ctx.db.shard.shardId.update({ ...s, status: a.status, error: a.error, finishedAt: ctx.timestamp, updatedAt: ctx.timestamp });
    maybeFinishRun(ctx, a.runId);
  }
);

export const rebuild_doc = spacetimedb.reducer({ runId: t.string() }, (ctx, { runId }) => {
  requireWriter(ctx);
  mustRun(ctx, runId);
  rebuildDoc(ctx, runId);
});

export const delete_run = spacetimedb.reducer({ runId: t.string() }, (ctx, { runId }) => {
  requireWriter(ctx);
  const db: any = ctx.db;
  for (const name of ['runRequestLine', 'shard', 'query', 'lineStage', 'bomLine', 'prelim', 'offer', 'offerCheck', 'verdict', 'alternative']) {
    const pk = name === 'shard' ? 'shardId' : name === 'query' ? 'queryKey' : name === 'lineStage' ? 'lsId' : 'id';
    const keys = [...db[name].runId.filter(runId)].map((row: any) => row[pk]);
    for (const k of keys) db[name][pk].delete(k);
  }
  ctx.db.runDoc.runId.delete(runId);
  ctx.db.run.runId.delete(runId);
});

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

export const routes = spacetimedb.httpRouter(new Router().get('/doc', getDoc).get('/doc-live', getDocLive));
