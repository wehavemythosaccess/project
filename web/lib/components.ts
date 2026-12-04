import "server-only";
import type { LineProgress } from "./types";
import { db, dbConfigured, ensureSchema } from "./db";
import { componentKey, listRisks } from "./riskStore";
import { lineProgress, type RunDoc, type RunLine } from "./sourcer/doc";
import { parseEcbRates, partTerm, plansFor, type Rates } from "./sourcer/pricing";
import { getRun, listRuns, type RunSummary } from "./sourcer/server";
import type { UploadKind } from "./uploads";

// Every component a customer has sourced, across all their runs (GET /api/components): one row per
// orderable MPN (else part term), with the data of the newest run that has it. A line the backend
// answered from its line cache (sourcer-backend/CONTRACT.md, "Line cache") is marked as such, with
// the time its offers were actually read. Each use names the upload (table `uploads`) the run
// belongs to. A part chat's search run (one `spec:` line, CONTRACT.md "Spec lines") is not a BOM:
// of its candidates only the one a schematic upload picked (`state.picks`) is listed.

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
  /** The board or schematic upload the run belongs to: its whole-BOM run, or the search run of a pick. */
  upload?: { id: string; kind: UploadKind; name: string };
  /** The part was chosen in the part chat from this search run's candidates. */
  pick?: true;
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

type UploadRef = NonNullable<ComponentUse["upload"]>;

/** Which upload each run belongs to, and the candidates picked from part chat search runs. */
export interface RunUploads {
  /** Run id -> the upload whose whole-BOM run it is. */
  byRun: Map<string, UploadRef>;
  /** Search run id -> normalized MPN -> the upload that picked it. */
  picks: Map<string, Map<string, UploadRef>>;
}

/** MPNs compare without case, spaces and dashes (as lib/kicad/search.ts groups candidates). */
const normMpn = (mpn: string) => mpn.toUpperCase().replace(/[\s-]/g, "");

/** A part chat search line: generic, with a description "spec:{queries, words}" (CONTRACT.md, "Spec lines"). */
export const isSearchLine = (line: RunLine) => {
  const description = (line as RunLine & { description?: string | null }).description;
  return typeof description === "string" && description.trimStart().startsWith("spec:");
};

/**
 * Turns `uploads` rows (one per upload and pick, see uploadRefs) into the run maps. Rows come
 * newest upload first, so the newest upload wins when two name the same run.
 */
export function runUploads(rows: Record<string, unknown>[]): RunUploads {
  const byRun = new Map<string, UploadRef>();
  const picks = new Map<string, Map<string, UploadRef>>();
  for (const r of rows) {
    if (r.kind !== "board" && r.kind !== "schematic") continue;
    const ref: UploadRef = { id: String(r.id), kind: r.kind, name: String(r.name ?? "") };
    if (typeof r.run_id === "string" && r.run_id && !byRun.has(r.run_id)) byRun.set(r.run_id, ref);
    if (typeof r.pick_run === "string" && r.pick_run && typeof r.pick_mpn === "string" && r.pick_mpn.trim()) {
      const of = picks.get(r.pick_run) ?? new Map<string, UploadRef>();
      const k = normMpn(r.pick_mpn);
      if (!of.has(k)) of.set(k, ref);
      picks.set(r.pick_run, of);
    }
  }
  return { byRun, picks };
}

/**
 * The customer's uploads that name a run, in one query: one row per upload and pick
 * (`state.picks["<sheet>|<uuid>"] = { mpn, runId, ... }`), plus one row with no pick for an
 * upload with a run but no picks. Only the picks are read from the state, never the rest.
 */
async function uploadRefs(userId: string): Promise<RunUploads> {
  if (!dbConfigured()) return runUploads([]);
  await ensureSchema();
  const rows = await db()`
    select u.id::text as id, u.kind, u.name, u.run_id, p.value->>'runId' as pick_run, p.value->>'mpn' as pick_mpn
    from uploads u
    left join lateral (
      select value from jsonb_each(case when jsonb_typeof(u.state->'picks') = 'object' then u.state->'picks' else '{}'::jsonb end)
      where jsonb_typeof(value) = 'object' and value->>'runId' is not null and value->>'mpn' is not null
    ) p on true
    where u.user_id = ${userId} and (u.run_id is not null or p.value is not null)
    order by u.updated_at desc, u.created_at desc`;
  return runUploads(rows);
}

