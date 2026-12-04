// COPY of sourcer-backend/module/src/assemble.ts, made by sourcer-backend/scripts/generate-bindings.sh.
// Do not edit here: change the original and run the script again.

// Pure function that turns the rows of one run into the run document (schema_version 1.0).
// It is imported by the module (to write run_doc and serve /doc-live) AND by clients
// (browser / Node subscriber) so both produce byte-identical JSON from the same rows.
// No imports from 'spacetimedb' here: rows are plain objects, timestamps are duck-typed.

type Any = any;

const STAGES = ['S0', 'S1', 'S3', 'S3B', 'S4', 'S5', 'S6', 'S6V', 'S8'];
const SELLER_ORDER = ['standard', 'standard_via_aggregator', 'broker', 'marketplace', 'unknown'];
const DROP_IN_ORDER = ['drop_in', 'drop_in_check', 'unverified', 'not_drop_in'];

function ts(v: Any): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v.toISOString === 'function') return v.toISOString();
  return String(v);
}
function n(v: Any): Any {
  if (v === undefined) return null;
  if (typeof v === 'bigint') return Number(v);
  return v;
}
function cmpStr(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}
// numbers ascending, null/undefined last
function cmpNum(a: Any, b: Any) {
  const x = n(a);
  const y = n(b);
  if (x === null && y === null) return 0;
  if (x === null) return 1;
  if (y === null) return -1;
  return x - y;
}
function cmpNullableStr(a: Any, b: Any) {
  const x = n(a);
  const y = n(b);
  if (x === null && y === null) return 0;
  if (x === null) return 1;
  if (y === null) return -1;
  return cmpStr(x, y);
}
function rank(order: string[], v: Any) {
  const i = order.indexOf(v);
  return i < 0 ? order.length : i;
}

export interface RunRows {
  run: Any;
  requestLines?: Any[];
  shards: Any[];
  lines: Any[];
  lineStages: Any[];
  queries?: Any[];
  prelims: Any[];
  offers: Any[];
  checks?: Any[];
  verdicts: Any[];
  alternatives: Any[];
  altRequests?: Any[];
}

function offerOut(o: Any, check: Any) {
  const stock = n(o.stockN) ?? n(o.stock);
  return {
    stage: o.stage,
    seller: n(o.distKey) ?? n(o.distributor),
    seller_class: n(o.sellerClass),
    offered_mpn: n(o.offeredMpn),
    supplier_pn: n(o.supplierPn),
    stock,
    stock_raw: n(o.stockRaw),
    moq: n(o.moq),
    currency: n(o.currency),
    price_breaks: (o.priceBreaks || []).map((b: Any) => ({ qty: n(b.qty), price: n(b.price) })),
    unit_price_at_need: n(o.unitPriceAtNeed),
    order_qty: n(o.orderQty),
    order_multiple: n(o.orderMultiple),
    full_reel_qty: n(o.fullReelQty),
    ext_price: o.orderQty != null && o.unitPriceAtNeed != null ? Math.round(o.orderQty * o.unitPriceAtNeed * 1e4) / 1e4 : null,
    packaging: n(o.packaging),
    date_code: n(o.dateCode),
    condition: n(o.condition),
    warranty_claim: n(o.warrantyClaim),
    delivery: {
      basis: n(o.etaBasis),
      eta_earliest: n(o.etaEarliest),
      eta_latest: n(o.etaLatest),
      ships_from: n(o.shipsFrom),
      outside_eu: n(o.outsideEu),
      dispatch_days: n(o.dispatchDaysUsed) ?? n(o.dispatchDays),
      transit_days: n(o.transitDaysUsed),
      factory_lead_weeks: n(o.factoryLeadWeeks),
      next_incoming_date: n(o.nextIncomingDate),
      next_incoming_qty: n(o.nextIncomingQty),
      shipping_basis: n(o.shippingBasis),
    },
    links: { source_url: n(o.url), buy_url: n(o.buyUrl), search_url: n(o.searchUrl) },
    evidence: { stock: o.stockEvidence || [], price: o.priceEvidence || [] },
    check: check
      ? {
          status: check.checkStatus,
          fresh_stock: n(check.freshStockN),
          fresh_unit_price: n(check.freshUnitPrice),
          checked_at: ts(check.checkedAt),
        }
      : null,
    flags: o.flags || [],
    provenance: { query_key: o.queryKey, result_set_id: o.resultSetId, src: n(o.src) },
  };
}

function verdictOut(v: Any, needQty: number | null) {
  if (!v) return null;
  const hasBest = [v.bestDist, v.bestMpn, v.bestUnitUsd, v.bestExtUsd, v.bestUrl].some((x) => n(x) !== null);
  return {
    verdict: v.verdict,
    need_qty: n(v.needQty) ?? needQty,
    total_standard_stock: n(v.totalStandardStock),
    best: hasBest
      ? {
          seller: n(v.bestDist),
          mpn: n(v.bestMpn),
          unit_price_usd: n(v.bestUnitUsd),
          ext_price_usd: n(v.bestExtUsd),
          url: n(v.bestUrl),
        }
      : null,
    ref_price_usd: n(v.refPrice),
    price_ratio: n(v.priceRatio),
    lead_weeks_min: n(v.leadWeeksMin),
    eta_standard_earliest: n(v.etaStandardEarliest),
    eta_overall_earliest: n(v.etaOverallEarliest),
    max_broker_stock: n(v.maxBrokerStock),
    min_broker_usd: n(v.minBrokerUsd),
    eta_standard_url: n(v.etaStandardUrl),
    eta_overall_url: n(v.etaOverallUrl),
  };
}

