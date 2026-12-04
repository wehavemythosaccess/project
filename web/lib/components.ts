import "server-only";
import type { LineProgress } from "./types";
import { db, dbConfigured, ensureSchema } from "./db";
import { componentKey, listRisks } from "./riskStore";
import { lineProgress, type RunDoc, type RunLine } from "./sourcer/doc";
import { parseEcbRates, partTerm, plansFor, type Rates } from "./sourcer/pricing";
import { getRun, listRuns, type RunSummary } from "./sourcer/server";

// Every component a customer has sourced, across all their runs (GET /api/components): one row per
// orderable MPN (else part term), with the data of the newest run that has it. A line the backend
// answered from its line cache (sourcer-backend/CONTRACT.md, "Line cache") is marked as such, with
// the time its offers were actually read.

/** Runs read per request, newest first, and how many at once. */
const MAX_RUNS = 40;
const PARALLEL = 8;
const ECB = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml";

export interface ComponentUse {
  runId: string;
  bom: string;
  /** ISO time the run ended. */
  at: string;
  needQty: number;
  cached: boolean;
}

export interface ComponentRow {
  key: string;
  /** Orderable MPN, else the part term as the BOM gave it. */
  mpn: string;
  /** The part term of the newest run's line. */
  part: string;
  kind: string;
  description?: string;
  /** The newest run's line, as the order page shows it (identity, verdict, replacements). */
  progress: LineProgress;
  runId: string;
  needQty: number;
  /** Cheapest in-stock offer at the need quantity, in EUR. */
  best?: { supplier: string; unitPrice: number; leadDays: number };
  stock: number;
  sellers: number;
  uses: ComponentUse[];
  /** ISO time the newest data was read from the suppliers: the run's time, or the cache entry's. */
  sourcedAt?: string;
  /** Set when the newest run replayed this line from the line cache. */
  cache?: { at?: string; sourceRunId?: string };
  risk?: { verdict: string; score: number; at: string };
  /** A run of this part whose uploaded KiCad board is stored, with the part's designators on it:
   *  what POST /api/fit-check needs to check a replacement. Absent when no such run is known. */
  fit?: { runId: string; refs: string[] };
}

/** What the backend's GET /web/run may add: the lines answered from the line cache. */
interface CachedLineJson {
  line_id: number;
  source_run_id?: string;
  cached_at?: string | null;
}

const runAt = (r: RunSummary) => r.finished_at || r.created_at;

/** A replayed line's offers carry the query key `<runId>/CACHE/...` (CONTRACT.md, `replay_line`). */
const replayed = (line: RunLine) =>
  (line.offers ?? []).some((o) => (o as { provenance?: { query_key?: string } }).provenance?.query_key?.includes("/CACHE/"));

async function rates(): Promise<Rates> {
  try {
    const xml = await (await fetch(ECB, { signal: AbortSignal.timeout(4000) })).text();
    return parseEcbRates(xml).rates;
  } catch {
    return {};
  }
}

type StoredLine = { val?: string; pkg?: string; category?: string; refs?: string[] };

/** The customer's runs with a stored KiCad board (run_boards), and the lines of each. */
async function kicadBoards(userId: string): Promise<Map<string, StoredLine[]>> {
  if (!dbConfigured()) return new Map();
  await ensureSchema();
  // A zip lists its file names in plain text; a bare board starts with "(kicad_pcb".
  const rows = await db()`
    select run_id, session->'lines' as lines from run_boards
    where user_id = ${userId} and file is not null
      and (position('.kicad_pcb'::bytea in file) > 0 or position('(kicad_pcb'::bytea in file) > 0)`;
  return new Map(rows.map((r) => [r.run_id as string, Array.isArray(r.lines) ? (r.lines as StoredLine[]) : []]));
}

/** The designators of a component's line on a stored board: matched by the part term the run used. */
function refsOn(lines: StoredLine[], part: string): string[] {
  const term = part.trim().toLowerCase();
  const line = lines.find((l) => typeof l.val === "string" && partTerm(l.val, l.pkg ?? "", l.category ?? "").trim().toLowerCase() === term);
  return (line?.refs ?? []).filter((r): r is string => typeof r === "string");
}