async function readRuns(runs: RunSummary[]) {
  const out: ReadRun[] = [];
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

/** A run as listComponents reads it. */
export interface ReadRun {
  run: RunSummary;
  doc: RunDoc;
  cached: CachedLineJson[];
}

/**
 * A search line narrowed to one picked candidate: its offers for that part number, and the line's
 * identity and verdict only when they are about that part (the backend's prelim and verdict are
 * the best candidate's, which need not be the one picked).
 */
function pickedLine(line: RunLine, offers: RunLine["offers"]): RunLine {
  const mpn = (offers[0].offered_mpn ?? "").trim();
  const same = normMpn(line.identity?.orderable_mpn ?? "") === normMpn(mpn);
  const picked = { ...line, mpn, offers, alternatives: null, description: null } as RunLine & { description: null };
  picked.identity = same ? line.identity : { orderable_mpn: mpn };
  picked.verdict = same ? line.verdict : null;
  return picked;
}

/**
 * The component rows of the given runs, newest run first. Pure: lib/components.ts reads the runs,
 * uploads, risks and boards; this only combines them.
 */
export function componentRows(
  docs: ReadRun[],
  uploads: RunUploads,
  eurPer: Rates,
  today = Date.now(),
): Map<string, ComponentRow> {
  const rows = new Map<string, ComponentRow>();
  for (const { run, doc, cached } of docs) {
    const cachedBy = new Map(cached.map((c) => [c.line_id, c]));
    const add = (line: RunLine, upload: UploadRef | undefined, pick: boolean) => {
      const key = componentKey(line.identity?.orderable_mpn, line.mpn);
      if (!key) return;
      const fromCache = cachedBy.has(line.line_id) || replayed(line);
      const use: ComponentUse = { runId: run.run_id, bom: run.bom_name, at: runAt(run), needQty: line.need_qty, cached: fromCache };
      if (upload) use.upload = upload;
      if (pick) use.pick = true;
      const seen = rows.get(key);
      if (seen) {
        if (!seen.uses.some((u) => u.runId === run.run_id)) seen.uses.push(use);
        // An older run that read the suppliers itself dates a cached newest line, when the backend does not.
        if (seen.cache && !seen.sourcedAt && !fromCache && line.need_qty === seen.needQty) seen.sourcedAt = use.at;
        return;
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
    };
    const picks = uploads.picks.get(run.run_id);
    for (const line of doc.lines) {
      if (!isSearchLine(line)) {
        add(line, uploads.byRun.get(run.run_id), false);
        continue;
      }
      // A search line's candidates are listed only once picked, each as its own part.
      for (const [mpn, upload] of picks ?? []) {
        const offers = (line.offers ?? []).filter((o) => normMpn(o.offered_mpn ?? "") === mpn);
        if (offers.length) add(pickedLine(line, offers), upload, true);
      }
    }
  }
  return rows;
}

export async function listComponents(userId: string): Promise<{ components: ComponentRow[]; runs: number; skipped: number }> {
  const [all, uploads] = await Promise.all([
    listRuns(userId, 100),
    uploadRefs(userId).catch(() => runUploads([])),
  ]);
  const done = all.filter((r) => r.status === "complete" || r.status === "partial");
  // The newest runs, and any older search run a pick came from (each is one line).
  const picked = done.filter((r, i) => i < MAX_RUNS || uploads.picks.has(r.run_id));
  const [docs, eurPer, risks, boards] = await Promise.all([
    readRuns(picked),
    rates(),
    listRisks(userId).catch(() => new Map()),
    kicadBoards(userId).catch(() => new Map<string, StoredLine[]>()),
  ]);
  docs.sort((a, b) => Date.parse(runAt(b.run)) - Date.parse(runAt(a.run)));

  const rows = componentRows(docs, uploads, eurPer);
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