function sortOffers(a: Any, b: Any) {
  return (
    rank(SELLER_ORDER, n(a.sellerClass)) - rank(SELLER_ORDER, n(b.sellerClass)) ||
    cmpNullableStr(a.etaEarliest, b.etaEarliest) ||
    cmpNum(a.unitPriceAtNeed, b.unitPriceAtNeed) ||
    cmpStr(a.queryKey, b.queryKey) ||
    Number(a.rowIdx) - Number(b.rowIdx)
  );
}

export function assembleRunDoc(r: RunRows): Any {
  const run = r.run;
  const buildQty = Number(run.buildQty);
  const checks = new Map<string, Any>(); // `${lineId}\n${url}`
  for (const c of [...(r.checks || [])].sort((a, b) => cmpStr(a.id, b.id))) checks.set(`${c.lineId}\n${c.url}`, c);
  const checkOf = (o: Any) => (n(o.url) === null ? null : checks.get(`${o.lineId}\n${o.url}`) ?? null);

  // line base rows: bom_line (seeded) wins over run_request_line (still queued)
  const base = new Map<number, Any>();
  for (const q of r.requestLines || []) base.set(q.lineId, q);
  for (const l of r.lines) base.set(l.lineId, l);

  // alternatives on request (alt_request): the newest request that covers a line. One that is queued
  // before its run finished may hold no line ids yet, and then covers every line that is not generic.
  const altRequests = [...(r.altRequests || [])].sort((a: Any, b: Any) => Number(b.n) - Number(a.n));
  const altSearchOf = (l: Any) =>
    altRequests.find((q: Any) => (q.lineIds || []).includes(l.lineId) ||
      (q.status === 'queued' && !(q.lineIds || []).length && l.kind !== 'generic'))?.status ?? null;

  const lines = [...base.values()].sort((a, b) => a.lineId - b.lineId).map((l: Any) => {
    const needQty = Number(l.qtyPerBoard) * buildQty;
    const progress: Record<string, string> = {};
    for (const s of r.lineStages
      .filter((s: Any) => s.lineId === l.lineId)
      .sort((a: Any, b: Any) => STAGES.indexOf(a.stage) - STAGES.indexOf(b.stage)))
      progress[s.stage] = s.status;
    const p = r.prelims.find((p: Any) => p.lineId === l.lineId);
    const mine = (x: Any) => x.lineId === l.lineId;
    const v = r.verdicts.find((v: Any) => mine(v) && v.stage === 'S4');
    const offers = r.offers.filter((o: Any) => mine(o) && (o.stage === 'S3' || o.stage === 'S3B')).sort(sortOffers);
    const alts = r.alternatives
      .filter(mine)
      .sort(
        (a: Any, b: Any) =>
          rank(DROP_IN_ORDER, a.dropIn) - rank(DROP_IN_ORDER, b.dropIn) ||
          (n(b.nPages) ?? 0) - (n(a.nPages) ?? 0) ||
          cmpStr(a.altMpn, b.altMpn) ||
          cmpStr(a.queryKey, b.queryKey) ||
          Number(a.rowIdx) - Number(b.rowIdx)
      )
      .map((a: Any) => {
        const av = r.verdicts.find((v: Any) => mine(v) && v.stage === 'S6V' && v.candidateMpn === a.altMpn);
        return {
        mpn: a.altMpn,
        manufacturer: n(a.altManufacturer),
        drop_in: a.dropIn,
        tag_basis: n(a.tagBasis),
        diff_class: n(a.diffClass),
        package_match: n(a.pkgMatch),
        package: n(a.altPkg),
        orderable: n(a.orderable),
        differences: n(a.diffs),
        compatibility: n(a.compat),
        n_pages: n(a.nPages),
        n_hosts: n(a.nHosts),
        evidence: a.evidence || [],
        urls: a.urls || [],
        verdict: verdictOut(av, needQty),
        offers: !av ? [] : r.offers
          .filter((o: Any) => mine(o) && o.stage === 'S6' && o.candidateMpn === a.altMpn)
          .sort(sortOffers)
          .map((o: Any) => offerOut(o, checkOf(o))),
        };
      });
    return {
      line_id: l.lineId,
      mpn: l.mpn,
      qty_per_board: l.qtyPerBoard,
      need_qty: needQty,
      kind: l.kind === 'generic' ? 'generic' : 'mpn',
      description: n(l.description),
      ref_price_usd: n(l.refPriceUsd),
      identity: p
        ? {
            orderable_mpn: n(p.orderableMpn),
            manufacturer: n(p.manufacturer),
            package: n(p.pkg),
            function: n(p.func),
            lifecycle: n(p.lifecycle),
            lifecycle_sources: (p.sources || []).map((s: Any) => ({ url: s.url, raw: n(s.raw), quote: n(s.quote) })),
            datasheet_url: n(p.datasheetUrl),
            product_url: n(p.productUrl),
          }
        : null,
      verdict: verdictOut(v, needQty),
      offers: offers.map((o: Any) => offerOut(o, checkOf(o))),
      alternatives: alts,
      alt_search: altSearchOf(l),
      progress,
    };
  });
  return {
    schema_version: '1.0',
    run: {
      run_id: run.runId,
      bom_name: run.bomName,
      status: run.status,
      build_qty: buildQty,
      destination: run.destination,
      created_at: ts(run.createdAt),
      finished_at: ts(run.finishedAt),
      cost_usd: Math.round(run.costUsd * 100) / 100,
      queries_ok: run.queriesOk,
      shards: [...r.shards]
        .sort((a: Any, b: Any) => cmpStr(a.label, b.label))
        .map((s: Any) => ({ label: s.label, key_label: s.keyLabel, status: s.status, line_ids: s.lineIds })),
    },
    lines,
  };
}
