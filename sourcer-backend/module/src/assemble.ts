// Pure function that turns the rows of one run into the final "one JSON" document.
// It is imported by the module (to write run_doc and serve /doc-live) AND by clients
// (browser / Node subscriber) so both produce byte-identical JSON from the same rows.
// No imports from 'spacetimedb' here: rows are plain objects, timestamps are duck-typed.

type Any = any;

const STAGES = ['S0', 'S1', 'S3', 'S4', 'S5', 'S6', 'S6V'];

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
function byNum<T>(f: (x: T) => number) {
  return (a: T, b: T) => f(a) - f(b);
}
function cmpStr(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export interface RunRows {
  run: Any;
  shards: Any[];
  lines: Any[];
  lineStages: Any[];
  queries: Any[];
  prelims: Any[];
  offers: Any[];
  verdicts: Any[];
  alternatives: Any[];
}

function offerOut(o: Any) {
  return {
    distributor: n(o.distributor),
    offeredMpn: n(o.offeredMpn),
    stock: n(o.stock),
    stockRaw: n(o.stockRaw),
    moq: n(o.moq),
    currency: n(o.currency),
    priceBreaks: (o.priceBreaks || []).map((b: Any) => ({ qty: n(b.qty), price: n(b.price) })),
    leadTime: n(o.leadTime),
    packaging: n(o.packaging),
    authorised: n(o.authorised),
    url: n(o.url),
    domain: n(o.domain),
    evidence: o.evidence || [],
    extra: o.extraJson ? JSON.parse(o.extraJson) : {},
    source: { stage: o.stage, queryKey: o.queryKey, resultSetId: o.resultSetId, rowIdx: n(o.rowIdx) },
  };
}

function verdictOut(v: Any) {
  if (!v) return null;
  return {
    verdict: v.verdict,
    needQty: n(v.needQty),
    totalAuthStock: n(v.totalAuthStock),
    bestDist: n(v.bestDist),
    bestMpn: n(v.bestMpn),
    bestUnitUsd: n(v.bestUnitUsd),
    bestExtUsd: n(v.bestExtUsd),
    refPrice: n(v.refPrice),
    priceRatio: n(v.priceRatio),
    leadWeeksMin: n(v.leadWeeksMin),
    nOffers: n(v.nOffers),
    extra: v.extraJson ? JSON.parse(v.extraJson) : {},
    source: { stage: v.stage, queryKey: v.queryKey, resultSetId: v.resultSetId },
  };
}

export function assembleRunDoc(r: RunRows): Any {
  const run = r.run;
  const sortOffers = (a: Any, b: Any) => cmpStr(a.queryKey, b.queryKey) || Number(a.rowIdx) - Number(b.rowIdx);
  const lines = [...r.lines].sort(byNum((l: Any) => l.lineId)).map((l: Any) => {
    const stages: Record<string, string> = {};
    for (const s of r.lineStages.filter((s: Any) => s.lineId === l.lineId).sort((a: Any, b: Any) => STAGES.indexOf(a.stage) - STAGES.indexOf(b.stage)))
      stages[s.stage] = s.status;
    const p = r.prelims.find((p: Any) => p.lineId === l.lineId);
    const v = r.verdicts.find((v: Any) => v.lineId === l.lineId && v.role === 'original');
    const offers = r.offers.filter((o: Any) => o.lineId === l.lineId && o.role === 'original').sort(sortOffers);
    const alts = r.alternatives
      .filter((a: Any) => a.lineId === l.lineId)
      .sort(sortOffers)
      .map((a: Any) => ({
        altMpn: a.altMpn,
        altManufacturer: n(a.altManufacturer),
        dropIn: a.dropIn,
        tagBasis: n(a.tagBasis),
        diffClass: n(a.diffClass),
        pkgMatch: n(a.pkgMatch),
        altPkg: n(a.altPkg),
        orderable: n(a.orderable),
        relations: n(a.relations),
        compat: n(a.compat),
        diffs: n(a.diffs),
        nPages: n(a.nPages),
        nHosts: n(a.nHosts),
        evidence: a.evidence || [],
        urls: a.urls || [],
        source: { stage: a.stage, queryKey: a.queryKey, resultSetId: a.resultSetId, rowIdx: n(a.rowIdx) },
        offers: r.offers
          .filter((o: Any) => o.lineId === l.lineId && o.role === 'alternative' && o.candidateMpn === a.altMpn)
          .sort(sortOffers)
          .map(offerOut),
        verdict: verdictOut(
          r.verdicts.find((v: Any) => v.lineId === l.lineId && v.role === 'alternative' && v.candidateMpn === a.altMpn)
        ),
      }));
    return {
      lineId: l.lineId,
      mpn: l.mpn,
      qtyPerBoard: l.qtyPerBoard,
      description: n(l.description),
      shard: l.shardLabel,
      stages,
      prelim: p
        ? {
            orderableMpn: n(p.orderableMpn),
            manufacturer: n(p.manufacturer),
            package: n(p.pkg),
            function: n(p.func),
            lifecycle: n(p.lifecycle),
            nPages: n(p.nPages),
            medianUsd: n(p.medianUsd),
            leadTime: n(p.leadTime),
            sources: (p.sources || []).map((s: Any) => ({ url: s.url, raw: n(s.raw), quote: n(s.quote) })),
            extra: p.extraJson ? JSON.parse(p.extraJson) : {},
            source: { stage: p.stage, queryKey: p.queryKey, resultSetId: p.resultSetId },
          }
        : null,
      offers: offers.map(offerOut),
      verdict: verdictOut(v),
      alternatives: alts,
    };
  });
  return {
    run: {
      runId: run.runId,
      bomName: run.bomName,
      status: run.status,
      nLines: run.nLines,
      createdAt: ts(run.createdAt),
      finishedAt: ts(run.finishedAt),
    },
    shards: [...r.shards].sort((a: Any, b: Any) => cmpStr(a.label, b.label)).map((s: Any) => ({
      label: s.label,
      keyLabel: s.keyLabel,
      status: s.status,
      lineIds: s.lineIds,
      queriesOk: s.queriesOk,
      queriesFailed: s.queriesFailed,
      costUsd: Math.round(s.costUsd * 100) / 100,
      error: n(s.error),
    })),
    lines,
    queries: [...r.queries].sort(byNum((q: Any) => Number(q.seq))).map((q: Any) => ({
      queryKey: q.queryKey,
      shard: q.shardLabel,
      stage: q.stage,
      batch: q.batch,
      attempt: q.attempt,
      keyLabel: q.keyLabel,
      tag: q.tag,
      lineIds: q.lineIds,
      resultSetId: n(q.resultSetId),
      pageResultSetIds: q.pageResultSetIds,
      status: q.status,
      durationMs: n(q.durationMs),
      totalRows: n(q.totalRows),
      rowsReceived: q.rowsReceived,
      notes: q.notes,
      costUsd: q.costUsd,
      error: n(q.error),
    })),
  };
}