async function readRuns(runs: RunSummary[]) {
  const out: { run: RunSummary; doc: RunDoc; cached: CachedLineJson[] }[] = [];
  for (let i = 0; i < runs.length; i += PARALLEL) {
    const batch = await Promise.all(
      runs.slice(i, i + PARALLEL).map((r) =>
        getRun(r.run_id)
          .then((res) => (res.doc ? { run: res.run, doc: res.doc, cached: (res as { cached?: CachedLineJson[] }).cached ?? [] } : null))
          .catch(() => null),
      ),
    );
    for (const b of batch) if (b) out.push(b);
  }
  return out;
}

export async function listComponents(userId: string): Promise<{ components: ComponentRow[]; runs: number; skipped: number }> {
  const all = await listRuns(userId, 100);
  const done = all.filter((r) => r.status === "complete" || r.status === "partial");
  const picked = done.slice(0, MAX_RUNS);
  const [docs, eurPer, risks, boards] = await Promise.all([
    readRuns(picked),
    rates(),
    listRisks(userId).catch(() => new Map()),
    kicadBoards(userId).catch(() => new Map<string, StoredLine[]>()),
  ]);
  docs.sort((a, b) => Date.parse(runAt(b.run)) - Date.parse(runAt(a.run)));

  const today = Date.now();
  const rows = new Map<string, ComponentRow>();
  for (const { run, doc, cached } of docs) {
    const cachedBy = new Map(cached.map((c) => [c.line_id, c]));
    for (const line of doc.lines) {
      const key = componentKey(line.identity?.orderable_mpn, line.mpn);
      if (!key) continue;
      const fromCache = cachedBy.has(line.line_id) || replayed(line);
      const use: ComponentUse = { runId: run.run_id, bom: run.bom_name, at: runAt(run), needQty: line.need_qty, cached: fromCache };
      const seen = rows.get(key);
      if (seen) {
        if (!seen.uses.some((u) => u.runId === run.run_id)) seen.uses.push(use);
        // An older run that read the suppliers itself dates a cached newest line, when the backend does not.
        if (seen.cache && !seen.sourcedAt && !fromCache && line.need_qty === seen.needQty) seen.sourcedAt = use.at;
        continue;
      }
      const offers = line.offers ?? [];
      const plans = plansFor(line, today, eurPer);
      const c = cachedBy.get(line.line_id);
      const extra = line as RunLine & { kind?: string; description?: string | null };
      rows.set(key, {
        key,
        mpn: line.identity?.orderable_mpn?.trim() || line.mpn,
        part: line.mpn,
        kind: extra.kind ?? "mpn",
        description: extra.description?.trim() || undefined,
        progress: lineProgress(line, doc.run.status, eurPer, today),
        runId: run.run_id,
        needQty: line.need_qty,
        best: plans ? { supplier: plans.cheapest.supplier, unitPrice: plans.cheapest.unitPrice, leadDays: plans.cheapest.leadDays } : undefined,
        stock: offers.reduce((s, o) => s + (o.stock ?? 0), 0),
        sellers: new Set(offers.map((o) => o.seller)).size,
        uses: [use],
        sourcedAt: fromCache ? c?.cached_at || undefined : use.at,
        cache: fromCache ? { at: c?.cached_at || undefined, sourceRunId: c?.source_run_id } : undefined,
      });
    }
  }
  for (const row of rows.values()) {
    const r = risks.get(row.key);
    if (r) row.risk = { verdict: r.result.verdict, score: r.result.score, at: r.at };
    // The newest run with the part on a stored board.
    for (const use of row.uses) {
      const lines = boards.get(use.runId);
      const refs = lines ? refsOn(lines, row.part) : [];
      if (refs.length) {
        row.fit = { runId: use.runId, refs };
        break;
      }
    }
  }
  const components = [...rows.values()].sort((a, b) => Date.parse(b.uses[0].at) - Date.parse(a.uses[0].at) || a.mpn.localeCompare(b.mpn));
  return { components, runs: docs.length, skipped: done.length - picked.length };
}
